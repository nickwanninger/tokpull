//! LiteLLM token prices, overrides, aliases, and per-request estimates.

use std::collections::HashMap;
use std::path::Path;

use indexmap::IndexMap;
use rust_decimal::Decimal;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::config::PricingOverrides;
use crate::models::pricing_key;
use crate::money::{dollars, dollars_f64, to_f64};
use crate::summary::Obs;

pub const PRICING_URL: &str = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
pub const TOKEN_FIELDS: [&str; 4] = ["input", "output", "cache_read", "cache_write"];
const PRICE_FIELDS: [&str; 4] =
    ["input_cost_per_token", "output_cost_per_token", "cache_read_input_token_cost", "cache_creation_input_token_cost"];
const CACHE_SECONDS: f64 = 3600.0;

pub fn price_field(field: &str) -> &'static str {
    match field {
        "input" => PRICE_FIELDS[0],
        "output" => PRICE_FIELDS[1],
        "cache_read" => PRICE_FIELDS[2],
        _ => PRICE_FIELDS[3],
    }
}

/// Keep rows with at least one valid token rate.
pub fn price_table(data: &Value) -> Result<IndexMap<String, Map<String, Value>>, String> {
    let data = data.as_object().ok_or("price table must be a mapping")?;
    let mut table = IndexMap::new();
    for (name, row) in data {
        let Some(row) = row.as_object() else { continue };
        let mut rates: Map<String, Value> = row
            .iter()
            .filter(|(key, value)| {
                PRICE_FIELDS.iter().any(|prefix| key.starts_with(prefix)) && dollars(Some(value)).is_some()
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if !rates.is_empty() {
            if let Some(entry @ Value::Object(_)) = row.get("provider_specific_entry") {
                rates.insert("provider_specific_entry".into(), entry.clone());
            }
            table.insert(name.clone(), rates);
        }
    }
    if table.is_empty() {
        return Err("price table has no valid token rates".into());
    }
    Ok(table)
}

/// Rates for one price model: LiteLLM JSON values, or override floats.
#[derive(Clone, Debug)]
pub enum RateRow<'a> {
    Table(&'a Map<String, Value>),
    Override(&'a IndexMap<String, f64>),
}

impl RateRow<'_> {
    pub(crate) fn get(&self, key: &str) -> Option<Decimal> {
        match self {
            RateRow::Table(row) => dollars(row.get(key)),
            RateRow::Override(row) => row.get(key).and_then(|value| dollars_f64(*value)),
        }
    }

    fn has_key_containing(&self, needle: &str) -> bool {
        match self {
            RateRow::Table(row) => row.keys().any(|key| key.contains(needle)),
            RateRow::Override(row) => row.keys().any(|key| key.contains(needle)),
        }
    }

    fn contains(&self, key: &str) -> bool {
        match self {
            RateRow::Table(row) => row.contains_key(key),
            RateRow::Override(row) => row.contains_key(key),
        }
    }

    pub(crate) fn context_thresholds(&self) -> impl Iterator<Item = i64> + '_ {
        [128, 200, 256, 272].into_iter().filter(|n| self.has_key_containing(&format!("_above_{n}k_tokens")))
    }

    pub(crate) fn rate_key(&self, key: &str, threshold: Option<i64>, suffix: &str) -> String {
        let tier_key = match threshold {
            Some(n) => format!("{key}_above_{n}k_tokens"),
            None => key.to_string(),
        };
        let base = if self.contains(&tier_key) { &tier_key } else { key };
        format!("{base}{suffix}")
    }

    fn fast_multiplier(&self) -> Option<Decimal> {
        match self {
            RateRow::Table(row) => dollars(row.get("provider_specific_entry").and_then(|entry| entry.get("fast"))),
            RateRow::Override(_) => None,
        }
    }
}

pub(crate) fn service_suffix(service: &str) -> Option<&'static str> {
    match service {
        "standard" | "default" => Some(""),
        "priority" | "fast" => Some("_priority"),
        "flex" => Some("_flex"),
        "batch" => Some("_batches"),
        _ => None,
    }
}

