//! Scan collected session files and build the reconciled usage summary.
//!
//! This is a direct port of `build_summary` and `reconcile_claude` from the
//! original Python tool. Iteration order follows the Python dict order where it
//! changes the output; see the comments on each map.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use chrono::{DateTime, FixedOffset};
use indexmap::IndexMap;
use regex::Regex;
use rust_decimal::Decimal;
use serde_json::{json, Map, Value};

use crate::config::Period;
use crate::models::{coverage_model, normalize_model};
use crate::money::{dollars, epsilon, redecimal, round12};
use crate::pricing::{python_float, Pricing, TOKEN_FIELDS};
use crate::py::{as_str, count, int, number, object, object_or_empty, or, py_str, truthy};
use crate::records::session_records;

use crate::time::{iso_utc, parse_stamp, usage_date, utc_stamp, DisplayZone};

pub const LIMITS_FILE: &str = "limits.jsonl";
const SUFFIXES: [&str; 4] = ["json", "jsonc", "jsonl", "ndjson"];

pub type Tokens = [i64; 4];
type Session = (String, String);

/// One part of a dict key. Python keys mix strings, numbers, None, and tuples.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum K {
    S(String),
    I(i64),
    N,
    /// Any other JSON value, by its JSON text.
    V(String),
    T(Vec<K>),
}

impl K {
    fn s(text: &str) -> K {
        K::S(text.to_string())
    }

    fn from(value: Option<&Value>) -> K {
        match value {
            None | Some(Value::Null) => K::N,
            Some(Value::String(text)) => K::S(text.clone()),
            Some(Value::Number(n)) if n.is_i64() || n.is_u64() => {
                K::I(n.as_i64().unwrap_or_else(|| n.as_u64().unwrap_or(0) as i64))
            }
            Some(other) => K::V(other.to_string()),
        }
    }

    /// `value or (fallback...)`.
    fn or(value: Option<&Value>, fallback: K) -> K {
        if truthy(value) {
            K::from(value)
        } else {
            fallback
        }
    }

    /// Python `str()` of the key part.
    fn py_str(&self) -> String {
        match self {
            K::S(text) => text.clone(),
            K::T(_) => self.py_repr(),
            other => other.py_repr(),
        }
    }

    fn py_repr(&self) -> String {
        match self {
            K::S(text) => format!("'{}'", text.replace('\\', "\\\\").replace('\'', "\\'")),
            K::I(n) => n.to_string(),
            K::N => "None".into(),
            K::V(text) => text.clone(),
            K::T(items) => {
                let inner: Vec<String> = items.iter().map(K::py_repr).collect();
                if inner.len() == 1 {
                    format!("({},)", inner[0])
                } else {
                    format!("({})", inner.join(", "))
                }
            }
        }
    }
}

type Key = Vec<K>;

fn file_pos(file: &str, number: usize) -> K {
    K::T(vec![K::s(file), K::I(number as i64)])
}

/// One reconciled usage observation (a request, a cumulative row, or a snapshot model).
#[derive(Clone, Debug)]
pub struct Obs {
    pub model: String,
    pub raw_model: String,
    pub tokens: Tokens,
    pub cost: Option<Decimal>,
    pub session: Session,
    pub date: Option<String>,
    hour: Option<u32>,
    pub aggregate: bool,
    /// `None` when the service value is not a string; estimates then fail.
    pub service: Option<String>,
    pub fast_speed: bool,
    pub cache_write_1h: i64,
    pub stored_estimate: Option<Decimal>,
    pub hermes_estimate: Option<Decimal>,
    pub hermes_cost_source: Value,
    pub blocked: bool,
    pub recorded_token_cost: Option<[Decimal; 4]>,
    pub inferred_token_cost: bool,
    removed: bool,
}

#[derive(Clone, Debug)]
struct Request {
    date: Option<String>,
    harness: String,
    model: String,
    level: String,
    session: Session,
    hour: Option<u32>,
}

#[derive(Default)]
struct Info {
    sources: BTreeSet<String>,
    cwd: Option<String>,
    branch: Option<String>,
    first: Option<DateTime<FixedOffset>>,
    last: Option<DateTime<FixedOffset>>,
}

struct ToolCall {
    date: Option<String>,
    harness: String,
    model: String,
    tool: String,
    session: Option<Session>,
}

#[derive(Clone)]
struct Snapshot {
    usage: Map<String, Value>,
    total: Option<Value>,
    unknown_cost: bool,
    file: String,
    record: usize,
    mtime_ns: i128,
    date: Option<String>,
    before: HashMap<Key, Tokens>,
}

struct ModelValues {
    tokens: Tokens,
    cost: Decimal,
}

fn token_counts(usage: &Map<String, Value>, style: &str) -> Tokens {
    let keys: [&str; 4] = match style {
        "pi" => ["input", "output", "cacheRead", "cacheWrite"],
        "claude" => ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"],
        "snapshot" => ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"],
        "codex" => ["input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens"],
        _ => TOKEN_FIELDS,
    };
    let mut counts = keys.map(|key| count(usage.get(key)).unwrap_or(0));
    if style == "codex" {
        // Codex input includes cached tokens. Other formats report them separately.
        counts[0] = (counts[0] - counts[2] - counts[3]).max(0);
    }
    counts
}

fn sum(tokens: &Tokens) -> i128 {
    tokens.iter().map(|&v| v as i128).sum()
}

fn tokens_json(tokens: &Tokens, total: bool) -> Value {
    let mut map = Map::new();
    for (index, field) in TOKEN_FIELDS.iter().enumerate() {
        map.insert(field.to_string(), tokens[index].into());
    }
    if total {
        map.insert("total".into(), (sum(tokens) as i64).into());
    }
    Value::Object(map)
}

fn add(target: &mut Tokens, other: &Tokens) {
    for index in 0..4 {
        target[index] += other[index];
    }
}

static AGENT_SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"-(claude|codex|pi|hermes|opencode|antigravity)$").unwrap());
static EXIT_CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^Process exited with code (-?\d+)\s*$").unwrap());

/// Machine sources are named <machine>-<agent>. Custom sources keep their name.
pub fn host_name(source: &str) -> String {
    let stripped = AGENT_SUFFIX.replace(source, "");
    if stripped.is_empty() {
        source.to_string()
    } else {
        stripped.into_owned()
    }
}

fn session_host(info: &HashMap<Session, Info>, session: &Session) -> String {
    match info.get(session).and_then(|item| item.sources.iter().next()) {
        Some(source) => host_name(source),
        None => "unknown".into(),
    }
}

/// Use result metadata, not arbitrary tool output, to classify outcomes.
pub fn tool_outcome(result: &Map<String, Value>, harness: &str) -> &'static str {
    for field in ["is_error", "isError"] {
        if let Some(Value::Bool(flag)) = result.get(field) {
            return if *flag { "failure" } else { "success" };
        }
    }
    if harness == "claude" {
        // Claude tool_result omits is_error for normal results.
        return "success";
    }
    let mut parsed = None;
    let output = match result.get("output") {
        Some(Value::String(text)) => {
            if harness == "codex" {
                let header = text.split("\nOutput:").next().unwrap_or("");
                if let Some(captures) = EXIT_CODE.captures(header) {
                    if header.starts_with("Chunk ID:") || header.starts_with("Wall time:") {
                        let code = captures[1].trim_start_matches('-');
                        return if code.bytes().all(|b| b == b'0') { "success" } else { "failure" };
                    }
                }
            }
            match crate::records::parse_json(text) {
                Some(value) => {
                    parsed = Some(value);
                    parsed.as_ref()
                }
                None => return "unknown",
            }
        }
        other => other,
    };
    if let Some(Value::Object(output)) = output {
        let metadata = object(output.get("metadata")).unwrap_or(output);
        if let Some(code) = int(metadata.get("exit_code")) {
            return if code == 0 { "success" } else { "failure" };
        }
        for field in ["is_error", "isError"] {
            if let Some(Value::Bool(flag)) = output.get(field) {
                return if *flag { "failure" } else { "success" };
            }
        }
    }
    let _ = parsed;
    "unknown"
}

/// Flatten one Codex rate-limit object into one row per window.
pub fn limit_rows(limits: Option<&Value>, observed_at: Option<String>, source: &str, origin: Option<&str>) -> Vec<Map<String, Value>> {
    let (Some(Value::Object(limits)), Some(observed_at)) = (limits, observed_at) else { return Vec::new() };
    let pick = |map: &Map<String, Value>, a: &str, b: &str| -> Option<Value> {
        match map.get(a) {
            Some(value) => Some(value.clone()),
            None => map.get(b).cloned(),
        }
    };
    let mut rows = Vec::new();
    for window in ["primary", "secondary"] {
        let Some(Value::Object(value)) = limits.get(window) else { continue };
        let used = pick(value, "used_percent", "usedPercent");
        let minutes = pick(value, "window_minutes", "windowDurationMins");
        let resets = pick(value, "resets_at", "resetsAt");
        let (Some(used), Some(minutes)) = (number(used.as_ref()), int(minutes.as_ref())) else { continue };
        if minutes <= 0 {
            continue;
        }
        let resets = int(resets.as_ref())
            .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
            .map(|stamp| iso_utc(&stamp.fixed_offset()));
        let limit_id = pick(limits, "limit_id", "limitId");
        let limit_id = if truthy(limit_id.as_ref()) { limit_id.unwrap() } else { Value::from("codex") };
        let mut row = Map::new();
        row.insert("observed_at".into(), observed_at.clone().into());
        row.insert("harness".into(), "codex".into());
        row.insert("source".into(), source.into());
        row.insert("origin".into(), origin.map(Value::from).unwrap_or(Value::Null));
        row.insert("limit_id".into(), limit_id);
        row.insert("plan".into(), pick(limits, "plan_type", "planType").unwrap_or(Value::Null));
        row.insert("window_minutes".into(), minutes.into());
        row.insert("used_percent".into(), json!(used));
        row.insert("resets_at".into(), resets.map(Value::from).unwrap_or(Value::Null));
        rows.push(row);
    }
    rows
}

