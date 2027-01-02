//! The TOML configuration file and its validation.
//!
//! `Config` is the file format and the settings UI format (the shell sends the
//! same structure as JSON). `Config::resolve` applies the validation rules of
//! the original `tokpull.yaml` loader and gives the values that a run uses.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use regex::Regex;
use rust_decimal::Decimal;
use serde::{Deserialize, Deserializer, Serialize};

use crate::money::dollars_f64;

pub const DEFAULT_INCLUDE: [&str; 4] = ["*.json", "*.jsonl", "*.jsonc", "*.ndjson"];
pub const AGENTS: [&str; 6] = ["claude", "codex", "pi", "hermes", "opencode", "antigravity"];
pub const DEFAULT_AGENTS: [&str; 3] = ["claude", "codex", "pi"];
pub const DATABASE_FORMATS: [&str; 2] = ["hermes", "opencode"];

pub fn agent_path(agent: &str) -> &'static str {
    match agent {
        "claude" => "~/.claude/projects",
        "codex" => "~/.codex/sessions",
        "pi" => "~/.pi/agent/sessions",
        "hermes" => "~/.hermes/state.db",
        "opencode" => "~/.local/share/opencode/opencode.db",
        "antigravity" => "~/.gemini/antigravity-cli/brain",
        _ => "",
    }
}

pub fn agent_include(agent: &str) -> Option<Vec<String>> {
    match agent {
        "antigravity" => Some(vec!["transcript_full.jsonl".into()]),
        _ => None,
    }
}

/// Optional extra roots for an agent, stored under a prefix inside the source folder.
/// Missing extra roots are skipped when another root exists.
pub fn agent_extra_paths(agent: &str) -> Vec<(String, String)> {
    match agent {
        "antigravity" => vec![
            ("orca".into(), "~/Library/Application Support/orca/agy-sessions".into()),
            ("orca".into(), "~/.config/orca/agy-sessions".into()),
        ],
        _ => Vec::new(),
    }
}