pub(crate) fn hour_rate_key(threshold: Option<i64>, suffix: &str) -> String {
    let tier = threshold.map(|n| format!("_above_{n}k_tokens")).unwrap_or_default();
    format!("{}_above_1hr{tier}{suffix}", price_field("cache_write"))
}

/// The result of one estimate. `token_cost_usd` is in field order.
#[derive(Clone, Debug)]
pub struct Estimate {
    pub amount: Decimal,
    pub token_cost_usd: [f64; 4],
    /// The rate detail without `token_cost_usd`, as the summary records it.
    pub detail: Value,
}

pub struct Pricing {
    pub table: IndexMap<String, Map<String, Value>>,
    pub models: IndexMap<String, IndexMap<String, f64>>,
    pub aliases: IndexMap<String, String>,
    pub metadata: Value,
    index: HashMap<String, Vec<String>>,
}

impl Default for Pricing {
    fn default() -> Self {
        Self::new(IndexMap::new(), PricingOverrides::default(), json!({"status": "unavailable", "url": PRICING_URL, "fetched_at": null}))
    }
}

pub struct PricingOptions<'a> {
    pub cache: &'a Path,
    pub overrides: &'a PricingOverrides,
    pub offline: bool,
}

fn date_suffix(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() >= 9 && bytes[bytes.len() - 9] == b'-' && bytes[bytes.len() - 8..].iter().all(u8::is_ascii_digit)
}

/// `json.dumps(table, sort_keys=True)` with Python's separators, for the table hash.
fn python_json(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            out.push('{');
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push_str(", ");
                }
                out.push_str(&python_string(key));
                out.push_str(": ");
                python_json(&map[key], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push_str(", ");
                }
                python_json(item, out);
            }
            out.push(']');
        }
        Value::String(text) => out.push_str(&python_string(text)),
        Value::Number(number) if number.is_f64() => out.push_str(&python_float(number.as_f64().unwrap_or(0.0))),
        other => out.push_str(&other.to_string()),
    }
}

