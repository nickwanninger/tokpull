//! Artificial Analysis benchmark scores for the dashboard.
//!
//! A run fetches the Free model list at most once a day and caches the raw
//! records. The API key never enters the summary or the cache.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

const API_URL: &str = "https://artificialanalysis.ai/api/v2/language/models/free";
const SOURCE_URL: &str = "https://artificialanalysis.ai/";
const CACHE_SECONDS: f64 = 24.0 * 3600.0;
const MAX_PAGES: u32 = 50;
const INDICES: [(&str, &str, &str); 9] = [
    ("intelligence", "Intelligence Index", "artificial_analysis_intelligence_index"),
    ("coding", "Coding Index", "artificial_analysis_coding_index"),
    ("agentic", "Agentic Index", "artificial_analysis_agentic_index"),
    ("finance", "Finance & Accounting Index", "artificial_analysis_finance_and_accounting_index"),
    ("strategy", "Strategy & Ops Index", "artificial_analysis_strategy_and_ops_index"),
    ("legal", "Legal Index", "artificial_analysis_legal_index"),
    ("healthcare", "Healthcare & Medical Index", "artificial_analysis_healthcare_and_medical_index"),
    ("engineering", "Engineering Index", "artificial_analysis_engineering_index"),
    ("economics", "Economics Index", "artificial_analysis_economics_index"),
];
const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];
/// Name qualifiers that do not identify a model or an effort level.
const IGNORED_QUALIFIERS: [&str; 3] = ["default fallback", "reasoning", "adaptive reasoning"];

static SERVICE_SUFFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r":(batch|flex|floor|priority|free)$").unwrap());
static CONTEXT_SUFFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[[^\]]*\]$").unwrap());
static NON_SLUG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9]+").unwrap());
static QUALIFIER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*\(([^()]*)\)\s*$").unwrap());
static DATE_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}").unwrap());

pub struct BenchmarkOptions<'a> {
    pub cache: &'a Path,
    pub key: Option<&'a str>,
    pub offline: bool,
    pub force_refresh: bool,
}

/// The loaded records and their provenance.
pub struct Loaded {
    pub status: &'static str,
    pub warnings: Vec<String>,
    pub records: Vec<Value>,
    pub fetched_at: Option<f64>,
    pub version: Value,
}

fn read_cache(path: &Path) -> Option<(Vec<Value>, f64, Value)> {
    let data: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    let fetched = data.get("fetched_at").filter(|v| v.is_number())?.as_f64()?;
    if !(0.0..=crate::time::now_epoch()).contains(&fetched) {
        return None;
    }
    let records = data.get("records")?.as_array()?.clone();
    Some((records, fetched, data.get("version").cloned().unwrap_or(Value::Null)))
}

fn fetch_pages(key: &str) -> Result<(Vec<Value>, Value), String> {
    let mut records = Vec::new();
    let mut version = Value::Null;
    for page in 1..=MAX_PAGES {
        let response = ureq::get(API_URL)
            .query("page", &page.to_string())
            .set("x-api-key", key)
            .set("Accept", "application/json")
            .timeout(std::time::Duration::from_secs(30))
            .call();
        let payload: Value = match response {
            Ok(response) => response.into_json().map_err(|error| error.to_string())?,
            // Do not echo the response body; it can repeat request headers.
            Err(ureq::Error::Status(code, _)) => return Err(format!("Artificial Analysis API returned HTTP {code}")),
            Err(error) => return Err(error.to_string()),
        };
        let Some(data) = payload.get("data").and_then(Value::as_array) else {
            return Err("Artificial Analysis response has no model list".into());
        };
        records.extend(data.iter().cloned());
        if let Some(found) = payload.get("intelligence_index_version") {
            version = found.clone();
        }
        let more = payload.get("pagination").and_then(|p| p.get("has_more")).is_some_and(|v| crate::py::truthy(Some(v)));
        if !more {
            let version = if version.is_null() { Value::Null } else { Value::from(crate::py::py_str(&version)) };
            return Ok((records, version));
        }
    }
    Err(format!("Artificial Analysis response has more than {MAX_PAGES} pages"))
}