fn snapshot_values(usage: &Map<String, Value>) -> IndexMap<String, ModelValues> {
    let mut values: IndexMap<String, ModelValues> = IndexMap::new();
    for (name, model_usage) in usage {
        let Some(model_usage) = model_usage.as_object() else { continue };
        let row = values.entry(normalize_model(name)).or_insert(ModelValues { tokens: [0; 4], cost: Decimal::ZERO });
        add(&mut row.tokens, &token_counts(model_usage, "snapshot"));
        row.cost += dollars(model_usage.get("costUSD")).unwrap_or(Decimal::ZERO);
    }
    values
}

fn snapshot_dominates(left: &Snapshot, right: &Snapshot) -> bool {
    let left_values = snapshot_values(&left.usage);
    for (model, row) in snapshot_values(&right.usage) {
        let (tokens, cost) = match left_values.get(&model) {
            Some(other) => (other.tokens, other.cost),
            None => ([0; 4], Decimal::ZERO),
        };
        if cost + epsilon() < row.cost {
            return false;
        }
        if (0..4).any(|i| tokens[i] < row.tokens[i]) {
            return false;
        }
    }
    match (dollars(left.total.as_ref()), dollars(right.total.as_ref())) {
        (Some(left), Some(right)) => left + epsilon() >= right,
        _ => true,
    }
}

fn float(value: Decimal) -> Value {
    json!(crate::money::to_f64(value))
}

/// The scan state. Field comments give the Python name and order rules.
struct Scan<'a> {
    zone: &'a DisplayZone,
    /// `observations`: insertion order matters for audit issue order.
    observations: IndexMap<Key, Obs>,
    requests: HashMap<Key, Request>,
    tool_calls: HashMap<Key, ToolCall>,
    tool_results: HashMap<Key, &'static str>,
    /// Snapshot candidates by session ID.
    snapshots: BTreeMap<String, Vec<Snapshot>>,
    /// Claude message positions: (file, record number).
    locations: HashMap<Key, Vec<(u32, usize)>>,
    files: Vec<String>,
    detailed_codex: HashSet<String>,
    aliases: BTreeMap<String, BTreeSet<String>>,
    errors: BTreeMap<String, usize>,
    files_scanned: usize,
    first_dates: HashMap<String, String>,
    limit_samples: Vec<Map<String, Value>>,
    info: HashMap<Session, Info>,
    stamp: Option<DateTime<FixedOffset>>,
    source: String,
}

impl Scan<'_> {
    fn touch(&mut self, session: Session, stamp: Option<DateTime<FixedOffset>>, source: Option<&str>, cwd: Option<&Value>, branch: Option<&Value>) {
        let info = self.info.entry(session).or_default();
        if let Some(source) = source.filter(|s| !s.is_empty()) {
            info.sources.insert(source.to_string());
        }
        if let Some(Value::String(cwd)) = cwd {
            if !cwd.is_empty() && info.cwd.is_none() {
                info.cwd = Some(cwd.clone());
            }
        }
        if let Some(Value::String(branch)) = branch {
            if !branch.is_empty() && branch != "HEAD" {
                info.branch = Some(branch.clone());
            }
        }
        if let Some(stamp) = stamp {
            info.first = Some(match info.first {
                Some(first) if first <= stamp => first,
                _ => stamp,
            });
            info.last = Some(match info.last {
                Some(last) if last >= stamp => last,
                _ => stamp,
            });
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn observe(
        &mut self,
        key: Key,
        raw_model: Option<&str>,
        tokens: Tokens,
        usage: Option<&Map<String, Value>>,
        snapshot: bool,
        cost: Option<Decimal>,
        session: Session,
        service: Option<String>,
        date: Option<String>,
        effort: Option<&Value>,
        estimate: Option<Decimal>,
    ) {
        let Some(raw_model) = raw_model.filter(|m| !m.is_empty() && *m != "<synthetic>") else { return };
        let model = normalize_model(raw_model);
        self.aliases.entry(model.clone()).or_default().insert(raw_model.to_string());
        if !snapshot {
            let level = match effort {
                Some(Value::String(text)) => text.trim().to_lowercase(),
                _ => "unknown".into(),
            };
            let level = match level.as_str() {
                "none" | "disabled" => "off".to_string(),
                "extra_high" => "xhigh".to_string(),
                _ => level,
            };
            let level = if ["off", "minimal", "low", "medium", "high", "xhigh"].contains(&level.as_str()) { level } else { "unknown".into() };
            let stamp = self.stamp;
            let source = self.source.clone();
            self.touch(session.clone(), stamp, Some(&source), None, None);
            let request = Request {
                date: date.clone(),
                harness: session.0.clone(),
                model: model.clone(),
                level: level.clone(),
                session: session.clone(),
                hour: stamp.map(|s| self.zone.hour_of(&s)),
            };
            let replace = match self.requests.get(&key) {
                None => true,
                Some(prior) => prior.level == "unknown" && level != "unknown",
            };
            if replace {
                self.requests.insert(key.clone(), request);
            }
        }
        let empty = Map::new();
        let usage = usage.unwrap_or(&empty);
        let hour_tokens = match usage.get("cache_creation") {
            Some(Value::Object(cache)) => match cache.get("ephemeral_1h_input_tokens") {
                None => Some(0),
                value => count(value),
            },
            _ => Some(0),
        };
        let service_value = match usage.get("service_tier") {
            value if truthy(value) => value.and_then(Value::as_str).map(str::to_string),
            _ => service,
        };
        let item = Obs {
            model,
            raw_model: raw_model.to_string(),
            tokens,
            cost,
            session: session.clone(),
            date: date.clone(),
            hour: self.stamp.map(|stamp| self.zone.hour_of(&stamp)),
            aggregate: snapshot,
            service: service_value,
            fast_speed: as_str(usage.get("speed")) == Some("fast"),
            cache_write_1h: hour_tokens.unwrap_or(0),
            stored_estimate: estimate,
            hermes_estimate: None,
            hermes_cost_source: Value::Null,
            blocked: false,
            recorded_token_cost: None,
            inferred_token_cost: false,
            removed: false,
        };
        if let Some(date) = &date {
            if tokens.iter().any(|&v| v != 0) || cost.is_some() {
                let first = self.first_dates.entry(session.0.clone()).or_insert_with(|| date.clone());
                if date < first {
                    *first = date.clone();
                }
            }
        }
        match self.observations.get(&key) {
            None => {
                self.observations.insert(key, item);
            }
            Some(prior) => {
                // Claude can repeat a message ID with a larger final usage count.
                let replace = sum(&item.tokens) > sum(&prior.tokens)
                    || (prior.cost.is_none() && item.cost.is_some())
                    || (estimate.is_some() && prior.stored_estimate.is_none() && prior.tokens == item.tokens);
                if replace {
                    self.observations.insert(key, item);
                }
            }
        }
    }


    fn file_id(&mut self, file: &str) -> u32 {
        if self.files.last().map(String::as_str) != Some(file) {
            self.files.push(file.to_string());
        }
        (self.files.len() - 1) as u32
    }
}

/// Every collected file, in Python `sorted(folder.rglob("*"))` order.
fn collected_files(output: &Path) -> Vec<(String, PathBuf)> {
    let mut folders: Vec<PathBuf> = match std::fs::read_dir(output) {
        Ok(entries) => entries.filter_map(|e| e.ok()).map(|e| e.path()).collect(),
        Err(_) => Vec::new(),
    };
    folders.sort();
    let mut files = Vec::new();
    for folder in folders {
        let Some(name) = folder.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
        let Ok(meta) = std::fs::symlink_metadata(&folder) else { continue };
        if !meta.is_dir() || name.starts_with('.') {
            continue;
        }
        let mut found = Vec::new();
        walk(&folder, &mut found);
        // Path order compares components, as Python's PurePath ordering does.
        found.sort();
        for path in found {
            let suffix = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            if SUFFIXES.contains(&suffix) {
                files.push((name.clone(), path));
            }
        }
    }
    files
}

fn walk(folder: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            walk(&path, found);
        } else if kind.is_file() {
            found.push(path);
        }
    }
}

fn relative(path: &Path, base: &Path) -> String {
    path.strip_prefix(base).unwrap_or(path).to_string_lossy().into_owned()
}

fn mtime_ns(path: &Path) -> i128 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).map(|m| m.mtime() as i128 * 1_000_000_000 + m.mtime_nsec() as i128).unwrap_or(0)
}

pub struct SummaryInput<'a> {
    pub output: &'a Path,
    pub pricing: &'a Pricing,
    pub subscriptions: &'a IndexMap<String, Vec<Period>>,
    pub zone: &'a DisplayZone,
}

