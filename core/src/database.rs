//! Write the dashboard database (`usage.db`) from a summary.

use std::path::Path;

use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection};
use serde_json::{Map, Value};

const SCHEMA: &str = include_str!("usage_schema.sql");
const SESSION_FIELDS: [&str; 17] = [
    "harness", "id", "host", "cwd", "branch", "start", "end", "first_date", "last_date",
    "recorded_cost_usd", "priced_estimate_usd", "requests", "tool_calls",
    "has_recorded_cost", "has_estimated_cost", "unpriced_observations", "verification_observations",
];
const TOKEN_FIELDS: [&str; 4] = ["input", "output", "cache_read", "cache_write"];
const TOKEN_COLUMNS: [&str; 4] = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"];
const USAGE_FIELDS: [&str; 10] = [
    "date", "harness", "model", "host", "recorded_cost_usd", "priced_estimate_usd",
    "unpriced_observations", "verification_observations", "snapshot_observations", "inferred_token_cost_usd",
];

fn sql(value: Option<&Value>) -> Sql {
    match value {
        None | Some(Value::Null) => Sql::Null,
        Some(Value::Bool(flag)) => Sql::Integer(*flag as i64),
        Some(Value::Number(n)) => match n.as_i64() {
            Some(int) => Sql::Integer(int),
            None => Sql::Real(n.as_f64().unwrap_or(0.0)),
        },
        Some(Value::String(text)) => Sql::Text(text.clone()),
        Some(other) => Sql::Text(other.to_string()),
    }
}

fn compact(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

fn insert<'a>(db: &Connection, table: &str, fields: &[&str], rows: impl IntoIterator<Item = Map<String, Value>>) -> rusqlite::Result<()> {
    let columns = fields.join(", ");
    let params = vec!["?"; fields.len()].join(", ");
    let mut statement = db.prepare_cached(&format!("INSERT INTO {table} ({columns}) VALUES ({params})"))?;
    for row in rows {
        statement.execute(params_from_iter(fields.iter().map(|field| sql(row.get(*field)))))?;
    }
    Ok(())
}

fn with_tokens(row: &Value) -> Map<String, Value> {
    let mut map = row.as_object().cloned().unwrap_or_default();
    for (field, column) in TOKEN_FIELDS.iter().zip(TOKEN_COLUMNS) {
        map.insert(column.into(), row["tokens"][field].clone());
    }
    map
}

