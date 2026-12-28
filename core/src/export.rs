//! Export usage from Hermes and OpenCode SQLite databases.
//!
//! Local databases use the Rust exporters below. Remote hosts run the
//! original Python scripts over SSH, so a remote host needs only Python 3.
//! Both read one consistent transaction and export usage only: no prompts,
//! tool arguments, tool output, or credentials.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Map, Value};

use crate::py::{or, truthy};

pub const HERMES_SCRIPT: &str = include_str!("export/hermes_export.py");
pub const OPENCODE_SCRIPT: &str = include_str!("export/opencode_export.py");

pub fn script(format: &str) -> &'static str {
    if format == "hermes" {
        HERMES_SCRIPT
    } else {
        OPENCODE_SCRIPT
    }
}

fn open(path: &Path) -> rusqlite::Result<Connection> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI)?;
    connection.busy_timeout(std::time::Duration::from_secs(15))?;
    // One read transaction gives a consistent view, including committed WAL data.
    connection.execute_batch("BEGIN")?;
    Ok(connection)
}

fn json_of(value: ValueRef) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => n.into(),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
        ValueRef::Blob(_) => Value::Null,
    }
}

fn tables(connection: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut statement = connection.prepare("SELECT name FROM sqlite_master WHERE type='table'")?;
    let names = statement.query_map([], |row| row.get::<_, String>(0))?.collect();
    names
}

fn columns(connection: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = statement.query_map([], |row| row.get::<_, String>(1))?.collect();
    names
}

fn rows(connection: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> rusqlite::Result<Vec<Map<String, Value>>> {
    let mut statement = connection.prepare(sql)?;
    let names: Vec<String> = statement.column_names().iter().map(|s| s.to_string()).collect();
    let result = statement
        .query_map(params, |row| {
            let mut map = Map::new();
            for (index, name) in names.iter().enumerate() {
                map.insert(name.clone(), json_of(row.get_ref(index)?));
            }
            Ok(map)
        })?
        .collect();
    result
}

fn times_1000(value: &Value) -> Value {
    match value {
        Value::Number(n) if n.is_i64() => json!(n.as_i64().unwrap().saturating_mul(1000)),
        Value::Number(n) => json!(n.as_f64().unwrap_or(0.0) * 1000.0),
        other => other.clone(),
    }
}

pub fn hermes(path: &Path) -> Result<Vec<Value>, String> {
    let run = || -> rusqlite::Result<Vec<Value>> {
        let connection = open(path)?;
        let tables = tables(&connection)?;
        let fields = [
            "model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
            "estimated_cost_usd", "actual_cost_usd", "cost_status", "cost_source",
        ];
        let sessions = rows(&connection, "SELECT id, started_at FROM sessions", &[])?;
        let usage_columns = if tables.iter().any(|t| t == "session_model_usage") { Some(columns(&connection, "session_model_usage")?) } else { None };
        let session_columns = columns(&connection, "sessions")?;
        let mut records = Vec::new();
        for session in sessions {
            let id = session["id"].clone();
            let id_param = rusqlite::types::Value::from(match &id {
                Value::Number(n) => n.to_string(),
                Value::String(s) => s.clone(),
                other => other.to_string(),
            });
            let mut found = Vec::new();
            if let Some(available) = &usage_columns {
                let wanted = fields.iter().chain(["billing_provider", "billing_base_url", "billing_mode", "task", "last_seen"].iter());
                let selected: Vec<&str> = wanted.copied().filter(|f| available.iter().any(|a| a == f)).collect();
                if !selected.is_empty() {
                    let sql = format!("SELECT {} FROM session_model_usage WHERE session_id=?", selected.join(", "));
                    found = rows(&connection, &sql, &[&id_param])?;
                }
            }
            if found.is_empty() {
                let selected: Vec<&str> = fields.iter().copied().filter(|f| session_columns.iter().any(|a| a == f)).collect();
                if !selected.is_empty() {
                    let sql = format!("SELECT {} FROM sessions WHERE id=?", selected.join(", "));
                    found = rows(&connection, &sql, &[&id_param])?.into_iter().take(1).collect();
                }
            }
            for mut row in found {
                let last_seen = row.shift_remove("last_seen");
                let stamp = if truthy(last_seen.as_ref()) { last_seen.unwrap() } else { session["started_at"].clone() };
                let mut record = Map::new();
                record.insert("type".into(), "hermes-usage".into());
                record.insert("session_id".into(), id.clone());
                record.insert("timestamp".into(), times_1000(&stamp));
                record.extend(row);
                records.push(Value::Object(record));
            }
        }
        Ok(records)
    };
    run().map_err(|error| error.to_string())
}

fn token_count(data: &Value, key: &str) -> i64 {
    data.get(key).and_then(Value::as_i64).filter(|v| *v > 0).unwrap_or(0)
}

static RELEASE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d+)\.(\d+)\.(\d+)").unwrap());