pub fn build_summary(input: SummaryInput) -> Result<Value, String> {
    let output = input.output;
    let pricing = input.pricing;
    let zone = input.zone;
    let mut scan = Scan {
        zone,
        observations: IndexMap::new(),
        requests: HashMap::new(),
        tool_calls: HashMap::new(),
        tool_results: HashMap::new(),
        snapshots: BTreeMap::new(),
        locations: HashMap::new(),
        files: Vec::new(),
        detailed_codex: HashSet::new(),
        aliases: BTreeMap::new(),
        errors: BTreeMap::new(),
        files_scanned: 0,
        first_dates: HashMap::new(),
        limit_samples: Vec::new(),
        info: HashMap::new(),
        stamp: None,
        source: String::new(),
    };

    for (folder, path) in collected_files(output) {
        scan_file(&mut scan, output, &folder, &path);
    }

    let limits_path = output.join(LIMITS_FILE);
    if limits_path.is_file() {
        let key = limits_path.to_string_lossy().into_owned();
        for record in session_records(&limits_path, &mut |_| *scan.errors.entry(key.clone()).or_insert(0) += 1) {
            if utc_stamp(record.get("observed_at")).is_some()
                && int(record.get("window_minutes")).is_some()
                && number(record.get("used_percent")).is_some()
            {
                scan.limit_samples.push(record);
            }
        }
    }
    // Each Codex turn repeats the current limits. Copies from several machines
    // also repeat them. Keep the first observation of each distinct state.
    let mut samples = std::mem::take(&mut scan.limit_samples);
    samples.sort_by(|a, b| as_str(a.get("observed_at")).cmp(&as_str(b.get("observed_at"))));
    let mut limits: IndexMap<(K, i64, K, u64), Map<String, Value>> = IndexMap::new();
    for sample in samples {
        let key = (
            K::from(sample.get("limit_id")),
            int(sample.get("window_minutes")).unwrap_or(0),
            K::from(sample.get("resets_at")),
            number(sample.get("used_percent")).unwrap_or(0.0).to_bits(),
        );
        limits.entry(key).or_insert(sample);
    }

    let claude_keys: Vec<Key> = scan.observations.keys().filter(|key| key[0] == K::s("claude")).cloned().collect();
    let (selected, audits, affected) = reconcile_claude(&mut scan);
    let mut covered: HashMap<(String, String), Vec<Obs>> = HashMap::new();
    for key in &claude_keys {
        let item = &scan.observations[key];
        if item.removed {
            covered.entry((item.session.1.clone(), item.model.clone())).or_default().push(item.clone());
        }
    }
    for (key, item) in scan.observations.iter_mut() {
        if key[0] == K::s("codex-fallback") {
            if let K::S(session) = &key[1] {
                if scan.detailed_codex.contains(session) {
                    item.removed = true;
                    scan.requests.remove(key);
                }
            }
        }
    }
    let cache_hourly = hourly_cache(&scan);
    scan.observations.retain(|_, item| !item.removed);
    for (sid, snapshot) in &selected {
        for (raw_model, usage) in &snapshot.usage {
            let Some(usage) = usage.as_object() else { continue };
            let key = vec![K::s("claude-snapshot"), K::s(sid), K::s(raw_model)];
            scan.observe(
                key.clone(),
                Some(raw_model),
                token_counts(usage, "snapshot"),
                Some(usage),
                true,
                dollars(usage.get("costUSD")),
                ("claude".into(), sid.clone()),
                Some("standard".into()),
                snapshot.date.clone(),
                None,
                None,
            );
            if let Some(item) = scan.observations.get_mut(&key) {
                if affected.contains_key(sid) {
                    item.blocked = true;
                }
                let messages = covered.get(&(sid.clone(), item.model.clone()));
                if let Some(parts) = recorded_cost_split(item, pricing, messages.map(Vec::as_slice)) {
                    item.recorded_token_cost = Some(parts);
                    item.inferred_token_cost = true;
                }
            }
        }
    }

    let mut summary = finish(scan, input.subscriptions, pricing, selected, audits, affected, limits.into_values().collect(), output)?;
    summary["cache_hourly"] = cache_hourly.into();
    Ok(summary)
}

fn hourly_cache(scan: &Scan<'_>) -> Vec<Value> {
    let mut hours = BTreeMap::new();
    for item in scan.observations.values() {
        let (Some(date), Some(hour)) = (&item.date, item.hour) else { continue };
        // Claude messages keep their original hour when snapshots cover their usage.
        if item.aggregate || (item.removed && item.session.0 != "claude") {
            continue;
        }
        let [input, _, read, write] = item.tokens;
        if input + read + write <= 0 {
            continue;
        }
        let key = (date, hour, &item.session.0, session_host(&scan.info, &item.session), &item.model);
        add(hours.entry(key).or_insert([0; 4]), &item.tokens);
    }

    hours.into_iter().map(|((date, hour, harness, host, model), [input, _, read, write])| {
        json!({"date": date, "hour": hour, "harness": harness, "host": host, "model": model,
               "input_tokens": input, "cache_read_tokens": read, "cache_write_tokens": write})
    }).collect()
}

fn skip_antigravity_copy(path: &Path) -> bool {
    let parts: Vec<String> = path.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    if parts.windows(3).any(|w| w[0] == ".system_generated" && w[1] == "logs" && w[2] == "chunks") {
        return true;
    }
    parts.len() >= 3
        && parts[parts.len() - 3] == ".system_generated"
        && parts[parts.len() - 2] == "logs"
        && parts[parts.len() - 1] == "transcript.jsonl"
        && path.with_file_name("transcript_full.jsonl").is_file()
}

const ANTIGRAVITY_EFFORT_SUFFIXES: [(&str, &str); 9] = [
    ("-extra-high", "xhigh"),
    ("-extra_high", "xhigh"),
    ("-xhigh", "xhigh"),
    ("-minimal", "minimal"),
    ("-medium", "medium"),
    ("-high", "high"),
    ("-low", "low"),
    ("-none", "off"),
    ("-off", "off"),
];

/// Separate a trailing effort level from an Antigravity model name.
fn split_antigravity_model(name: &str) -> (&str, Option<&'static str>) {
    let trimmed = name.trim();
    let lower = trimmed.to_ascii_lowercase();
    for (suffix, effort) in ANTIGRAVITY_EFFORT_SUFFIXES {
        if lower.ends_with(suffix) && trimmed.len() > suffix.len() {
            return (&trimmed[..trimmed.len() - suffix.len()], Some(effort));
        }
    }
    (trimmed, None)
}

fn antigravity_sid(path: &Path, output: &Path, fallback: &str) -> String {
    let rel = path.strip_prefix(output).unwrap_or(path);
    let parts: Vec<String> = rel.components().skip(1).map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    if let Some(idx) = parts.iter().position(|p| p == ".system_generated") {
        if idx > 0 && !parts[idx - 1].is_empty() {
            return parts[idx - 1].clone();
        }
    }
    fallback.to_string()
}