fn object(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn insert_usage(db: &Connection, summary: &Value) -> rusqlite::Result<()> {
    let sessions = array(&summary["sessions"]);
    let fields: Vec<&str> = SESSION_FIELDS.iter().chain(TOKEN_COLUMNS.iter()).copied().collect();
    insert(db, "sessions", &fields, sessions.iter().map(with_tokens))?;
    for (table, field, values) in [("session_models", "model", "models"), ("session_sources", "source", "sources")] {
        insert(
            db,
            table,
            &["harness", "id", field],
            sessions.iter().flat_map(|row| {
                array(&row[values]).iter().map(move |value| {
                    object(vec![("harness", row["harness"].clone()), ("id", row["id"].clone()), (field, value.clone())])
                })
            }),
        )?;
    }
    insert(
        db,
        "session_daily_spend",
        &["harness", "id", "date", "recorded_cost_usd", "priced_estimate_usd"],
        sessions.iter().flat_map(|row| {
            array(&row["daily_spend"]).iter().map(move |day| {
                let mut map = day.as_object().cloned().unwrap_or_default();
                map.insert("harness".into(), row["harness"].clone());
                map.insert("id".into(), row["id"].clone());
                map
            })
        }),
    )?;
    let points = array(&summary["timeline"]);
    let fields: Vec<&str> = ["point_id"].iter().chain(USAGE_FIELDS.iter()).chain(TOKEN_COLUMNS.iter()).copied().collect();
    insert(
        db,
        "usage_daily",
        &fields,
        points.iter().enumerate().map(|(index, row)| {
            let mut map = with_tokens(row);
            map.insert("point_id".into(), (index + 1).into());
            map
        }),
    )?;
    insert(
        db,
        "usage_sessions",
        &["point_id", "session_id"],
        points.iter().enumerate().flat_map(|(index, row)| {
            array(&row["session_ids"]).iter().map(move |sid| object(vec![("point_id", (index + 1).into()), ("session_id", sid.clone())]))
        }),
    )?;
    insert(
        db,
        "usage_token_costs",
        &["point_id", "kind", "category", "usd"],
        points.iter().enumerate().flat_map(|(index, row)| {
            row["token_cost_usd"].as_object().into_iter().flatten().flat_map(move |(kind, amounts)| {
                amounts.as_object().into_iter().flatten().map(move |(category, usd)| {
                    object(vec![("point_id", (index + 1).into()), ("kind", kind.clone().into()), ("category", category.clone().into()), ("usd", usd.clone())])
                })
            })
        }),
    )?;
    let rows = |key: &str| array(&summary[key]).iter().filter_map(|row| row.as_object().cloned()).collect::<Vec<_>>();
    insert(db, "thinking_daily", &["date", "harness", "model", "host", "level", "requests"], rows("thinking_timeline"))?;
    insert(
        db,
        "tools_daily",
        &["date", "harness", "model", "host", "tool", "calls", "success", "failure", "unknown"],
        rows("tool_timeline"),
    )?;
    insert(db, "activity_hourly", &["date", "harness", "model", "host", "hour", "requests"], rows("activity"))?;
    insert(
        db,
        "cache_hourly",
        &["date", "hour", "host", "harness", "model", "input_tokens", "cache_read_tokens", "cache_write_tokens"],
        rows("cache_hourly"),
    )?;
    Ok(())
}

fn insert_metadata(db: &Connection, summary: &Value) -> rusqlite::Result<()> {
    let verification = &summary["verification"];
    let mut run = summary.as_object().cloned().unwrap_or_default();
    run.insert("id".into(), 1.into());
    run.insert("verification_status".into(), verification["status"].clone());
    run.insert("issue_sessions".into(), verification["issue_sessions"].clone());
    run.insert("pricing".into(), compact(&summary["pricing"]).into());
    insert(
        db,
        "summary_run",
        &["id", "version", "generated_at", "timezone", "files_scanned", "recorded_cost_usd", "priced_estimate_usd",
          "total_cost_usd", "verification_status", "issue_sessions", "pricing"],
        [run],
    )?;
    insert(
        db,
        "model_summary",
        &["model", "names", "unpriced_sessions", "verification_issue_sessions", "sessions"],
        summary["models"].as_object().into_iter().flatten().map(|(name, row)| {
            let mut map = row.as_object().cloned().unwrap_or_default();
            map.insert("model".into(), name.clone().into());
            map.insert("names".into(), compact(&row["names"]).into());
            map
        }),
    )?;
    insert(
        db,
        "parse_errors",
        &["file", "records"],
        summary["parse_errors"].as_object().into_iter().flatten().map(|(file, count)| object(vec![("file", file.clone().into()), ("records", count.clone())])),
    )?;
    insert(
        db,
        "snapshot_audits",
        &["session_id", "status", "snapshot_file", "issues"],
        array(&verification["claude_sessions"]).iter().map(|audit| {
            let mut map = audit.as_object().cloned().unwrap_or_default();
            map.insert("issues".into(), compact(&audit["issues"]).into());
            map
        }),
    )?;
    insert(
        db,
        "subscriptions",
        &["harness", "start", "end", "payer", "monthly_usd", "start_inferred", "outside_dataset"],
        summary["subscriptions"].as_object().into_iter().flatten().flat_map(|(harness, periods)| {
            array(periods).iter().map(move |row| {
                let mut map = row.as_object().cloned().unwrap_or_default();
                map.insert("harness".into(), harness.clone().into());
                map
            })
        }),
    )?;
    insert(
        db,
        "limit_samples",
        &["observed_at", "harness", "limit_id", "window_minutes", "used_percent", "resets_at"],
        array(&summary["limits"]).iter().map(|row| {
            let mut map = object(vec![("harness", "codex".into())]);
            map.extend(row.as_object().cloned().unwrap_or_default());
            map
        }),
    )?;
    Ok(())
}

fn insert_benchmarks(db: &Connection, data: &Value) -> rusqlite::Result<()> {
    let mut run = data.as_object().cloned().unwrap_or_default();
    run.insert("id".into(), 1.into());
    run.insert("warnings".into(), compact(&data["warnings"]).into());
    insert(db, "benchmark_run", &["id", "source", "status", "fetched_at", "intelligence_index_version", "warnings"], [run])?;
    let rows = |key: &str| array(&data[key]).iter().filter_map(|row| row.as_object().cloned()).collect::<Vec<_>>();
    insert(db, "benchmark_indices", &["id", "label"], rows("indices"))?;
    insert(
        db,
        "benchmark_models",
        &["id", "name", "family", "family_name", "creator", "effort", "release_date", "cost_per_task"],
        rows("models"),
    )?;
    insert(
        db,
        "benchmark_scores",
        &["model_id", "index_id", "score"],
        array(&data["models"]).iter().flat_map(|row| {
            row["scores"].as_object().into_iter().flatten().map(move |(key, score)| {
                object(vec![("model_id", row["id"].clone()), ("index_id", key.clone().into()), ("score", score.clone())])
            })
        }),
    )?;
    insert(
        db,
        "benchmark_matches",
        &["model", "family"],
        data["matches"].as_object().into_iter().flatten().map(|(model, family)| object(vec![("model", model.clone().into()), ("family", family.clone())])),
    )?;
    Ok(())
}

/// Write a new database beside `path`, then rename it over `path`.
pub fn write_usage_database(path: &Path, summary: &Value) -> Result<(), String> {
    let parent = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = crate::fsutil::temporary_path(path);
    let result = (|| -> rusqlite::Result<()> {
        let mut db = Connection::open(&temporary)?;
        db.execute_batch("PRAGMA foreign_keys = ON")?;
        db.execute_batch(SCHEMA)?;
        let transaction = db.transaction()?;
        insert_usage(&transaction, summary)?;
        insert_metadata(&transaction, summary)?;
        if let Some(benchmarks) = summary.get("benchmarks") {
            insert_benchmarks(&transaction, benchmarks)?;
        }
        transaction.commit()?;
        db.close().map_err(|(_, error)| error)
    })();
    let result = result
        .map_err(|error| format!("could not write {}: {error}", path.display()))
        .and_then(|()| std::fs::rename(&temporary, path).map_err(|error| error.to_string()));
    let _ = std::fs::remove_file(&temporary);
    result
}