#[allow(clippy::too_many_arguments)]
fn usage_record(session: &Value, message: &Value, step: i64, timestamp: &Value, model: &Value, effort: &Value, data: &Value, version: &Value) -> Option<Value> {
    let empty = json!({});
    let tokens = or(data.get("tokens"), None).unwrap_or(&empty);
    let cache = or(tokens.get("cache"), None).unwrap_or(&empty);
    let mut usage = [token_count(tokens, "input"), token_count(tokens, "output"), token_count(cache, "read"), token_count(cache, "write")];
    let reasoning = token_count(tokens, "reasoning");
    // Before 1.3.16, OpenCode passed through the provider's output count.
    let release = version.as_str().and_then(|v| RELEASE.captures(v));
    let mut separate = match release {
        None => true,
        Some(c) => {
            let parts: Vec<u64> = (1..=3).map(|i| c[i].parse().unwrap_or(u64::MAX)).collect();
            (parts[0], parts[1], parts[2]) >= (1, 3, 16)
        }
    };
    let total = token_count(tokens, "total");
    let subtotal: i64 = usage.iter().sum();
    if reasoning != 0 && (total == subtotal || total == subtotal + reasoning) {
        separate = total == subtotal + reasoning;
    }
    if separate {
        usage[1] += reasoning;
    }
    let cost = data.get("cost").cloned().unwrap_or(Value::Null);
    if usage.iter().all(|v| *v == 0) && !truthy(Some(&cost)) {
        return None;
    }
    Some(json!({
        "type": "opencode-usage", "session_id": session, "message_id": message, "step": step,
        "timestamp": timestamp, "model": model, "effort": effort,
        "usage": {"input": usage[0], "output": usage[1], "cache_read": usage[2], "cache_write": usage[3]},
        "estimated_cost_usd": cost,
    }))
}

fn tool_record(session: &Value, message: &Value, call: Value, timestamp: &Value, model: &Value, name: Value, state: &Value) -> Value {
    json!({
        "type": "opencode-tool", "session_id": session, "message_id": message, "call_id": call,
        "timestamp": timestamp, "model": model, "tool": name, "status": state.get("status").cloned().unwrap_or(Value::Null),
    })
}