/// Cached or fresh records. Fetch errors become warnings.
pub fn load(options: BenchmarkOptions) -> Loaded {
    let cached = read_cache(options.cache);
    let mut warnings = Vec::new();
    let from_cache = |status, warnings, cached: Option<(Vec<Value>, f64, Value)>| match cached {
        Some((records, fetched, version)) => Loaded { status, warnings, records, fetched_at: Some(fetched), version },
        None => Loaded { status, warnings, records: Vec::new(), fetched_at: None, version: Value::Null },
    };
    let key = options.key.filter(|k| !k.is_empty());
    if options.offline || key.is_none() {
        let status = match (options.offline, cached.is_some()) {
            (true, true) => "offline-cache",
            (false, true) => "no-key-cache",
            (true, false) => "offline",
            (false, false) => "no-key",
        };
        if key.is_none() && !options.offline {
            warnings.push("add an Artificial Analysis API key in Settings to fetch benchmark scores".into());
        }
        return from_cache(status, warnings, cached);
    }
    if let Some((_, fetched, _)) = &cached {
        if !options.force_refresh && crate::time::now_epoch() - fetched < CACHE_SECONDS {
            return from_cache("cache", warnings, cached);
        }
    }
    match fetch_pages(key.unwrap()) {
        Ok((records, version)) => {
            let now = crate::time::now_epoch();
            let fresh = json!({"fetched_at": now, "version": version, "records": records});
            if crate::fsutil::atomic_write(options.cache, fresh.to_string().as_bytes()).is_err() {
                warnings.push("could not save the benchmark cache".into());
            }
            Loaded { status: "live", warnings, records, fetched_at: Some(now), version }
        }
        Err(error) => {
            warnings.push(format!("benchmark fetch failed ({error}); use cached scores"));
            let status = if cached.is_some() { "stale-cache" } else { "unavailable" };
            from_cache(status, warnings, cached)
        }
    }
}

pub fn slug(text: &str) -> String {
    NON_SLUG.replace_all(&text.to_lowercase(), "-").trim_matches('-').to_string()
}

fn number(value: Option<&Value>) -> Option<f64> {
    let result = match value? {
        Value::Number(n) => n.as_f64()?,
        Value::String(text) => text.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    result.is_finite().then_some(result)
}

/// Split 'Claude Opus 5.5 (High, Default Fallback)' into family and effort.
pub fn split_name(name: &str) -> (String, String) {
    let Some(captures) = QUALIFIER.captures(name) else { return (name.trim().to_string(), "default".into()) };
    let parts: Vec<String> = captures[1].split(',').map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect();
    let lowered: Vec<String> = parts.iter().map(|p| p.to_lowercase()).collect();
    let mut effort = "default".to_string();
    if lowered.iter().any(|p| p == "non-reasoning") {
        effort = "none".into();
    } else if let Some(found) = lowered.iter().find(|p| EFFORTS.contains(&p.as_str())) {
        effort = found.clone();
    }
    let kept: Vec<&String> = parts
        .iter()
        .zip(&lowered)
        .filter(|(_, low)| !EFFORTS.contains(&low.as_str()) && *low != "non-reasoning" && !IGNORED_QUALIFIERS.contains(&low.as_str()))
        .map(|(part, _)| part)
        .collect();
    let family = name[..captures.get(0).unwrap().start()].trim().to_string();
    let family = if kept.is_empty() {
        family
    } else {
        format!("{family} ({})", kept.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", "))
    };
    (family, effort)
}