fn scan_file(scan: &mut Scan, output: &Path, folder: &str, path: &Path) {
    if skip_antigravity_copy(path) {
        return;
    }
    let fallback = relative(path, output);
    let ag_sid = antigravity_sid(path, output, &fallback);
    let mut pending_ag_tools: VecDeque<Key> = VecDeque::new();
    let mut session = fallback.clone();
    let mut model: Option<String> = Some("unknown".into());
    let mut service: Option<String> = Some("standard".into());
    let mut effort: Option<Value> = None;
    let mut pending_claude: HashMap<String, IndexMap<Key, Tokens>> = HashMap::new();
    let mut pending_dates: HashMap<String, String> = HashMap::new();
    let mut session_date: Option<String> = None;
    let mut previous_total: Tokens = [0; 4];
    let mut file_mtime: Option<i128> = None;
    scan.source = folder.to_string();
    let error_key = path.to_string_lossy().into_owned();
    let zone = scan.zone;
    let mut number = 0usize;
    // Text of a string-or-default model: `value or "unknown"` keeps non-strings as None.
    let model_or_unknown = |value: Option<&Value>| -> Option<String> {
        match or(value, None) {
            None => Some("unknown".into()),
            Some(Value::String(text)) => Some(text.clone()),
            Some(_) => None,
        }
    };
    let claude_sid = |record: &Map<String, Value>| -> String {
        match or(record.get("sessionId"), record.get("session_id")) {
            Some(value) if truthy(Some(value)) => py_str(value),
            _ => fallback.clone(),
        }
    };
    for item in crate::records::records(path) {
        let Ok(record) = item else {
            *scan.errors.entry(error_key.clone()).or_insert(0) += 1;
            continue;
        };
        let record = &record;
        let number = {
            number += 1;
            number - 1
        };
        let kind = as_str(record.get("type"));
        let kind_missing = matches!(record.get("type"), None | Some(Value::Null));
        let payload = object_or_empty(record.get("payload"));
        // Codex stores automatic safety checks in separate guardian rollouts.
        // The header precedes tool calls, limits, and the first model record.
        if kind == Some("session_meta")
            && payload.get("source").and_then(|source| source.pointer("/subagent/other")).and_then(Value::as_str) == Some("guardian")
        {
            return;
        }
        let source_field = as_str(record.get("source"));
        let is_ag = matches!(
            (source_field, kind),
            (Some("MODEL"), Some("PLANNER_RESPONSE" | "GENERIC")) | (Some("USER_EXPLICIT"), Some("USER_INPUT"))
        );
        let message = object_or_empty(record.get("message"));
        scan.stamp = parse_stamp(record.get("timestamp"))
            .or_else(|| parse_stamp(message.get("timestamp")))
            .or_else(|| if is_ag { parse_stamp(record.get("created_at")) } else { None });
        if matches!(kind, Some("assistant" | "user")) && matches!(record.get("cwd"), Some(Value::String(_))) {
            let stamp = scan.stamp;
            scan.touch(("claude".into(), claude_sid(record)), stamp, Some(folder), record.get("cwd"), record.get("gitBranch"));
        }
        let date = usage_date(record.get("timestamp"), zone)
            .or_else(|| usage_date(message.get("timestamp"), zone))
            .or_else(|| if is_ag { usage_date(record.get("created_at"), zone) } else { None });
        let content: &[Value] = match message.get("content") {
            Some(Value::Array(items)) => items,
            _ => &[],
        };
        // Claude records carry sessionId. This includes api-request-blob records,
        // which repeat earlier assistant messages and their tool calls.
        let harness = if matches!(kind, Some("assistant" | "user")) || record.contains_key("sessionId") { "claude" } else { "pi" };
        for (index, block) in content.iter().enumerate() {
            let Some(block) = block.as_object() else { continue };
            let block_type = as_str(block.get("type"));
            if matches!(block_type, Some("tool_use" | "toolCall"))
                && (kind == Some("assistant") || as_str(message.get("role")) == Some("assistant"))
            {
                let Some(name) = as_str(block.get("name")).filter(|n| !n.is_empty()) else { continue };
                let key = vec![
                    K::s(harness),
                    K::or(block.get("id"), K::T(vec![K::s(&fallback), K::I(number as i64), K::I(index as i64)])),
                ];
                let owner = if harness == "claude" { ("claude".to_string(), claude_sid(record)) } else { ("pi".to_string(), session.clone()) };
                let message_model = match or(message.get("model"), None) {
                    Some(Value::String(text)) => Some(text.clone()),
                    Some(_) => None,
                    None => model.clone(),
                };
                scan.tool_calls.entry(key).or_insert(ToolCall {
                    date: date.clone().or_else(|| session_date.clone()),
                    harness: harness.into(),
                    model: normalize_model(message_model.as_deref().unwrap_or("unknown")),
                    tool: name.into(),
                    session: Some(owner),
                });
            } else if block_type == Some("tool_result") {
                let key = vec![K::s("claude"), K::from(block.get("tool_use_id"))];
                let outcome = tool_outcome(block, "claude");
                if scan.tool_results.get(&key) != Some(&"failure") {
                    scan.tool_results.insert(key, outcome);
                }
            }
        }
        if kind == Some("message") && as_str(message.get("role")) == Some("toolResult") {
            let key = vec![K::s("pi"), K::from(message.get("toolCallId"))];
            let outcome = tool_outcome(message, "pi");
            if scan.tool_results.get(&key) != Some(&"failure") && outcome != "unknown" {
                scan.tool_results.insert(key, outcome);
            }
        }
        if kind == Some("response_item") {
            let item_type = as_str(payload.get("type"));
            let key = vec![K::s("codex"), K::or(payload.get("call_id"), file_pos(&fallback, number))];
            if matches!(item_type, Some("function_call" | "custom_tool_call")) {
                if let Some(name) = as_str(payload.get("name")).filter(|n| !n.is_empty()) {
                    scan.tool_calls.entry(key).or_insert(ToolCall {
                        date: date.clone().or_else(|| session_date.clone()),
                        harness: "codex".into(),
                        model: normalize_model(model.as_deref().unwrap_or("unknown")),
                        tool: name.into(),
                        session: Some(("codex".into(), session.clone())),
                    });
                }
            } else if matches!(item_type, Some("function_call_output" | "custom_tool_call_output")) {
                let outcome = tool_outcome(payload, "codex");
                if scan.tool_results.get(&key) != Some(&"failure") && outcome != "unknown" {
                    scan.tool_results.insert(key, outcome);
                }
            }
        }
        let payload_type = as_str(payload.get("type"));
        match kind {
            Some("USER_INPUT") if source_field == Some("USER_EXPLICIT") => {
                pending_ag_tools.clear();
                let stamp = scan.stamp;
                scan.touch(("antigravity".into(), ag_sid.clone()), stamp, Some(folder), None, None);
            }
            Some("PLANNER_RESPONSE") if source_field == Some("MODEL") => {
                pending_ag_tools.clear();
                let step = int(record.get("step_index")).unwrap_or(number as i64);
                let step_key = K::or(record.get("step_index"), file_pos(&fallback, number));
                let key = vec![K::s("antigravity"), K::S(ag_sid.clone()), K::or(record.get("response_id"), step_key)];
                let counts: Tokens = [
                    count(record.get("input_tokens")).unwrap_or(0),
                    count(record.get("output_tokens")).unwrap_or(0),
                    count(record.get("cache_read_tokens")).unwrap_or(0),
                    0,
                ];
                let raw_model = model_or_unknown(record.get("model"));
                let (parsed_model, parsed_effort) = match raw_model.as_deref() {
                    Some(name) => {
                        let (base, effort) = split_antigravity_model(name);
                        (Some(base), effort.map(|level| Value::String(level.to_string())))
                    }
                    None => (None, None),
                };
                let tool_model = normalize_model(parsed_model.unwrap_or("unknown"));
                scan.observe(
                    key,
                    parsed_model,
                    counts,
                    None,
                    false,
                    None,
                    ("antigravity".into(), ag_sid.clone()),
                    Some("standard".into()),
                    date.clone(),
                    parsed_effort.as_ref(),
                    None,
                );
                if let Some(Value::Array(calls)) = record.get("tool_calls") {
                    for (index, call) in calls.iter().enumerate() {
                        let Some(call) = call.as_object() else { continue };
                        let Some(name) = as_str(call.get("name")).filter(|n| !n.is_empty()) else { continue };
                        let call_key = vec![K::s("antigravity"), K::S(ag_sid.clone()), K::I(step), K::I(index as i64)];
                        scan.tool_calls.entry(call_key.clone()).or_insert(ToolCall {
                            date: date.clone(),
                            harness: "antigravity".into(),
                            model: tool_model.clone(),
                            tool: name.into(),
                            session: Some(("antigravity".into(), ag_sid.clone())),
                        });
                        pending_ag_tools.push_back(call_key);
                    }
                }
            }
            Some("GENERIC") if source_field == Some("MODEL") => {
                if let Some(call_key) = pending_ag_tools.pop_front() {
                    let outcome = match int(record.get("exit_code")) {
                        Some(0) => "success",
                        Some(_) => "failure",
                        None => match as_str(record.get("status")) {
                            Some("ERROR") => "failure",
                            Some("DONE") => "success",
                            _ => "unknown",
                        },
                    };
                    if scan.tool_results.get(&call_key) != Some(&"failure") && outcome != "unknown" {
                        scan.tool_results.insert(call_key, outcome);
                    }
                }
            }
            Some("opencode-usage") => {
                let (Some(usage), Some(sid), Some(mid)) =
                    (object(record.get("usage")), as_str(record.get("session_id")), as_str(record.get("message_id")))
                else {
                    continue;
                };
                let Some(step) = int(record.get("step")) else { continue };
                let key = vec![K::s("opencode"), K::s(sid), K::s(mid), K::I(step)];
                let estimate = dollars(record.get("estimated_cost_usd")).filter(|e| !e.is_zero());
                scan.observe(
                    key,
                    model_or_unknown(record.get("model")).as_deref(),
                    token_counts(usage, "normalized"),
                    Some(usage),
                    false,
                    None,
                    ("opencode".into(), sid.into()),
                    Some("standard".into()),
                    date,
                    record.get("effort"),
                    estimate,
                );
            }
            Some("opencode-tool") => {
                let (Some(name), Some(mid), Some(call_id)) = (
                    as_str(record.get("tool")).filter(|v| !v.is_empty()),
                    as_str(record.get("message_id")).filter(|v| !v.is_empty()),
                    as_str(record.get("call_id")).filter(|v| !v.is_empty()),
                ) else {
                    continue;
                };
                let key = vec![K::s("opencode"), K::s(mid), K::s(call_id)];
                let sid = as_str(record.get("session_id"));
                let tool_model = model_or_unknown(record.get("model"));
                scan.tool_calls.entry(key.clone()).or_insert(ToolCall {
                    date: date.clone(),
                    harness: "opencode".into(),
                    model: normalize_model(tool_model.as_deref().unwrap_or("unknown")),
                    tool: name.into(),
                    session: sid.map(|sid| ("opencode".into(), sid.into())),
                });
                let outcome = match record.get("status").map(py_str).as_deref() {
                    Some("completed") => "success",
                    Some("error") => "failure",
                    _ => "unknown",
                };
                if scan.tool_results.get(&key) != Some(&"failure") && outcome != "unknown" {
                    scan.tool_results.insert(key, outcome);
                }
            }
            Some("opencode-session") => {
                if let Some(sid) = as_str(record.get("session_id")) {
                    scan.touch(("opencode".into(), sid.into()), None, Some(folder), record.get("directory"), None);
                }
            }
            Some("hermes-usage") => {
                let sid = match record.get("session_id") {
                    value if truthy(value) => py_str(value.unwrap()),
                    _ => fallback.clone(),
                };
                let key = vec![
                    K::s("hermes"),
                    K::S(sid.clone()),
                    K::from(record.get("model")),
                    K::from(record.get("billing_provider")),
                    K::from(record.get("billing_base_url")),
                    K::from(record.get("billing_mode")),
                    K::from(record.get("task")),
                ];
                let mut usage = Map::new();
                for (field, column) in TOKEN_FIELDS.iter().zip(["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"]) {
                    usage.insert(field.to_string(), record.get(column).cloned().unwrap_or(json!(0)));
                }
                let mut actual = dollars(record.get("actual_cost_usd"));
                // Hermes defaults actual costs to zero even when no charge is known.
                if actual.is_some_and(|a| a.is_zero()) && as_str(record.get("cost_status")) != Some("actual") {
                    actual = None;
                }
                scan.observe(
                    key.clone(),
                    model_or_unknown(record.get("model")).as_deref(),
                    token_counts(&usage, "normalized"),
                    Some(&usage),
                    false,
                    actual,
                    ("hermes".into(), sid),
                    Some("standard".into()),
                    date,
                    None,
                    None,
                );
                scan.requests.remove(&key); // Cumulative rows are not individual requests.
                if let Some(item) = scan.observations.get_mut(&key) {
                    item.aggregate = true;
                    if let Some(estimate) = dollars(record.get("estimated_cost_usd")) {
                        if estimate > Decimal::ZERO || as_str(record.get("cost_status")) == Some("estimated") {
                            item.hermes_estimate = Some(estimate);
                            item.hermes_cost_source = record.get("cost_source").cloned().unwrap_or(Value::Null);
                        }
                    }
                }
            }
            Some("session") => {
                session = match record.get("id") {
                    value if truthy(value) => py_str(value.unwrap()),
                    _ => fallback.clone(),
                };
                session_date = date;
                let stamp = scan.stamp;
                scan.touch(("pi".into(), session.clone()), stamp, Some(folder), record.get("cwd"), None);
            }
            Some("session_meta") => {
                session = match payload.get("id") {
                    value if truthy(value) => py_str(value.unwrap()),
                    _ => fallback.clone(),
                };
                session_date = date.or_else(|| usage_date(payload.get("timestamp"), zone));
                let branch = object(payload.get("git")).and_then(|git| git.get("branch"));
                let stamp = scan.stamp;
                scan.touch(("codex".into(), session.clone()), stamp, Some(folder), payload.get("cwd"), branch);
            }
            Some("thinking_level_change") => {
                effort = record.get("thinkingLevel").cloned();
            }
            Some("turn_context") => {
                model = model_or_unknown(payload.get("model"));
                effort = or(payload.get("effort"), payload.get("reasoning_effort")).cloned();
            }
            Some("event_msg") if payload_type == Some("thread_settings_applied") => {
                service = match payload.get("thread_settings") {
                    Some(Value::Object(settings)) => match or(settings.get("service_tier"), None) {
                        None => Some("standard".into()),
                        Some(Value::String(text)) => Some(text.clone()),
                        Some(_) => None,
                    },
                    _ => Some("standard".into()),
                };
            }
            Some("message") if as_str(message.get("role")) == Some("assistant") => {
                let empty = Map::new();
                let usage = object(message.get("usage")).unwrap_or(&empty);
                let cost = match usage.get("cost") {
                    Some(Value::Object(detail)) => detail.get("total"),
                    other => other,
                };
                // Branch copies retain entry IDs and timestamps.
                let key = vec![
                    K::s("pi"),
                    K::or(record.get("id"), K::s(&fallback)),
                    K::or(record.get("timestamp"), K::I(number as i64)),
                ];
                let raw_model = match message.get("model") {
                    None => Some("unknown".to_string()),
                    Some(Value::String(text)) => Some(text.clone()),
                    Some(_) => None,
                };
                let counts = token_counts(usage, "pi");
                scan.observe(
                    key.clone(),
                    raw_model.as_deref(),
                    counts,
                    Some(usage),
                    false,
                    dollars(cost),
                    ("pi".into(), session.clone()),
                    Some("standard".into()),
                    date.or_else(|| session_date.clone()),
                    effort.as_ref(),
                    None,
                );
                if let (Some(item), Some(Value::Object(detail))) = (scan.observations.get_mut(&key), usage.get("cost")) {
                    if item.tokens == counts && item.cost == dollars(cost) {
                        let parts: Vec<Option<Decimal>> =
                            ["input", "output", "cacheRead", "cacheWrite"].iter().map(|c| dollars(detail.get(*c))).collect();
                        if let (true, Some(total)) = (parts.iter().all(Option::is_some), dollars(cost)) {
                            let parts = [parts[0].unwrap(), parts[1].unwrap(), parts[2].unwrap(), parts[3].unwrap()];
                            if (parts.iter().copied().sum::<Decimal>() - total).abs() <= epsilon() {
                                item.recorded_token_cost = Some(parts);
                            }
                        }
                    }
                }
            }
            Some("assistant") => {
                let sid = claude_sid(record);
                let Some(usage) = object(message.get("usage")) else { continue };
                let id_fallback = K::or(record.get("uuid"), file_pos(&fallback, number));
                let key = vec![K::s("claude"), K::S(sid.clone()), K::or(message.get("id"), id_fallback)];
                let counts = token_counts(usage, "claude");
                let pending = pending_claude.entry(sid.clone()).or_default();
                match pending.get(&key) {
                    Some(prior) if sum(&counts) <= sum(prior) => {}
                    _ => {
                        pending.insert(key.clone(), counts);
                    }
                }
                let file = scan.file_id(&fallback);
                scan.locations.entry(key.clone()).or_default().push((file, number));
                if let Some(date) = &date {
                    pending_dates.insert(sid.clone(), date.clone());
                }
                let raw_model = match message.get("model") {
                    None => Some("unknown".to_string()),
                    Some(Value::String(text)) => Some(text.clone()),
                    Some(_) => None,
                };
                scan.observe(
                    key,
                    raw_model.as_deref(),
                    counts,
                    Some(usage),
                    false,
                    None,
                    ("claude".into(), sid),
                    Some("standard".into()),
                    date,
                    or(record.get("perTurnEffort"), record.get("effort")),
                    None,
                );
            }
            _ if kind == Some("cost-state")
                || (kind_missing && record.contains_key("totalCostUSD") && record.contains_key("sessionId")) =>
            {
                let sid = match record.get("sessionId") {
                    value if truthy(value) => py_str(value.unwrap()),
                    _ => fallback.clone(),
                };
                scan.touch(("claude".into(), sid.clone()), None, Some(folder), None, None);
                let mtime = *file_mtime.get_or_insert_with(|| mtime_ns(path));
                let snapshot_date = date
                    .or_else(|| pending_dates.get(&sid).cloned())
                    .or_else(|| usage_date(record.get("startTime"), zone));
                let before = pending_claude.get(&sid).map(|map| map.iter().map(|(k, v)| (k.clone(), *v)).collect()).unwrap_or_default();
                scan.snapshots.entry(sid).or_default().push(Snapshot {
                    usage: object(record.get("modelUsage")).cloned().unwrap_or_default(),
                    total: record.get("totalCostUSD").filter(|v| !v.is_null()).cloned(),
                    unknown_cost: truthy(record.get("hasUnknownModelCost")),
                    file: fallback.clone(),
                    record: number,
                    mtime_ns: mtime,
                    date: snapshot_date,
                    before,
                });
            }
            Some("token_usage_record") if object(payload.get("usage")).is_some() => {
                scan.detailed_codex.insert(session.clone());
                let key = vec![K::s("codex"), K::S(session.clone()), K::or(payload.get("response_id"), file_pos(&fallback, number))];
                let raw_model = match or(payload.get("model"), None) {
                    None => model.clone(),
                    Some(Value::String(text)) => Some(text.clone()),
                    Some(_) => None,
                };
                let usage = object(payload.get("usage")).unwrap();
                scan.observe(
                    key,
                    raw_model.as_deref(),
                    token_counts(usage, "codex"),
                    Some(usage),
                    false,
                    None,
                    ("codex".into(), session.clone()),
                    service.clone(),
                    date.or_else(|| session_date.clone()),
                    effort.as_ref(),
                    None,
                );
            }
            Some("event_msg") if payload_type == Some("token_count") => {
                let rows = limit_rows(payload.get("rate_limits"), utc_stamp(record.get("timestamp")), "log", Some(folder));
                scan.limit_samples.extend(rows);
                let Some(info) = object(payload.get("info")) else { continue };
                let Some(total_usage) = object(info.get("total_token_usage")) else { continue };
                let total = token_counts(total_usage, "codex");
                let delta: Tokens = std::array::from_fn(|i| (total[i] - previous_total[i]).max(0));
                previous_total = total;
                if delta.iter().any(|&v| v != 0) {
                    let key = vec![K::s("codex-fallback"), K::S(session.clone()), K::T(total.iter().map(|&v| K::I(v)).collect())];
                    scan.observe(
                        key,
                        model.as_deref(),
                        delta,
                        None,
                        false,
                        None,
                        ("codex".into(), session.clone()),
                        service.clone(),
                        date.or_else(|| session_date.clone()),
                        effort.as_ref(),
                        None,
                    );
                }
            }
            _ => {}
        }
    }
    scan.files_scanned += 1;
}