fn default_true() -> bool {
    true
}
fn default_interval() -> u32 {
    20
}
fn default_agents() -> Vec<String> {
    DEFAULT_AGENTS.iter().map(|s| s.to_string()).collect()
}
fn default_format() -> String {
    "files".into()
}
fn default_payer() -> String {
    "self".into()
}
fn is_true(value: &bool) -> bool {
    *value
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SyncSettings {
    /// Run syncs on a schedule. A manual sync works when this is false.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Minutes between the end of one sync and the start of the next.
    #[serde(default = "default_interval")]
    pub interval_minutes: u32,
    /// Sync once when the app starts.
    #[serde(default = "default_true")]
    pub on_launch: bool,
    /// Use cached prices and benchmark scores; do not fetch either.
    #[serde(default)]
    pub offline: bool,
    /// Also write sessions/summaries.json for external tools.
    #[serde(default)]
    pub export_json: bool,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_minutes: default_interval(),
            on_launch: true,
            offline: false,
            export_json: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Machine {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    #[serde(default = "default_agents")]
    pub agents: Vec<String>,
    /// A disabled machine is not pulled. Its collected files stay in the summary.
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CustomSource {
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    #[serde(default = "default_format")]
    pub format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include: Option<Vec<String>>,
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SubscriptionPeriod {
    #[serde(default, deserialize_with = "de_date", skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default, deserialize_with = "de_date", skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    #[serde(default, deserialize_with = "de_number", skip_serializing_if = "Option::is_none")]
    pub monthly_usd: Option<f64>,
    #[serde(default = "default_payer")]
    pub payer: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ModelRates {
    #[serde(default, deserialize_with = "de_number", skip_serializing_if = "Option::is_none")]
    pub input: Option<f64>,
    #[serde(default, deserialize_with = "de_number", skip_serializing_if = "Option::is_none")]
    pub output: Option<f64>,
    #[serde(default, deserialize_with = "de_number", skip_serializing_if = "Option::is_none")]
    pub cache_read: Option<f64>,
    #[serde(default, deserialize_with = "de_number", skip_serializing_if = "Option::is_none")]
    pub cache_write: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PricingSettings {
    /// Rates in dollars per million tokens. They replace the LiteLLM rates.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub models: IndexMap<String, ModelRates>,
    /// Model name to price model name. Aliases do not chain.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub aliases: IndexMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ToolSettings {
    /// Executable paths. Empty values use a search of PATH and common folders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rsync: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh: Option<String>,
    /// Folders to add to PATH for child processes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_path: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// IANA zone for calendar days. Empty uses the system zone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
    /// rsync include patterns for file sources.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include: Option<Vec<String>>,
    #[serde(default)]
    pub sync: SyncSettings,
    #[serde(default)]
    pub tools: ToolSettings,
    #[serde(default)]
    pub machines: Vec<Machine>,
    #[serde(default)]
    pub sources: Vec<CustomSource>,
    #[serde(default)]
    pub subscriptions: IndexMap<String, Vec<SubscriptionPeriod>>,
    #[serde(default)]
    pub pricing: PricingSettings,
}

fn de_date<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Raw {
        Text(String),
        Date(toml::value::Datetime),
    }
    Ok(match Option::<Raw>::deserialize(deserializer)? {
        None => None,
        Some(Raw::Text(text)) if text.trim().is_empty() => None,
        Some(Raw::Text(text)) => Some(text),
        Some(Raw::Date(date)) => Some(date.to_string()),
    })
}

fn de_number<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<f64>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Raw {
        Int(i64),
        Float(f64),
    }
    Ok(Option::<Raw>::deserialize(deserializer)?.map(|raw| match raw {
        Raw::Int(value) => value as f64,
        Raw::Float(value) => value,
    }))
}

impl Config {
    pub fn from_toml(text: &str) -> Result<Self, String> {
        toml::from_str(text).map_err(|error| error.to_string())
    }

    pub fn to_toml(&self) -> Result<String, String> {
        toml::to_string_pretty(self).map_err(|error| error.to_string())
    }

    /// Read a config file. A missing file gives the default config.
    pub fn load(path: &Path) -> Result<Self, String> {
        match std::fs::read_to_string(path) {
            Ok(text) => Self::from_toml(&text).map_err(|error| format!("{}: {error}", path.display())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(format!("{}: {error}", path.display())),
        }
    }

    /// Write the file atomically. Validate first so a bad file never replaces a good one.
    pub fn save(&self, path: &Path, sessions: &Path) -> Result<(), String> {
        self.resolve(path.parent().unwrap_or(Path::new(".")), sessions)?;
        let text = format!("{}{}", HEADER, self.to_toml()?);
        crate::fsutil::atomic_write(path, text.as_bytes()).map_err(|error| error.to_string())
    }

    /// A config for a new install: the local machine with the default agents.
    pub fn starter() -> Self {
        Self {
            machines: vec![Machine {
                name: "local".into(),
                host: None,
                user: None,
                port: None,
                identity_file: None,
                agents: default_agents(),
                enabled: true,
            }],
            ..Self::default()
        }
    }
}

const HEADER: &str = "# tokpull settings. The app writes this file; comments are not kept.\n\
# Rates use dollars per million tokens. Dates use YYYY-MM-DD; end dates are inclusive.\n\n";

/// One collection source after validation.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Source {
    pub name: String,
    pub path: String,
    /// Optional extra `(prefix, path)` roots collected into the same source.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_paths: Vec<(String, String)>,
    pub include: Vec<String>,
    pub host: Option<String>,
    pub user: Option<String>,
    pub port: i64,
    pub identity_file: Option<String>,
    pub format: String,
    pub enabled: bool,
}

impl Source {
    pub fn is_database(&self) -> bool {
        DATABASE_FORMATS.contains(&self.format.as_str())
    }

    /// All `(prefix, path)` roots for this source, starting with the primary path.
    pub fn roots(&self) -> Vec<(String, String)> {
        let mut all = Vec::with_capacity(1 + self.extra_paths.len());
        all.push((String::new(), self.path.clone()));
        all.extend(self.extra_paths.iter().cloned());
        all
    }

    /// The origin record in each source index. It matches the Python index files.
    pub fn origin(&self) -> serde_json::Value {
        let mut origin = serde_json::Map::new();
        origin.insert("path".into(), self.path.clone().into());
        origin.insert("host".into(), self.host.clone().into());
        origin.insert("user".into(), self.user.clone().into());
        origin.insert(
            "port".into(),
            if self.host.is_some() { self.port.into() } else { serde_json::Value::Null },
        );
        if self.format != "files" {
            origin.insert("format".into(), self.format.clone().into());
        }
        serde_json::Value::Object(origin)
    }

    pub fn ssh_target(&self) -> Option<String> {
        self.host.as_ref().map(|host| match &self.user {
            Some(user) => format!("{user}@{host}"),
            None => host.clone(),
        })
    }
}

/// A subscription period after validation.
#[derive(Clone, Debug, PartialEq)]
pub struct Period {
    pub start: Option<String>,
    pub end: Option<String>,
    pub payer: String,
    pub monthly_usd: Option<f64>,
}

/// Override rates in dollars per token, keyed by the LiteLLM field name.
pub type Rates = IndexMap<String, f64>;

#[derive(Clone, Debug, Default)]
pub struct PricingOverrides {
    pub models: IndexMap<String, Rates>,
    pub aliases: IndexMap<String, String>,
}

#[derive(Clone, Debug)]
pub struct Resolved {
    pub sources: Vec<Source>,
    pub timezone: crate::time::DisplayZone,
    pub pricing: PricingOverrides,
    pub subscriptions: IndexMap<String, Vec<Period>>,
}

fn text(value: &str, label: &str) -> Result<String, String> {
    if value.trim().is_empty() || value.contains('\0') || value.contains('\n') {
        return Err(format!("{label} must be a nonempty string without NUL or newline"));
    }
    Ok(value.to_string())
}

fn patterns(values: &[String], label: &str) -> Result<Vec<String>, String> {
    if values.is_empty() {
        return Err(format!("{label} must be a nonempty list of rsync patterns"));
    }
    values.iter().map(|value| text(value, label)).collect()
}

/// Expand `~` and `$VAR` and make the path absolute against `base`.
pub fn local_path(value: &str, base: &Path) -> PathBuf {
    let expanded = expand_vars(value);
    let expanded = if expanded == "~" || expanded.starts_with("~/") {
        match std::env::var_os("HOME") {
            Some(home) => format!("{}{}", home.to_string_lossy(), &expanded[1..]),
            None => expanded,
        }
    } else {
        expanded
    };
    normalize(&base.join(expanded))
}

fn expand_vars(value: &str) -> String {
    let pattern = Regex::new(r"\$(\w+|\{[^}]*\})").unwrap();
    pattern
        .replace_all(value, |captures: &regex::Captures| {
            let name = captures[1].trim_start_matches('{').trim_end_matches('}');
            std::env::var(name).unwrap_or_else(|_| captures[0].to_string())
        })
        .into_owned()
}

/// Remove `.` and `..` components without a file system lookup, then resolve symlinks
/// when the path exists (as Python's `Path.resolve` does).
fn normalize(path: &Path) -> PathBuf {
    if let Ok(real) = std::fs::canonicalize(path) {
        return real;
    }
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                result.pop();
            }
            std::path::Component::CurDir => {}
            other => result.push(other),
        }
    }
    result
}

pub fn pricing_key(name: &str) -> String {
    crate::models::pricing_key(name)
}

impl Config {
    /// Validate the config. `base` is the folder for relative local paths;
    /// `sessions` is the collection folder, which sources must not overlap.
    pub fn resolve(&self, base: &Path, sessions: &Path) -> Result<Resolved, String> {
        let name_re = Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$").unwrap();
        let timezone = match &self.timezone {
            None => crate::time::DisplayZone::system(),
            Some(name) if name.trim().is_empty() => crate::time::DisplayZone::system(),
            Some(name) => crate::time::DisplayZone::named(&text(name, "timezone")?)
                .ok_or_else(|| format!("timezone: unknown IANA timezone: {name}"))?,
        };
        let defaults = match &self.include {
            Some(values) => patterns(values, "include")?,
            None => DEFAULT_INCLUDE.iter().map(|s| s.to_string()).collect(),
        };
        let mut rows: Vec<(CustomSource, Vec<(String, String)>)> = self.sources.iter().cloned().map(|s| (s, Vec::new())).collect();
        let mut machine_names = BTreeSet::new();
        for machine in &self.machines {
            let name = text(&machine.name, "machine name")?;
            if !name_re.is_match(&name) {
                return Err(format!("invalid machine name: {name}"));
            }
            if !machine_names.insert(name.clone()) {
                return Err(format!("duplicate machine name: {name}"));
            }
            if machine.agents.is_empty() {
                return Err(format!("{name}.agents must be a nonempty list"));
            }
            for agent in &machine.agents {
                if !AGENTS.contains(&agent.as_str()) {
                    return Err(format!("unknown agent: {agent}; choose {}", AGENTS.join(", ")));
                }
                rows.push((
                    CustomSource {
                        name: format!("{name}-{agent}"),
                        path: agent_path(agent).into(),
                        host: machine.host.clone(),
                        user: machine.user.clone(),
                        port: machine.port,
                        identity_file: machine.identity_file.clone(),
                        format: if DATABASE_FORMATS.contains(&agent.as_str()) { agent.clone() } else { "files".into() },
                        include: agent_include(agent),
                        enabled: machine.enabled,
                    },
                    agent_extra_paths(agent),
                ));
            }
        }
        let mut sources = Vec::new();
        let mut names = BTreeSet::new();
        for (row, raw_extras) in rows {
            let name = text(&row.name, "source name")?;
            if !name_re.is_match(&name) || !names.insert(name.clone()) {
                return Err(format!("invalid or duplicate source name: {name}"));
            }
            let mut source_path = text(&row.path, &format!("{name}.path"))?;
            let include = match &row.include {
                Some(values) => patterns(values, &format!("{name}.include"))?,
                None => defaults.clone(),
            };
            let host = row.host.as_deref().filter(|host| !host.trim().is_empty());
            let mut identity = row.identity_file.clone().filter(|value| !value.trim().is_empty());
            let user = row.user.clone().filter(|value| !value.trim().is_empty());
            let port = row.port.unwrap_or(22);
            let mut extra_paths = Vec::with_capacity(raw_extras.len());
            if let Some(host) = host {
                if !name_re.is_match(&text(host, &format!("{name}.host"))?) {
                    return Err(format!("{name}.host must be a hostname or SSH alias"));
                }
                if let Some(user) = &user {
                    if !name_re.is_match(&text(user, &format!("{name}.user"))?) {
                        return Err(format!("invalid {name}.user"));
                    }
                }
                if !(1..=65535).contains(&port) {
                    return Err(format!("invalid {name}.port"));
                }
                if !(source_path.starts_with('/') || source_path.starts_with("~/")) {
                    return Err(format!("{name}.path must be absolute or start with ~/ on SSH hosts"));
                }
                if let Some(value) = &identity {
                    identity = Some(local_path(&text(value, &format!("{name}.identity_file"))?, base).to_string_lossy().into());
                }
                extra_paths = raw_extras;
            } else {
                if user.is_some() || row.port.is_some() || identity.is_some() {
                    return Err(format!("{name}: SSH options require host"));
                }
                let local = local_path(&source_path, base);
                let output = normalize(sessions);
                if output.starts_with(&local) || local.starts_with(&output) {
                    return Err(format!("{name}: source and output folders must not overlap"));
                }
                source_path = local.to_string_lossy().into();
                for (prefix, raw_extra) in raw_extras {
                    let extra_local = local_path(&raw_extra, base);
                    if output.starts_with(&extra_local) || extra_local.starts_with(&output) {
                        return Err(format!("{name}: source and output folders must not overlap"));
                    }
                    extra_paths.push((prefix, extra_local.to_string_lossy().into()));
                }
            }
            if row.format != "files" && !DATABASE_FORMATS.contains(&row.format.as_str()) {
                return Err(format!("{name}.format must be files, hermes, or opencode"));
            }
            sources.push(Source {
                name,
                path: source_path,
                extra_paths,
                include,
                host: host.map(str::to_string),
                user: if host.is_some() { user } else { None },
                port,
                identity_file: identity,
                format: row.format.clone(),
                enabled: row.enabled,
            });
        }
        Ok(Resolved {
            sources,
            timezone,
            pricing: self.pricing_overrides()?,
            subscriptions: self.validated_subscriptions()?,
        })
    }

    fn pricing_overrides(&self) -> Result<PricingOverrides, String> {
        let mut models = IndexMap::new();
        for (name, rates) in &self.pricing.models {
            let key = pricing_key(&text(name, "pricing model")?);
            let fields = [
                ("input", rates.input),
                ("output", rates.output),
                ("cache_read", rates.cache_read),
                ("cache_write", rates.cache_write),
            ];
            if models.contains_key(&key) || fields.iter().all(|(_, value)| value.is_none()) {
                return Err(format!(
                    "{name}: rates must use input, output, cache_read, or cache_write; model names must be unique"
                ));
            }
            let mut converted = Rates::new();
            for (field, value) in fields {
                let Some(value) = value else { continue };
                let rate = dollars_f64(value).ok_or_else(|| format!("{name}.{field}: rate must be finite and nonnegative"))?;
                let per_token = crate::money::to_f64(rate / Decimal::from(1_000_000));
                if dollars_f64(per_token).is_none() || (rate > Decimal::ZERO && per_token == 0.0) {
                    return Err(format!("{name}.{field}: rate is outside the supported range"));
                }
                converted.insert(crate::pricing::price_field(field).to_string(), per_token);
            }
            models.insert(key, converted);
        }
        let mut aliases = IndexMap::new();
        for (name, target) in &self.pricing.aliases {
            let key = pricing_key(&text(name, "pricing alias")?);
            if aliases.contains_key(&key) {
                return Err(format!("duplicate pricing alias: {name}"));
            }
            aliases.insert(key, text(target, &format!("pricing.aliases.{name}"))?);
        }
        if aliases.values().any(|target| aliases.contains_key(&pricing_key(target))) {
            return Err("pricing aliases must point to a price model, not another alias".into());
        }
        Ok(PricingOverrides { models, aliases })
    }

    fn validated_subscriptions(&self) -> Result<IndexMap<String, Vec<Period>>, String> {
        let date_re = Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap();
        let date_field = |value: &str, label: &str| -> Result<String, String> {
            if !date_re.is_match(value) {
                return Err(format!("{label}: use YYYY-MM-DD"));
            }
            chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
                .map(|date| date.format("%Y-%m-%d").to_string())
                .map_err(|_| format!("{label}: invalid date"))
        };
        let mut result = IndexMap::new();
        for (harness, periods) in &self.subscriptions {
            if !AGENTS.contains(&harness.as_str()) {
                return Err("subscriptions supports only claude, codex, pi, hermes, opencode, and antigravity".into());
            }
            let label = format!("subscriptions.{harness}");
            let mut converted = Vec::new();
            for period in periods {
                let start = period.start.as_deref().map(|value| date_field(value, &format!("{label}.start"))).transpose()?;
                let end = period.end.as_deref().map(|value| date_field(value, &format!("{label}.end"))).transpose()?;
                if period.payer != "self" && period.payer != "work" {
                    return Err(format!("{label}.payer: use self or work"));
                }
                if let (Some(start), Some(end)) = (&start, &end) {
                    if end < start {
                        return Err(format!("{label}: end precedes start"));
                    }
                }
                let amount = period.monthly_usd.and_then(dollars_f64);
                if amount.is_none() && !(period.payer == "work" && period.monthly_usd.is_none()) {
                    return Err(format!("{label}.monthly_usd: use a finite nonnegative amount"));
                }
                converted.push(Period {
                    start,
                    end,
                    payer: period.payer.clone(),
                    monthly_usd: amount.map(crate::money::to_f64),
                });
            }
            result.insert(harness.clone(), converted);
        }
        Ok(result)
    }
}

/// Convert a `tokpull.yaml` file into a `Config`. Relative paths in the YAML
/// file use its folder; the result stores them as absolute paths.
pub fn import_yaml(path: &Path) -> Result<Config, String> {
    let text = std::fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let value: serde_yaml::Value = serde_yaml::from_str(&text).map_err(|error| error.to_string())?;
    let mut json = serde_json::to_value(&value).map_err(|error| error.to_string())?;
    let object = json.as_object_mut().ok_or("config must be a YAML mapping")?;
    // The app owns the output folder and the price cache path.
    object.remove("output");
    if let Some(pricing) = object.get_mut("pricing").and_then(|value| value.as_object_mut()) {
        pricing.remove("cache");
    }
    let base = path.parent().unwrap_or(Path::new("."));
    let absolute = |value: &mut serde_json::Value, key: &str| {
        if let Some(text) = value.get(key).and_then(|v| v.as_str()) {
            if !text.starts_with('/') && !text.starts_with('~') && !text.starts_with('$') {
                let joined = local_path(text, base).to_string_lossy().into_owned();
                value[key] = joined.into();
            }
        }
    };
    for list in ["machines", "sources"] {
        if let Some(rows) = object.get_mut(list).and_then(|value| value.as_array_mut()) {
            for row in rows {
                absolute(row, "identity_file");
                if list == "sources" && row.get("host").is_none() {
                    absolute(row, "path");
                }
            }
        }
    }
    serde_json::from_value(json).map_err(|error| format!("{}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_dates() {
        let config = Config::from_toml(
            r#"
            timezone = "America/Chicago"
            [[machines]]
            name = "local"
            agents = ["claude", "opencode"]
            [subscriptions]
            claude = [{ monthly_usd = 20, end = 2026-09-30 }, { start = "2026-10-01", payer = "work" }]
            [pricing.models."gpt-oss:20b"]
            input = 0
            output = 0.5
            "#,
        )
        .unwrap();
        assert_eq!(config.subscriptions["claude"][0].end.as_deref(), Some("2026-09-30"));
        assert_eq!(config.subscriptions["claude"][0].monthly_usd, Some(20.0));
        let resolved = config.resolve(Path::new("/tmp"), Path::new("/tmp/x/sessions")).unwrap();
        assert_eq!(resolved.sources.len(), 2);
        assert_eq!(resolved.sources[1].format, "opencode");
        assert_eq!(resolved.pricing.models["gpt-oss:20b"]["output_cost_per_token"], 5e-7);
        let again = Config::from_toml(&config.to_toml().unwrap()).unwrap();
        assert_eq!(again, config);
    }

    #[test]
    fn antigravity_agent_defaults() {
        let config = Config::from_toml(
            r#"
            [[machines]]
            name = "local"
            agents = ["antigravity"]
            "#,
        )
        .unwrap();
        let resolved = config.resolve(Path::new("/tmp"), Path::new("/tmp/x/sessions")).unwrap();
        assert_eq!(resolved.sources.len(), 1);
        let source = &resolved.sources[0];
        assert_eq!(source.name, "local-antigravity");
        assert_eq!(source.format, "files");
        assert_eq!(source.include, vec!["transcript_full.jsonl"]);
        assert!(source.path.ends_with(".gemini/antigravity-cli/brain"), "{}", source.path);
        assert!(source.extra_paths.iter().any(|(prefix, p)| prefix == "orca" && p.ends_with("orca/agy-sessions")));
    }

    #[test]
    fn rejects_overlap_and_bad_ssh() {
        let mut config = Config::starter();
        config.sources.push(CustomSource {
            name: "x".into(),
            path: "/tmp/x".into(),
            host: None,
            user: Some("me".into()),
            port: None,
            identity_file: None,
            format: "files".into(),
            include: None,
            enabled: true,
        });
        let error = config.resolve(Path::new("/tmp"), Path::new("/tmp/out")).unwrap_err();
        assert!(error.contains("SSH options require host"), "{error}");
        config.sources[0].user = None;
        let error = config.resolve(Path::new("/tmp"), Path::new("/tmp/x/sessions")).unwrap_err();
        assert!(error.contains("must not overlap"), "{error}");
    }
}