/// Variants with at least one index score. Each variant names its family.
pub fn normalize(records: &[Value]) -> Vec<Value> {
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    for record in records {
        let Some(record) = record.as_object() else { continue };
        let Some(name) = record.get("name").and_then(Value::as_str) else { continue };
        let empty = Map::new();
        let evaluations = record.get("evaluations").and_then(Value::as_object).unwrap_or(&empty);
        let mut scores = Map::new();
        for (key, _, field) in INDICES {
            if let Some(value) = number(evaluations.get(field)) {
                scores.insert(key.into(), json!(value));
            }
        }
        let identifier = match crate::py::or(record.get("slug"), record.get("id")) {
            Some(value) if crate::py::truthy(Some(value)) => crate::py::py_str(value),
            _ => slug(name),
        };
        if scores.is_empty() || !seen.insert(identifier.clone()) {
            continue;
        }
        let creator = record
            .get("model_creator")
            .filter(|v| crate::py::truthy(Some(v)))
            .and_then(|c| c.get("name"))
            .filter(|v| crate::py::truthy(Some(v)))
            .map(crate::py::py_str)
            .unwrap_or_else(|| "Other".into());
        let (family, effort) = split_name(name);
        let cost = number(
            record
                .get("artificial_analysis_intelligence_index_cost")
                .and_then(|c| c.get("cost_per_task"))
                .and_then(|c| c.get("total_cost")),
        );
        let release = record
            .get("release_date")
            .and_then(Value::as_str)
            .filter(|r| DATE_PREFIX.is_match(r))
            .map(|r| r.chars().take(10).collect::<String>());
        models.push(json!({
            "id": identifier, "name": name.trim(), "family": format!("{creator}/{family}"),
            "family_name": family, "creator": creator, "effort": effort,
            "release_date": release, "cost_per_task": cost.filter(|c| *c > 0.0),
            "scores": scores,
        }));
    }
    models.sort_by(|a, b| {
        let key = |m: &Value| (m["family"].as_str().unwrap_or("").to_lowercase(), m["effort"].as_str().unwrap_or("").to_string());
        key(a).cmp(&key(b))
    });
    models
}

/// Normalize a tokpull model key for comparison with AA slugs.
pub fn model_key(model: &str) -> String {
    let model = CONTEXT_SUFFIX.replace(model.trim(), "");
    slug(&SERVICE_SUFFIX.replace(&model, ""))
}

/// Map model keys to AA family IDs by exact normalized names.
pub fn match_models(models: &[Value], names: &BTreeSet<String>) -> Map<String, Value> {
    let mut candidates: HashMap<String, BTreeSet<String>> = HashMap::new();
    let mut shortest: indexmap::IndexMap<String, String> = indexmap::IndexMap::new();
    for model in models {
        let family = model["family"].as_str().unwrap_or("").to_string();
        let id = model["id"].as_str().unwrap_or("").to_string();
        candidates.entry(slug(model["family_name"].as_str().unwrap_or(""))).or_default().insert(family.clone());
        match shortest.get(&family) {
            Some(current) if current.chars().count() <= id.chars().count() => {}
            _ => {
                shortest.insert(family, id);
            }
        }
    }
    for (family, identifier) in &shortest {
        candidates.entry(slug(identifier)).or_default().insert(family.clone());
    }
    let mut result = Map::new();
    for name in names {
        if let Some(found) = candidates.get(&model_key(name)) {
            if found.len() == 1 {
                result.insert(name.clone(), found.iter().next().unwrap().clone().into());
            }
        }
    }
    result
}

pub fn summarize(loaded: &Loaded, names: &BTreeSet<String>) -> Value {
    let models = normalize(&loaded.records);
    let matches = match_models(&models, names);
    json!({
        "source": SOURCE_URL, "status": loaded.status, "fetched_at": loaded.fetched_at,
        "intelligence_index_version": loaded.version, "warnings": loaded.warnings,
        "indices": INDICES.iter().map(|(key, label, _)| json!({"id": key, "label": label})).collect::<Vec<_>>(),
        "models": models, "matches": matches,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(split_name("Claude Opus 5.5 (High, Default Fallback)"), ("Claude Opus 5.5".into(), "high".into()));
        assert_eq!(split_name("GPT-5 (Non-reasoning)"), ("GPT-5".into(), "none".into()));
        assert_eq!(split_name("Model (Sep '25, low)"), ("Model (Sep '25)".into(), "low".into()));
        assert_eq!(model_key("gpt-5.4:flex"), "gpt-5-4");
        assert_eq!(model_key("claude-opus-4.6[1m]"), "claude-opus-4-6");
    }
}