type Selected = BTreeMap<String, Snapshot>;
type Affected = HashMap<String, BTreeSet<String>>;

fn issue(kind: &str) -> Map<String, Value> {
    let mut map = Map::new();
    map.insert("type".into(), kind.into());
    map
}

fn reconcile_claude(scan: &mut Scan) -> (Selected, Vec<Value>, Affected) {
    let mut audits = Vec::new();
    let mut affected = Affected::new();
    let mut selected = Selected::new();
    // Claude message keys by session, in observation order.
    let mut by_session: HashMap<String, Vec<Key>> = HashMap::new();
    for key in scan.observations.keys() {
        if key[0] == K::s("claude") {
            if let K::S(sid) = &key[1] {
                by_session.entry(sid.clone()).or_default().push(key.clone());
            }
        }
    }
    let snapshots = std::mem::take(&mut scan.snapshots);
    for (sid, candidates) in &snapshots {
        let mut issues: Vec<Value> = Vec::new();
        let mut latest: IndexMap<String, &Snapshot> = IndexMap::new();
        for candidate in candidates {
            if let Some(previous) = latest.get(&candidate.file) {
                if !snapshot_dominates(candidate, previous) {
                    let mut item = issue("snapshot_regression");
                    item.insert("file".into(), candidate.file.clone().into());
                    item.insert("record".into(), candidate.record.into());
                    issues.push(item.into());
                }
            }
            // A later record replaces the earlier cumulative total, even if lower.
            latest.insert(candidate.file.clone(), candidate);
        }
        let choices: Vec<&Snapshot> = latest.values().copied().collect();
        let mut cost_conflict = false;
        for (index, left) in choices.iter().enumerate() {
            for right in &choices[index + 1..] {
                let (left_values, right_values) = (snapshot_values(&left.usage), snapshot_values(&right.usage));
                let left_tokens: BTreeMap<&String, Tokens> = left_values.iter().map(|(m, r)| (m, r.tokens)).collect();
                let right_tokens: BTreeMap<&String, Tokens> = right_values.iter().map(|(m, r)| (m, r.tokens)).collect();
                if left_tokens == right_tokens
                    && left_values.iter().any(|(model, row)| (row.cost - right_values[model].cost).abs() > epsilon())
                {
                    cost_conflict = true;
                    let mut files = [left.file.clone(), right.file.clone()];
                    files.sort();
                    let mut item = issue("snapshot_cost_conflict");
                    item.insert("files".into(), json!(files));
                    issues.push(item.into());
                }
            }
        }
        let dominant: Vec<&Snapshot> =
            choices.iter().copied().filter(|c| choices.iter().all(|o| snapshot_dominates(c, o))).collect();
        if dominant.is_empty() {
            let mut files: Vec<&String> = latest.keys().collect();
            files.sort();
            let mut item = issue("conflicting_snapshots");
            item.insert("files".into(), json!(files));
            issues.push(item.into());
        }
        let pool = if cost_conflict || dominant.is_empty() { &choices } else { &dominant };
        let mut chosen = pool[0];
        for candidate in &pool[1..] {
            if (candidate.mtime_ns, &candidate.file) > (chosen.mtime_ns, &chosen.file) {
                chosen = candidate;
            }
        }
        selected.insert(sid.clone(), chosen.clone());
        let values = snapshot_values(&chosen.usage);
        let model_sum: Decimal = values.values().map(|row| row.cost).sum();
        let total = dollars(chosen.total.as_ref());
        if chosen.total.is_some() && total.is_none() {
            issues.push(issue("invalid_session_cost").into());
        }
        for (name, usage) in &chosen.usage {
            let Some(usage) = usage.as_object() else {
                let mut item = issue("invalid_model_usage");
                item.insert("model".into(), name.clone().into());
                issues.push(item.into());
                continue;
            };
            if dollars(usage.get("costUSD")).is_none() && (usage.contains_key("costUSD") || total.is_some()) {
                let mut item = issue("missing_or_invalid_model_cost");
                item.insert("model".into(), name.clone().into());
                issues.push(item.into());
            }
            for field in ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"] {
                if usage.contains_key(field) && count(usage.get(field)).is_none() {
                    let mut item = issue("invalid_token_count");
                    item.insert("model".into(), name.clone().into());
                    item.insert("field".into(), field.into());
                    issues.push(item.into());
                }
            }
        }
        if let Some(total) = total {
            if (total - model_sum).abs() > epsilon() {
                let mut item = issue("cost_total_mismatch");
                item.insert("reported_cost_usd".into(), float(total));
                item.insert("model_cost_usd".into(), float(model_sum));
                item.insert("difference_usd".into(), float(total - model_sum));
                issues.push(item.into());
            }
        }
        if chosen.unknown_cost {
            issues.push(issue("unknown_model_cost").into());
        }
        let mut snapshot_tokens: BTreeMap<String, Tokens> = BTreeMap::new();
        for (model, row) in &values {
            add(snapshot_tokens.entry(coverage_model(model)).or_insert([0; 4]), &row.tokens);
        }
        let mut observed_tokens: BTreeMap<String, Tokens> = BTreeMap::new();
        let mut tails = Vec::new();
        let mut excluded = 0usize;
        let mut session_models: BTreeSet<String> = values.keys().cloned().collect();
        let chosen_file = scan.files.iter().rposition(|f| *f == chosen.file);
        for key in by_session.get(sid).map(Vec::as_slice).unwrap_or(&[]) {
            let item = &scan.observations[key];
            session_models.insert(item.model.clone());
            let before = chosen.before.get(key);
            let same_file: Option<usize> = scan.locations.get(key).and_then(|positions| {
                positions.iter().filter(|(file, _)| Some(*file as usize) == chosen_file || scan.files[*file as usize] == chosen.file).map(|(_, n)| *n).min()
            });
            let after = same_file.is_some_and(|first| first > chosen.record);
            if let Some(before) = before {
                if *before != item.tokens {
                    // A later fragment with the same message ID can change usage.
                    let mut entry = issue("message_changed_after_snapshot");
                    entry.insert("message_id".into(), key[2].py_str().into());
                    issues.push(entry.into());
                }
            }
            if before.is_none() && after {
                tails.push(key.clone());
                continue;
            }
            add(observed_tokens.entry(coverage_model(&item.model)).or_insert([0; 4]), &item.tokens);
            // Session snapshots can include other files and subagents. Never add
            // those messages to the cumulative total as separate estimates.
            scan.observations.get_mut(key).unwrap().removed = true;
            excluded += 1;
        }
        let mut comparisons = Map::new();
        let models: BTreeSet<&String> = snapshot_tokens.keys().chain(observed_tokens.keys()).collect();
        for model in models {
            let recorded = snapshot_tokens.get(model).copied().unwrap_or([0; 4]);
            let observed = observed_tokens.get(model).copied().unwrap_or([0; 4]);
            let delta: Tokens = std::array::from_fn(|i| recorded[i] - observed[i]);
            comparisons.insert(
                model.clone(),
                json!({"snapshot_tokens": tokens_json(&recorded, false), "observed_tokens": tokens_json(&observed, false),
                       "difference": tokens_json(&delta, false)}),
            );
            if delta.iter().any(|&v| v < 0) {
                let mut item = issue("token_coverage_mismatch");
                item.insert("model".into(), model.clone().into());
                item.insert("difference".into(), tokens_json(&delta, false));
                issues.push(item.into());
            }
        }
        if !issues.is_empty() {
            for key in &tails {
                scan.observations.get_mut(key).unwrap().blocked = true;
            }
            // Surface absent snapshot models without adding ambiguous tokens or costs.
            for model in session_models.iter().filter(|m| !values.contains_key(*m)) {
                scan.observations.insert(
                    vec![K::s("claude-unresolved"), K::s(sid), K::s(model)],
                    Obs {
                        model: model.clone(),
                        raw_model: model.clone(),
                        tokens: [0; 4],
                        cost: None,
                        session: ("claude".into(), sid.clone()),
                        date: None,
                        hour: None,
                        aggregate: false,
                        service: Some("standard".into()),
                        fast_speed: false,
                        cache_write_1h: 0,
                        stored_estimate: None,
                        hermes_estimate: None,
                        hermes_cost_source: Value::Null,
                        blocked: true,
                        recorded_token_cost: None,
                        inferred_token_cost: false,
                        removed: false,
                    },
                );
            }
            affected.insert(sid.clone(), session_models);
        }
        audits.push(json!({
            "session_id": sid, "status": if issues.is_empty() { "consistent" } else { "discrepancies" },
            "snapshot_file": chosen.file, "snapshot_record": chosen.record,
            "snapshots_seen": candidates.len(), "excluded_messages": excluded,
            "tail_messages": tails.len(), "models": comparisons, "issues": issues,
        }));
    }
    (selected, audits, affected)
}