fn python_string(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 || (c as u32) > 0x7e => {
                let mut buffer = [0u16; 2];
                for unit in c.encode_utf16(&mut buffer) {
                    out.push_str(&format!("\\u{unit:04x}"));
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Python `repr(float)`.
pub fn python_float(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    let exponent = if value == 0.0 { 0 } else { value.abs().log10().floor() as i32 };
    if (-4..16).contains(&exponent) {
        let text = format!("{value}");
        if text.contains('.') {
            text
        } else {
            format!("{text}.0")
        }
    } else {
        // Python: shortest digits in scientific form, such as 1e-05 or 1.5e+16.
        let text = format!("{value:e}");
        let (mantissa, exp) = text.split_once('e').unwrap_or((&text, "0"));
        let exp: i32 = exp.parse().unwrap_or(0);
        format!("{mantissa}e{}{:02}", if exp < 0 { '-' } else { '+' }, exp.abs())
    }
}

impl Pricing {
    pub fn new(table: IndexMap<String, Map<String, Value>>, overrides: PricingOverrides, metadata: Value) -> Self {
        let mut index: HashMap<String, Vec<String>> = HashMap::new();
        for name in table.keys() {
            // Provider-specific and dated prices require exact matches.
            if !name.contains('/') && !date_suffix(name) {
                index.entry(pricing_key(name)).or_default().push(name.clone());
            }
        }
        Self { table, models: overrides.models, aliases: overrides.aliases, metadata, index }
    }

    /// Read the cache; fetch when it is older than one hour unless offline.
    pub fn load(options: PricingOptions, warnings: &mut Vec<String>) -> Self {
        let mut cached = None;
        if let Ok(text) = std::fs::read_to_string(options.cache) {
            if let Ok(data) = serde_json::from_str::<Value>(&text) {
                let fetched = data.get("fetched_at").filter(|v| v.is_number()).and_then(Value::as_f64);
                if let (Some(fetched), Some(models)) = (fetched, data.get("models")) {
                    if (0.0..=crate::time::now_epoch()).contains(&fetched) {
                        if let Ok(table) = price_table(models) {
                            cached = Some((table, fetched));
                        }
                    }
                }
            }
        }
        let has_cache = cached.is_some();
        let (mut table, mut fetched) = match cached {
            Some((table, fetched)) => (table, Some(fetched)),
            None => (IndexMap::new(), None),
        };
        let mut own_warnings = Vec::new();
        let mut status = if options.offline && has_cache { "offline-cache" } else { "unavailable" };
        if !options.offline {
            if has_cache && crate::time::now_epoch() - fetched.unwrap_or(0.0) < CACHE_SECONDS {
                status = "cache";
            } else {
                match fetch_table() {
                    Ok(fresh) => {
                        table = fresh;
                        let now = crate::time::now_epoch();
                        fetched = Some(now);
                        status = "live";
                        let models: Map<String, Value> =
                            table.iter().map(|(k, v)| (k.clone(), Value::Object(v.clone()))).collect();
                        if crate::fsutil::atomic_json(options.cache, &json!({"fetched_at": now, "models": models})).is_err() {
                            own_warnings.push("could not save the price cache".to_string());
                        }
                    }
                    Err(_) => {
                        status = if has_cache { "stale-cache" } else { "unavailable" };
                        own_warnings.push("price fetch failed; use cached rates or overrides".into());
                    }
                }
            }
        }
        if table.is_empty() {
            own_warnings.push("no LiteLLM rates available; use overrides for missing costs".into());
        }
        let digest = (!table.is_empty()).then(|| {
            let models: Map<String, Value> = table.iter().map(|(k, v)| (k.clone(), Value::Object(v.clone()))).collect();
            let mut text = String::new();
            python_json(&Value::Object(models), &mut text);
            hex::encode(Sha256::digest(text.as_bytes()))
        });
        warnings.extend(own_warnings.iter().cloned());
        let metadata = json!({
            "status": status, "url": PRICING_URL, "fetched_at": fetched,
            "table_sha256": digest, "aliases": options.overrides.aliases, "warnings": own_warnings,
        });
        Self::new(table, options.overrides.clone(), metadata)
    }

    pub(crate) fn lookup(&self, raw_model: &str) -> Option<(RateRow<'_>, String, &'static str)> {
        let key = pricing_key(raw_model);
        if let Some(rates) = self.models.get(&key) {
            return Some((RateRow::Override(rates), key, "override"));
        }
        let aliased = self.aliases.contains_key(&key);
        let target = self.aliases.get(&key).map(String::as_str).unwrap_or(raw_model);
        let target_key = pricing_key(target);
        if let Some(rates) = self.models.get(&target_key) {
            return Some((RateRow::Override(rates), target.to_string(), "override-alias"));
        }
        if let Some(rates) = self.table.get(target) {
            return Some((RateRow::Table(rates), target.to_string(), if aliased { "alias" } else { "exact" }));
        }
        if let Some(matches) = self.index.get(&target_key) {
            if matches.len() == 1 {
                let name = &matches[0];
                return Some((RateRow::Table(&self.table[name]), name.clone(), if aliased { "alias" } else { "normalized" }));
            }
        }
        // LiteLLM stores some Gemini models only with a gemini/ prefix.
        if !target.contains('/') && target_key.starts_with("gemini-") {
            let prefixed = format!("gemini/{target}");
            if let Some(rates) = self.table.get(&prefixed) {
                return Some((RateRow::Table(rates), prefixed, if aliased { "alias" } else { "normalized" }));
            }
            let prefixed_key = format!("gemini/{target_key}");
            if prefixed_key != prefixed {
                if let Some(rates) = self.table.get(&prefixed_key) {
                    return Some((RateRow::Table(rates), prefixed_key, if aliased { "alias" } else { "normalized" }));
                }
            }
        }
        None
    }

    /// Price one request (or one aggregate). `None` when a needed rate is missing.
    pub fn estimate(&self, item: &Obs) -> Option<Estimate> {
        let (rates, name, method) = self.lookup(&item.raw_model)?;
        let tokens = item.tokens;
        let context = tokens[0] + tokens[2] + tokens[3];
        let service = item.service.as_deref()?;
        let service = if service == "default" { "standard" } else { service };
        let suffix = service_suffix(service)?;
        let thresholds: Vec<i64> = rates.context_thresholds().collect();
        if item.aggregate && !thresholds.is_empty() {
            // A session total does not identify each request's context size.
            return None;
        }
        let threshold = thresholds.iter().copied().filter(|n| context > n * 1000).max();
        let mut used = Map::new();
        let mut costs = [Decimal::ZERO; 4];
        for (index, field) in TOKEN_FIELDS.iter().enumerate() {
            let mut count = tokens[index];
            if count == 0 {
                continue;
            }
            let key = price_field(field);
            let rate_key = rates.rate_key(key, threshold, suffix);
            let rate = rates.get(&rate_key)?;
            if *field == "cache_write" && item.cache_write_1h != 0 {
                let one_hour = item.cache_write_1h;
                if one_hour > count {
                    return None;
                }
                let hour_key = hour_rate_key(threshold, suffix);
                let hour_rate = rates.get(&hour_key)?;
                used.insert(hour_key, to_f64(hour_rate).into());
                costs[index] += Decimal::from(one_hour) * hour_rate;
                count -= one_hour;
            }
            used.insert(rate_key, to_f64(rate).into());
            costs[index] += Decimal::from(count) * rate;
        }
        let mut multiplier = Decimal::ONE;
        if item.fast_speed {
            multiplier = rates.fast_multiplier()?;
        }
        let costs = costs.map(|cost| cost * multiplier);
        let amount: Decimal = costs.iter().copied().sum();
        let detail = json!({
            "model": name, "match": method, "service": service,
            "context_threshold": threshold.map(|n| n * 1000),
            "multiplier": to_f64(multiplier), "rates_per_token": used,
        });
        Some(Estimate { amount, token_cost_usd: costs.map(to_f64), detail })
    }
}

fn fetch_table() -> Result<IndexMap<String, Map<String, Value>>, String> {
    let response = ureq::get(PRICING_URL)
        .timeout(std::time::Duration::from_secs(10))
        .call()
        .map_err(|error| error.to_string())?;
    let data: Value = response.into_json().map_err(|error| error.to_string())?;
    price_table(&data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn python_float_repr() {
        assert_eq!(python_float(1e-05), "1e-05");
        assert_eq!(python_float(3e-06), "3e-06");
        assert_eq!(python_float(0.0001), "0.0001");
        assert_eq!(python_float(1.5), "1.5");
        assert_eq!(python_float(2.0), "2.0");
        assert_eq!(python_float(1e16), "1e+16");
    }

    #[test]
    fn gemini_provider_prefix_fallback() {
        let table = price_table(&json!({
            "gemini-2.5-pro": { "input_cost_per_token": 1e-6, "output_cost_per_token": 2e-6 },
            "gemini/gemini-2.5-pro": { "input_cost_per_token": 9e-6, "output_cost_per_token": 9e-6 },
            "gemini/gemini-helium": { "input_cost_per_token": 1.5e-6, "output_cost_per_token": 7.5e-6 },
            "gemini/gemini-4-neon": { "input_cost_per_token": 3e-6, "output_cost_per_token": 1.5e-5 },
            "gemini/not-gemini": { "input_cost_per_token": 1e-6 },
        }))
        .unwrap();

        let mut overrides = PricingOverrides::default();
        overrides.aliases.insert("my-neon".into(), "gemini-4-neon".into());
        let pricing = Pricing::new(table, overrides, json!({}));

        // Bare entry wins when present.
        let (_, name, method) = pricing.lookup("gemini-2.5-pro").unwrap();
        assert_eq!(name, "gemini-2.5-pro");
        assert_eq!(method, "exact");

        // Unprefixed gemini-* falls back to gemini/<model>.
        let (_, name, method) = pricing.lookup("gemini-helium").unwrap();
        assert_eq!(name, "gemini/gemini-helium");
        assert_eq!(method, "normalized");

        // Alias to unprefixed gemini-* also resolves through gemini/<model>.
        let (_, name, method) = pricing.lookup("my-neon").unwrap();
        assert_eq!(name, "gemini/gemini-4-neon");
        assert_eq!(method, "alias");

        // Non-gemini models do not fall back to gemini/.
        assert!(pricing.lookup("not-gemini").is_none());
    }
}