/// The working folder of each session. Titles and content stay on the source.
fn session_rows(connection: &Connection, table: &str) -> rusqlite::Result<Vec<Value>> {
    let names = columns(connection, table)?;
    if !(names.iter().any(|n| n == "id") && names.iter().any(|n| n == "directory")) {
        return Ok(Vec::new());
    }
    Ok(rows(connection, &format!("SELECT id, directory FROM {table}"), &[])?
        .into_iter()
        .filter(|row| row["directory"].as_str().is_some_and(|d| !d.is_empty()))
        .map(|row| json!({"type": "opencode-session", "session_id": row["id"], "directory": row["directory"]}))
        .collect())
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn parse(text: &Value) -> Value {
    text.as_str().and_then(|t| serde_json::from_str(t).ok()).unwrap_or(Value::Null)
}

pub fn opencode(path: &Path) -> Result<Vec<Value>, String> {
    let run = || -> Result<Vec<Value>, String> {
        let connection = open(path).map_err(|e| e.to_string())?;
        let tables = tables(&connection).map_err(|e| e.to_string())?;
        let has = |name: &str| tables.iter().any(|t| t == name);
        let legacy = has("session") && has("message") && has("part");
        let current = has("session_v2") && has("session_message");
        if !(legacy || current) {
            return Err("unrecognized OpenCode database schema".into());
        }
        let mut records = Vec::new();
        let empty = json!({});
        if legacy {
            records.extend(session_rows(&connection, "session").map_err(|e| e.to_string())?);
            let messages = rows(
                &connection,
                "SELECT m.session_id, m.id, m.time_created, s.version, m.data
                 FROM message m JOIN session s ON s.id = m.session_id
                 WHERE json_extract(m.data, '$.role') = 'assistant'",
                &[],
            )
            .map_err(|e| e.to_string())?;
            for row in messages {
                let (sid, mid, created, version) = (&row["session_id"], &row["id"], &row["time_created"], &row["version"]);
                let message = parse(&row["data"]);
                let completed = get(or(message.get("time"), None).unwrap_or(&empty), "completed");
                let timestamp = if truthy(Some(completed)) { completed.clone() } else { created.clone() };
                let model = get(&message, "modelID");
                let effort = get(&message, "variant");
                let mut steps: Vec<(Value, Value)> = Vec::new();
                let mid_param = rusqlite::types::Value::from(mid.as_str().unwrap_or("").to_string());
                let parts = rows(
                    &connection,
                    "SELECT id, time_created, data FROM part WHERE message_id = ?
                     AND json_extract(data, '$.type') IN ('step-finish', 'tool') ORDER BY id",
                    &[&mid_param],
                )
                .map_err(|e| e.to_string())?;
                for part_row in parts {
                    let part = parse(&part_row["data"]);
                    let added = &part_row["time_created"];
                    // Migration can set the row time long after the request.
                    let within = match (created.as_f64(), added.as_f64(), timestamp.as_f64()) {
                        (Some(c), Some(a), Some(t)) => c <= a && a <= t,
                        _ => false,
                    };
                    let when = if within { added.clone() } else { timestamp.clone() };
                    if part.get("type").and_then(Value::as_str) == Some("step-finish") {
                        steps.push((when, part));
                    } else {
                        let state = or(part.get("state"), None).cloned().unwrap_or(json!({}));
                        let start = get(or(state.get("time"), None).unwrap_or(&empty), "start");
                        let start = if truthy(Some(start)) { start.clone() } else { when };
                        let call = or(part.get("callID"), None).cloned().unwrap_or_else(|| part_row["id"].clone());
                        records.push(tool_record(sid, mid, call, &start, model, get(&part, "tool").clone(), &state));
                    }
                }
                if steps.is_empty() {
                    steps.push((timestamp.clone(), message.clone()));
                }
                for (step, (when, usage)) in steps.iter().enumerate() {
                    if let Some(record) = usage_record(sid, mid, step as i64, when, model, effort, usage, version) {
                        records.push(record);
                    }
                }
            }
        }
        if current {
            records.extend(session_rows(&connection, "session_v2").map_err(|e| e.to_string())?);
            // The v2 migration preserves v1 message IDs. The v1 parts retain per-step usage.
            let unmigrated = if legacy { "AND NOT EXISTS (SELECT 1 FROM message v1 WHERE v1.id = m.id)" } else { "" };
            let messages = rows(
                &connection,
                &format!(
                    "SELECT m.session_id, m.id, m.time_created, s.version, m.data
                     FROM session_message m JOIN session_v2 s ON s.id = m.session_id
                     WHERE m.type = 'assistant' {unmigrated}"
                ),
                &[],
            )
            .map_err(|e| e.to_string())?;
            for row in messages {
                let (sid, mid, created, version) = (&row["session_id"], &row["id"], &row["time_created"], &row["version"]);
                let message = parse(&row["data"]);
                let completed = get(or(message.get("time"), None).unwrap_or(&empty), "completed");
                let timestamp = if truthy(Some(completed)) { completed.clone() } else { created.clone() };
                let model = or(message.get("model"), None).cloned().unwrap_or(json!({}));
                let model_id = get(&model, "id");
                if let Some(record) = usage_record(sid, mid, 0, &timestamp, model_id, get(&model, "variant"), &message, version) {
                    records.push(record);
                }
                if let Some(Value::Array(content)) = or(message.get("content"), None) {
                    for (index, part) in content.iter().enumerate() {
                        if part.get("type").and_then(Value::as_str) == Some("tool") {
                            let call = or(part.get("id"), None).cloned().unwrap_or_else(|| format!("inline-{index}").into());
                            let state = or(part.get("state"), None).cloned().unwrap_or(json!({}));
                            records.push(tool_record(sid, mid, call, created, model_id, get(part, "name").clone(), &state));
                        }
                    }
                }
                if has("session_part") {
                    let mid_param = rusqlite::types::Value::from(mid.as_str().unwrap_or("").to_string());
                    let parts = rows(
                        &connection,
                        "SELECT ordinal, time_created, data FROM session_part WHERE message_id = ? AND type = 'tool'",
                        &[&mid_param],
                    )
                    .map_err(|e| e.to_string())?;
                    for part_row in parts {
                        let part = parse(&part_row["data"]);
                        let call = or(part.get("id"), None)
                            .cloned()
                            .unwrap_or_else(|| format!("part-{}", crate::py::py_str(&part_row["ordinal"])).into());
                        let state = or(part.get("state"), None).cloned().unwrap_or(json!({}));
                        records.push(tool_record(sid, mid, call, &part_row["time_created"], model_id, get(&part, "name").clone(), &state));
                    }
                }
            }
        }
        Ok(records)
    };
    run()
}

pub fn local(format: &str, path: &Path) -> Result<Vec<Value>, String> {
    match format {
        "hermes" => hermes(path),
        _ => opencode(path),
    }
}