/// Infer category costs only when prices reproduce the recorded total.
fn recorded_cost_split(item: &Obs, pricing: &Pricing, messages: Option<&[Obs]>) -> Option<[Decimal; 4]> {
    let total = item.cost?;
    if item.blocked {
        return None;
    }
    let single = [item.clone()];
    let mut candidates: &[Obs] = &single;
    if let Some(messages) = messages.filter(|m| !m.is_empty()) {
        let mut counts = [0i64; 4];
        for message in messages {
            add(&mut counts, &message.tokens);
        }
        if counts == item.tokens {
            candidates = messages;
        }
    }
    let mut costs = [Decimal::ZERO; 4];
    for candidate in candidates {
        let estimate = pricing.estimate(candidate)?;
        for (index, cost) in estimate.token_cost_usd.iter().enumerate() {
            costs[index] += redecimal(*cost);
        }
    }
    let difference = total - costs.iter().copied().sum::<Decimal>();
    if difference.abs() > epsilon() {
        return None;
    }
    // Correct only rounding noise; do not scale a mismatched price estimate.
    let mut largest = 0;
    for index in 1..4 {
        if costs[index] > costs[largest] {
            largest = index;
        }
    }
    if costs[largest] + difference < Decimal::ZERO {
        return None;
    }
    costs[largest] += difference;
    Some(costs)
}

