//! Rates for the dashboard from the local price cache and settings.

use std::collections::{BTreeMap, BTreeSet};

use rust_decimal::Decimal;
use serde::Serialize;

use crate::benchmarks::{self, BenchmarkOptions};
use crate::config::{pricing_key, Config};
use crate::money::to_f64;
use crate::pricing::{price_field, service_suffix, Pricing, PricingOptions, RateRow, TOKEN_FIELDS};
use crate::run::Paths;

#[derive(Serialize)]
pub struct PriceCatalog {
    models: Vec<CatalogModel>,
    usage_matches: BTreeMap<String, String>,
}

#[derive(Serialize)]
struct CatalogModel {
    id: String,
    release_date: Option<String>,
    overridden: bool,
    services: BTreeMap<&'static str, Vec<RateBand>>,
}

#[derive(Serialize)]
struct RateBand {
    minimum_context: i64,
    rates: [Option<f64>; 4],
    cache_write_1h: Option<f64>,
}

fn per_million(rate: Decimal) -> f64 {
    rate.checked_mul(Decimal::from(1_000_000))
        .map_or_else(|| to_f64(rate) * 1_000_000.0, to_f64)
}

fn bands(row: &RateRow<'_>, suffix: &str) -> Vec<RateBand> {
    std::iter::once(None)
        .chain(row.context_thresholds().map(Some))
        .map(|threshold| {
            let rates = TOKEN_FIELDS.map(|field| {
                row.get(&row.rate_key(price_field(field), threshold, suffix))
                    .map(per_million)
            });
            let cache_write_1h = rates[3]
                .and_then(|_| row.get(&crate::pricing::hour_rate_key(threshold, suffix)))
                .map(per_million);
            RateBand {
                minimum_context: threshold.map_or(0, |n| n * 1000 + 1),
                rates,
                cache_write_1h,
            }
        })
        .collect()
}

fn leaf(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

pub fn read(
    paths: &Paths,
    config: &Config,
    usage_models: &[String],
) -> Result<PriceCatalog, String> {
    let resolved = config.resolve(&paths.data_dir, &paths.sessions)?;
    let pricing = Pricing::load(
        PricingOptions {
            cache: &paths.cache("pricing.json"),
            overrides: &resolved.pricing,
            offline: true,
        },
        &mut Vec::new(),
    );
    let keys: BTreeSet<_> = pricing
        .table
        .keys()
        .chain(pricing.models.keys())
        .cloned()
        .collect();
    let loaded = benchmarks::load(BenchmarkOptions {
        cache: &paths.cache("benchmarks.json"),
        key: None,
        offline: true,
        force_refresh: false,
    });
    let benchmark_models = benchmarks::normalize(&loaded.records);
    let names = keys.iter().map(|key| leaf(key).to_string()).collect();
    let families = benchmarks::match_models(&benchmark_models, &names);
    let mut dates: BTreeMap<&str, &str> = BTreeMap::new();
    for model in &benchmark_models {
        if let (Some(family), Some(date)) =
            (model["family"].as_str(), model["release_date"].as_str())
        {
            dates
                .entry(family)
                .and_modify(|previous| *previous = (*previous).min(date))
                .or_insert(date);
        }
    }
    let models = keys
        .iter()
        .filter_map(|id| {
            let (row, _, _) = pricing.lookup(id)?;
            let services = ["standard", "priority", "flex", "batch"]
                .into_iter()
                .map(|service| {
                    let suffix = service_suffix(service).unwrap();
                    (service, bands(&row, suffix))
                })
                .filter(|(_, bands)| {
                    bands
                        .iter()
                        .any(|band| band.rates.iter().any(Option::is_some))
                })
                .collect();
            let release_date = families
                .get(leaf(id))
                .and_then(|family| family.as_str())
                .and_then(|family| dates.get(family))
                .map(|date| date.to_string());
            Some(CatalogModel {
                id: id.clone(),
                release_date,
                overridden: matches!(row, RateRow::Override(_)),
                services,
            })
        })
        .collect();
    let usage_matches = usage_models
        .iter()
        .filter_map(|id| {
            let (row, target, _) = pricing.lookup(id)?;
            let target = match row {
                RateRow::Override(_) => pricing_key(&target),
                RateRow::Table(_) => target,
            };
            Some((id.clone(), target))
        })
        .collect();
    Ok(PriceCatalog {
        models,
        usage_matches,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_catalog_from_cache_with_dates_and_usage_matches() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path().to_path_buf());
        std::fs::create_dir_all(paths.cache("pricing.json").parent().unwrap()).unwrap();
        let prices = json!({
            "fetched_at": 1,
            "models": {
                "sample": {
                    "input_cost_per_token": 0.000001,
                    "input_cost_per_token_above_128k_tokens": 0.000002,
                    "input_cost_per_token_above_128k_tokens_priority": 0.000003,
                    "cache_read_input_token_cost": 0
                },
                "unused": { "output_cost_per_token": 0.000010 }
            }
        });
        std::fs::write(paths.cache("pricing.json"), prices.to_string()).unwrap();
        let benchmarks = json!({
            "fetched_at": 1,
            "records": [{
                "name": "Sample",
                "release_date": "2026-01-02",
                "evaluations": { "artificial_analysis_intelligence_index": 25 }
            }]
        });
        std::fs::write(paths.cache("benchmarks.json"), benchmarks.to_string()).unwrap();
        let config = Config::from_toml(
            r#"
            [pricing.models.local]
            input = 4
            [pricing.aliases]
            alias = "sample"
        "#,
        )
        .unwrap();

        let catalog = read(
            &paths,
            &config,
            &["alias".into(), "local".into(), "unknown".into()],
        )
        .unwrap();
        assert_eq!(catalog.usage_matches.get("alias").unwrap(), "sample");
        assert!(catalog.usage_matches.get("unknown").is_none());
        let sample = catalog
            .models
            .iter()
            .find(|model| model.id == "sample")
            .unwrap();
        assert_eq!(sample.release_date.as_deref(), Some("2026-01-02"));
        assert_eq!(
            sample.services["standard"][0].rates,
            [Some(1.0), None, Some(0.0), None]
        );
        assert_eq!(sample.services["priority"][1].rates[0], Some(3.0));
        assert_eq!(sample.services["priority"][1].minimum_context, 128001);
        assert!(catalog.models.iter().any(|model| model.id == "unused"));
        assert!(catalog
            .models
            .iter()
            .any(|model| model.id == "local" && model.overridden));
    }
}