#[derive(Default)]
struct ModelRow {
    tokens: Tokens,
    cost: Decimal,
    estimated: Decimal,
    sessions: HashSet<Session>,
    missing: HashSet<Session>,
    unpriced: HashSet<Session>,
    rates: BTreeMap<String, Value>,
    verification: HashSet<Session>,
}

#[derive(Default)]
struct SessionRow {
    recorded: Decimal,
    estimated: Decimal,
    has_recorded_cost: bool,
    has_estimated_cost: bool,
    tokens: Tokens,
    models: BTreeSet<String>,
    dates: BTreeSet<String>,
    daily_spend: BTreeMap<String, (Decimal, Decimal)>,
    unpriced: i64,
    issues: i64,
}

#[derive(Default)]
struct Point {
    recorded: Decimal,
    estimated: Decimal,
    tokens: Tokens,
    sessions: BTreeSet<Session>,
    unpriced: i64,
    issues: i64,
    snapshots: i64,
    inferred: Option<Decimal>,
    /// recorded and estimated: input, output, cache_read, cache_write, unallocated.
    costs: [[Decimal; 5]; 2],
}

fn add_daily_spend(row: &mut SessionRow, date: Option<&String>, recorded: Option<Decimal>, estimated: Option<Decimal>) {
    if let Some(date) = date {
        if recorded.is_some() || estimated.is_some() {
            let day = row.daily_spend.entry(date.clone()).or_default();
            day.0 += recorded.unwrap_or_default();
            day.1 += estimated.unwrap_or_default();
        }
    }
}

fn python_json_key(value: &Value) -> String {
    // `json.dumps(value, sort_keys=True)`; only used as a sort key.
    fn write(value: &Value, out: &mut String) {
        match value {
            Value::Object(map) => {
                out.push('{');
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                for (index, key) in keys.into_iter().enumerate() {
                    if index > 0 {
                        out.push_str(", ");
                    }
                    out.push_str(&serde_json::to_string(key).unwrap_or_default());
                    out.push_str(": ");
                    write(&map[key], out);
                }
                out.push('}');
            }
            Value::Number(n) if n.is_f64() => out.push_str(&python_float(n.as_f64().unwrap_or(0.0))),
            other => out.push_str(&other.to_string()),
        }
    }
    let mut out = String::new();
    write(value, &mut out);
    out
}

#[allow(clippy::too_many_arguments)]
fn finish(
    scan: Scan,
    subscriptions: &IndexMap<String, Vec<Period>>,
    pricing: &Pricing,
    selected: Selected,
    audits: Vec<Value>,
    affected: Affected,
    limits: Vec<Map<String, Value>>,
    output: &Path,
) -> Result<Value, String> {
    let info = &scan.info;
    let host_of = |session: &Session| session_host(info, session);
    let mut models: BTreeMap<String, ModelRow> = BTreeMap::new();
    let mut timeline: HashMap<(Option<String>, String, String, String), Point> = HashMap::new();
    let mut session_rows: HashMap<Session, SessionRow> = HashMap::new();
    for item in scan.observations.values() {
        let row = models.entry(item.model.clone()).or_default();
        let is_claude = item.session.0 == "claude";
        if is_claude && affected.get(&item.session.1).is_some_and(|set| set.contains(&item.model)) {
            row.verification.insert(item.session.clone());
        }
        add(&mut row.tokens, &item.tokens);
        row.sessions.insert(item.session.clone());
        let mut estimate = None;
        let mut categories: Option<[f64; 4]> = None;
        if item.cost.is_none() {
            row.missing.insert(item.session.clone());
            let mut detail = None;
            if let Some(stored) = item.stored_estimate {
                estimate = Some(stored);
                detail = Some(json!({"model": item.raw_model, "match": "opencode", "source": "OpenCode", "rates": {}}));
            } else if let Some(hermes) = item.hermes_estimate {
                estimate = Some(hermes);
                detail = Some(json!({"model": item.raw_model, "match": "hermes", "source": item.hermes_cost_source, "rates": {}}));
            } else if !item.blocked {
                if let Some(result) = pricing.estimate(item) {
                    estimate = Some(result.amount);
                    categories = Some(result.token_cost_usd);
                    detail = Some(result.detail);
                }
            }
            match (estimate, detail) {
                (Some(amount), Some(detail)) => {
                    row.estimated += amount;
                    row.rates.insert(python_json_key(&detail), detail);
                }
                _ => {
                    row.unpriced.insert(item.session.clone());
                }
            }
        } else {
            row.cost += item.cost.unwrap();
        }
        let issue = is_claude && affected.contains_key(&item.session.1);
        let own = session_rows.entry(item.session.clone()).or_default();
        own.recorded += item.cost.unwrap_or_default();
        own.estimated += estimate.unwrap_or_default();
        add_daily_spend(own, item.date.as_ref(), item.cost, estimate);
        own.has_recorded_cost |= item.cost.is_some();
        own.has_estimated_cost |= estimate.is_some();
        own.models.insert(item.model.clone());
        own.unpriced += (item.cost.is_none() && estimate.is_none()) as i64;
        own.issues += issue as i64;
        if let Some(date) = &item.date {
            own.dates.insert(date.clone());
        }
        add(&mut own.tokens, &item.tokens);
        let group = (item.date.clone(), item.session.0.clone(), item.model.clone(), host_of(&item.session));
        let point = timeline.entry(group).or_default();
        let recorded_parts = item.recorded_token_cost;
        let estimated_parts = categories.map(|parts| parts.map(redecimal));
        for (kind, amount, parts) in [(0, item.cost, recorded_parts), (1, estimate, estimated_parts)] {
            let Some(amount) = amount else { continue };
            match parts {
                None => point.costs[kind][4] += amount,
                Some(parts) => {
                    for index in 0..4 {
                        point.costs[kind][index] += parts[index];
                    }
                    point.costs[kind][4] += amount - parts.iter().copied().sum::<Decimal>();
                }
            }
        }
        if item.inferred_token_cost {
            *point.inferred.get_or_insert(Decimal::ZERO) += item.cost.unwrap_or_default();
        }
        point.recorded += item.cost.unwrap_or_default();
        point.estimated += estimate.unwrap_or_default();
        point.sessions.insert(item.session.clone());
        point.unpriced += (item.cost.is_none() && estimate.is_none()) as i64;
        point.issues += issue as i64;
        point.snapshots += item.aggregate as i64;
        add(&mut point.tokens, &item.tokens);
    }
    let mut result = Map::new();
    let mut totals = [0i64; 4];
    for (model, row) in &models {
        add(&mut totals, &row.tokens);
        let blocked = !row.verification.is_empty();
        let unpriced = !row.unpriced.is_empty();
        let names: Vec<&String> = scan.aliases.get(model).map(|set| set.iter().collect()).unwrap_or_default();
        result.insert(
            model.clone(),
            json!({
                "names": names, "recorded_cost_usd": round12(row.cost),
                "cost_usd": if !row.missing.is_empty() || blocked { Value::Null } else { round12(row.cost).into() },
                "missing_cost_sessions": row.missing.len(),
                "estimated_cost_usd": if unpriced || blocked { Value::Null } else { round12(row.estimated).into() },
                "priced_estimate_usd": round12(row.estimated),
                "total_cost_usd": if unpriced || blocked { Value::Null } else { round12(row.cost + row.estimated).into() },
                "unpriced_sessions": row.unpriced.len(),
                "verification_issue_sessions": row.verification.len(),
                "pricing": row.rates.values().collect::<Vec<_>>(),
                "sessions": row.sessions.len(), "tokens": tokens_json(&row.tokens, true),
            }),
        );
    }
    let mut unallocated = Decimal::ZERO;
    let mut excess_allocated = Decimal::ZERO;
    for (sid, snapshot) in &selected {
        let Some(reported) = dollars(snapshot.total.as_ref()) else { continue };
        let assigned: Decimal = snapshot_values(&snapshot.usage).values().map(|row| row.cost).sum();
        let difference = reported - assigned;
        if difference > epsilon() {
            unallocated += difference;
        } else if difference < -epsilon() {
            excess_allocated -= difference;
        }
        if difference.abs() > epsilon() {
            let session = ("claude".to_string(), sid.clone());
            let group = (snapshot.date.clone(), "claude".to_string(), "[allocation adjustment]".to_string(), host_of(&session));
            let own = session_rows.entry(session).or_default();
            own.recorded += difference;
            add_daily_spend(own, snapshot.date.as_ref(), Some(difference), None);
            let point = timeline.entry(group).or_default();
            point.recorded += difference;
            point.costs[0][4] += difference;
            point.issues += 1;
        }
    }
    // Session totals take precedence over inconsistent model allocations.
    let recorded: Decimal = models.values().map(|row| row.cost).sum::<Decimal>() + unallocated - excess_allocated;
    let estimated: Decimal = models.values().map(|row| row.estimated).sum();
    let incomplete = !affected.is_empty() || models.values().any(|row| !row.unpriced.is_empty());
    let first_dates = &scan.first_dates;
    let subscriptions = resolve_subscriptions(subscriptions, first_dates)?;

    let mut points: Vec<_> = timeline.into_iter().collect();
    points.sort_by(|a, b| {
        let key = |e: &(Option<String>, String, String, String)| (e.0.clone().unwrap_or_default(), e.1.clone(), e.2.clone(), e.3.clone());
        key(&a.0).cmp(&key(&b.0))
    });
    let category_names = ["input", "output", "cache_read", "cache_write", "unallocated"];
    let timeline_json: Vec<Value> = points
        .iter()
        .map(|((date, harness, model, host), point)| {
            let mut costs = Map::new();
            for (kind_index, kind) in ["recorded", "estimated"].iter().enumerate() {
                let mut amounts = Map::new();
                for (index, name) in category_names.iter().enumerate() {
                    amounts.insert(name.to_string(), round12(point.costs[kind_index][index]).into());
                }
                costs.insert(kind.to_string(), Value::Object(amounts));
            }
            let mut ids: Vec<&String> = point.sessions.iter().map(|s| &s.1).collect();
            ids.sort();
            json!({
                "date": date, "harness": harness, "model": model, "host": host,
                "recorded_cost_usd": round12(point.recorded), "priced_estimate_usd": round12(point.estimated),
                "tokens": tokens_json(&point.tokens, true), "session_ids": ids,
                "unpriced_observations": point.unpriced, "verification_observations": point.issues,
                "snapshot_observations": point.snapshots,
                "inferred_token_cost_usd": round12(point.inferred.unwrap_or_default()),
                "token_cost_usd": costs,
            })
        })
        .collect();

    // Python sorts these groups by `str()` of each part; None sorts as "".
    let text = |value: &Option<String>| value.clone().unwrap_or_default();
    let mut thinking: HashMap<(Option<String>, String, String, String, String), i64> = HashMap::new();
    let mut hourly: HashMap<(String, u32, String, String, String), i64> = HashMap::new();
    let mut session_requests: HashMap<Session, i64> = HashMap::new();
    for request in scan.requests.values() {
        let host = host_of(&request.session);
        *thinking
            .entry((request.date.clone(), request.harness.clone(), request.model.clone(), request.level.clone(), host.clone()))
            .or_default() += 1;
        *session_requests.entry(request.session.clone()).or_default() += 1;
        if let (Some(date), Some(hour)) = (&request.date, request.hour) {
            *hourly.entry((date.clone(), hour, host, request.harness.clone(), request.model.clone())).or_default() += 1;
        }
    }
    let mut thinking: Vec<_> = thinking.into_iter().collect();
    thinking.sort_by_key(|((d, h, m, l, o), _)| (text(d), h.clone(), m.clone(), l.clone(), o.clone()));
    let thinking_points: Vec<Value> = thinking
        .into_iter()
        .map(|((date, harness, model, level, host), requests)| {
            json!({"date": date, "harness": harness, "model": model, "level": level, "host": host, "requests": requests})
        })
        .collect();
    let mut hourly: Vec<_> = hourly.into_iter().collect();
    hourly.sort_by_key(|((d, hour, o, h, m), _)| (d.clone(), hour.to_string(), o.clone(), h.clone(), m.clone()));
    let activity_points: Vec<Value> = hourly
        .into_iter()
        .map(|((date, hour, host, harness, model), requests)| {
            json!({"date": date, "hour": hour, "host": host, "harness": harness, "model": model, "requests": requests})
        })
        .collect();
    let mut tools: HashMap<(Option<String>, String, String, String, String), [i64; 3]> = HashMap::new();
    let mut session_tools: HashMap<Session, i64> = HashMap::new();
    for (key, call) in &scan.tool_calls {
        let host = call.session.as_ref().map(&host_of).unwrap_or_else(|| "unknown".into());
        let row = tools.entry((call.date.clone(), call.harness.clone(), call.model.clone(), call.tool.clone(), host)).or_default();
        match scan.tool_results.get(key).copied().unwrap_or("unknown") {
            "success" => row[0] += 1,
            "failure" => row[1] += 1,
            _ => row[2] += 1,
        }
        if let Some(owner) = &call.session {
            *session_tools.entry(owner.clone()).or_default() += 1;
        }
    }
    let mut tools: Vec<_> = tools.into_iter().collect();
    tools.sort_by_key(|((d, h, m, t, o), _)| (text(d), h.clone(), m.clone(), t.clone(), o.clone()));
    let tool_points: Vec<Value> = tools
        .into_iter()
        .map(|((date, harness, model, tool, host), counts)| {
            json!({"date": date, "harness": harness, "model": model, "tool": tool, "host": host,
                   "calls": counts.iter().sum::<i64>(), "success": counts[0], "failure": counts[1], "unknown": counts[2]})
        })
        .collect();
    let mut all_sessions: Vec<Session> = session_rows.keys().chain(session_tools.keys()).cloned().collect::<HashSet<_>>().into_iter().collect();
    all_sessions.sort();
    let empty_row = SessionRow::default();
    let empty_info = Info::default();
    let session_points: Vec<Value> = all_sessions
        .iter()
        .map(|session| {
            let info = info.get(session).unwrap_or(&empty_info);
            let row = session_rows.get(session).unwrap_or(&empty_row);
            let daily: Vec<Value> = row
                .daily_spend
                .iter()
                .map(|(date, (recorded, estimated))| {
                    json!({"date": date, "recorded_cost_usd": round12(*recorded), "priced_estimate_usd": round12(*estimated)})
                })
                .collect();
            json!({
                "id": session.1, "harness": session.0, "host": host_of(session),
                "sources": info.sources.iter().collect::<Vec<_>>(), "cwd": info.cwd, "branch": info.branch,
                "start": info.first.as_ref().map(iso_utc), "end": info.last.as_ref().map(iso_utc),
                "first_date": row.dates.iter().next(), "last_date": row.dates.iter().next_back(),
                "models": row.models.iter().collect::<Vec<_>>(),
                "recorded_cost_usd": round12(row.recorded), "priced_estimate_usd": round12(row.estimated),
                "daily_spend": daily,
                "has_recorded_cost": row.has_recorded_cost, "has_estimated_cost": row.has_estimated_cost,
                "tokens": tokens_json(&row.tokens, true),
                "requests": session_requests.get(session).copied().unwrap_or(0),
                "tool_calls": session_tools.get(session).copied().unwrap_or(0),
                "unpriced_observations": row.unpriced, "verification_observations": row.issues,
            })
        })
        .collect();
    let parse_errors: Map<String, Value> = scan
        .errors
        .iter()
        .map(|(path, count)| (relative(Path::new(path), output), Value::from(*count)))
        .collect();
    let status = if !affected.is_empty() {
        "discrepancies"
    } else if !audits.is_empty() {
        "consistent"
    } else {
        "not_applicable"
    };
    Ok(json!({
        "version": 5, "generated_at": crate::time::now_iso(), "timezone": scan.zone.name,
        "currency": "USD", "files_scanned": scan.files_scanned, "subscriptions": subscriptions,
        "recorded_cost_usd": round12(recorded),
        "unallocated_recorded_cost_usd": round12(unallocated),
        "excess_allocated_cost_usd": round12(excess_allocated),
        "estimated_cost_usd": if incomplete { Value::Null } else { round12(estimated).into() },
        "priced_estimate_usd": round12(estimated),
        "total_cost_usd": if incomplete || !scan.errors.is_empty() { Value::Null } else { round12(recorded + estimated).into() },
        "pricing": pricing.metadata, "tokens": tokens_json(&totals, true), "models": result,
        "timeline": timeline_json, "thinking_timeline": thinking_points,
        "tool_timeline": tool_points, "activity": activity_points, "sessions": session_points,
        "limits": limits,
        "verification": {"scope": "claude_cumulative_snapshots", "status": status,
                         "issue_sessions": affected.len(), "claude_sessions": audits},
        "parse_errors": parse_errors,
    }))
}

/// Fill inferred starts and reject overlapping periods.
pub fn resolve_subscriptions(subscriptions: &IndexMap<String, Vec<Period>>, first_dates: &HashMap<String, String>) -> Result<Value, String> {
    let mut result = Map::new();
    for (harness, periods) in subscriptions {
        let mut resolved = Vec::new();
        for period in periods {
            let inferred = period.start.is_none();
            let start = period.start.clone().or_else(|| first_dates.get(harness).cloned());
            let outside = matches!((&start, &period.end), (Some(start), Some(end)) if start > end);
            resolved.push((start, inferred, outside, period));
        }
        let mut active: Vec<&(Option<String>, bool, bool, &Period)> =
            resolved.iter().filter(|(start, _, outside, _)| start.is_some() && !outside).collect();
        active.sort_by(|a, b| a.0.cmp(&b.0));
        for pair in active.windows(2) {
            let (previous, current) = (pair[0], pair[1]);
            if previous.3.end.is_none() || current.0.as_ref() <= previous.3.end.as_ref() {
                return Err(format!("subscriptions.{harness}: periods overlap; set transition dates (end is inclusive)"));
            }
        }
        let rows: Vec<Value> = resolved
            .iter()
            .map(|(start, inferred, outside, period)| {
                json!({"start": start, "end": period.end, "payer": period.payer, "monthly_usd": period.monthly_usd,
                       "start_inferred": inferred, "outside_dataset": outside})
            })
            .collect();
        result.insert(harness.clone(), Value::Array(rows));
    }
    Ok(Value::Object(result))
}
