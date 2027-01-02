use std::fs;

use serde_json::json;
use tokpull_core::config::PricingOverrides;
use tokpull_core::pricing::{price_table, Pricing};
use tokpull_core::summary::{build_summary, host_name, SummaryInput};
use tokpull_core::time::DisplayZone;

fn jsonl(records: &[serde_json::Value]) -> String {
    records.iter().map(|r| r.to_string()).collect::<Vec<_>>().join("\n") + "\n"
}

#[test]
fn parses_antigravity_transcripts_and_skips_copies() {
    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("local-antigravity/11111111-2222-3333-4444-555555555555/.system_generated/logs");
    let chunks = logs.join("chunks/transcript_full");
    fs::create_dir_all(&chunks).unwrap();

    let records = [
        json!({"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE",
               "created_at": "2026-12-31T19:00:00Z", "content": "hi"}),
        json!({"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE",
               "created_at": "2026-12-31T19:00:05Z", "model": "gemini-helium-high",
               "input_tokens": 100, "cache_read_tokens": 40, "output_tokens": 10, "response_id": "r1",
               "tool_calls": [
                   {"name": "read_file", "args": {"Path": "a.rs"}},
                   {"name": "run_command", "args": {"CommandLine": "cargo test"}},
                   {"name": "run_command", "args": {"CommandLine": "false"}}
               ]}),
        json!({"step_index": 2, "source": "MODEL", "type": "GENERIC", "status": "DONE",
               "created_at": "2026-12-31T19:00:06Z", "content": "ok"}),
        json!({"step_index": 3, "source": "MODEL", "type": "GENERIC", "status": "DONE",
               "created_at": "2026-12-31T19:00:07Z", "exit_code": 0, "content": "pass"}),
        json!({"step_index": 4, "source": "MODEL", "type": "GENERIC", "status": "DONE",
               "created_at": "2026-12-31T19:00:08Z", "exit_code": 1, "content": "fail"}),
        json!({"step_index": 5, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE",
               "created_at": "2026-12-31T19:00:10Z",
               "input_tokens": 50, "cache_read_tokens": 150, "output_tokens": 20}),
    ];
    let text = jsonl(&records);
    fs::write(logs.join("transcript_full.jsonl"), &text).unwrap();
    // Sibling truncated transcript and chunk files must not be double-counted.
    fs::write(logs.join("transcript.jsonl"), &text).unwrap();
    fs::write(chunks.join("00000000.jsonl"), &text).unwrap();

    let table = price_table(&json!({
        "gemini/gemini-helium": {
            "input_cost_per_token": 1.5e-6,
            "output_cost_per_token": 7.5e-6,
            "cache_read_input_token_cost": 7.5e-8
        }
    }))
    .unwrap();
    let pricing = Pricing::new(table, PricingOverrides::default(), json!({}));

    let summary = build_summary(SummaryInput {
        output: dir.path(),
        pricing: &pricing,
        subscriptions: &Default::default(),
        zone: &DisplayZone::named("UTC").unwrap(),
    })
    .unwrap();

    assert_eq!(host_name("local-antigravity"), "local");
    assert_eq!(summary["files_scanned"], 1);
    assert_eq!(summary["tokens"]["input"], 150);
    assert_eq!(summary["tokens"]["output"], 30);
    assert_eq!(summary["tokens"]["cache_read"], 190);
    assert_eq!(summary["tokens"]["cache_write"], 0);

    // 100 * 1.5e-6 + 10 * 7.5e-6 + 40 * 7.5e-8 = 0.000228
    assert!((summary["priced_estimate_usd"].as_f64().unwrap() - 0.000228).abs() < 1e-12);

    let sessions = summary["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["harness"], "antigravity");
    assert_eq!(sessions[0]["id"], "11111111-2222-3333-4444-555555555555");
    assert_eq!(sessions[0]["host"], "local");
    assert_eq!(sessions[0]["requests"], 2);
    assert_eq!(sessions[0]["tool_calls"], 3);
    assert_eq!(sessions[0]["start"], "2026-12-31T19:00:00+00:00");
    assert_eq!(sessions[0]["end"], "2026-12-31T19:00:10+00:00");
    assert_eq!(sessions[0]["models"], json!(["gemini-helium", "unknown"]));

    let thinking = summary["thinking_timeline"].as_array().unwrap();
    assert!(thinking.iter().any(|row| row["model"] == "gemini-helium" && row["level"] == "high" && row["requests"] == 1));

    let tools = summary["tool_timeline"].as_array().unwrap();
    let read = tools.iter().find(|t| t["tool"] == "read_file").unwrap();
    assert_eq!(read["model"], "gemini-helium");
    assert_eq!(read["calls"], 1);
    assert_eq!(read["success"], 1);
    let run = tools.iter().find(|t| t["tool"] == "run_command").unwrap();
    assert_eq!(run["calls"], 2);
    assert_eq!(run["success"], 1);
    assert_eq!(run["failure"], 1);
}

#[test]
fn splits_antigravity_effort_suffixes_and_prices_gemini_models() {
    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("local-antigravity/22222222-2222-3333-4444-555555555555/.system_generated/logs");
    fs::create_dir_all(&logs).unwrap();

    let records = [
        json!({"step_index": 0, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE",
               "created_at": "2026-12-31T19:00:01Z", "model": "gemini-4-neon-xhigh",
               "input_tokens": 1000, "cache_read_tokens": 0, "output_tokens": 100, "response_id": "r1"}),
        json!({"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE",
               "created_at": "2026-12-31T19:00:02Z", "model": "gemini-4-hydrogen-medium",
               "input_tokens": 1000, "cache_read_tokens": 0, "output_tokens": 100, "response_id": "r2"}),
    ];
    fs::write(logs.join("transcript_full.jsonl"), jsonl(&records)).unwrap();

    let table = price_table(&json!({
        "gemini/gemini-4-neon": { "input_cost_per_token": 3e-6, "output_cost_per_token": 1.5e-5 },
        "gemini/gemini-4-hydrogen": { "input_cost_per_token": 1.5e-6, "output_cost_per_token": 7.5e-6 }
    }))
    .unwrap();
    let pricing = Pricing::new(table, PricingOverrides::default(), json!({}));

    let summary = build_summary(SummaryInput {
        output: dir.path(),
        pricing: &pricing,
        subscriptions: &Default::default(),
        zone: &DisplayZone::named("UTC").unwrap(),
    })
    .unwrap();

    // neon: 0.003 + 0.0015 = 0.0045; hydrogen: 0.0015 + 0.00075 = 0.00225; total = 0.00675
    assert!((summary["priced_estimate_usd"].as_f64().unwrap() - 0.00675).abs() < 1e-12);
    let thinking = summary["thinking_timeline"].as_array().unwrap();
    assert!(thinking.iter().any(|row| row["model"] == "gemini-4-neon" && row["level"] == "xhigh"));
    assert!(thinking.iter().any(|row| row["model"] == "gemini-4-hydrogen" && row["level"] == "medium"));
}

#[test]
fn parses_orca_nested_antigravity_sessions_under_same_host() {
    let dir = tempfile::tempdir().unwrap();
    let logs = dir
        .path()
        .join("local-antigravity/orca/9ab37de399ffe86518a2096855b5ce59/brain/33333333-4444-5555-6666-777777777777/.system_generated/logs");
    fs::create_dir_all(&logs).unwrap();

    let records = [
        json!({"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE",
               "created_at": "2027-01-02T07:00:00Z", "content": "hi"}),
        json!({"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE",
               "created_at": "2027-01-02T07:00:05Z", "model": "gemini-4-neon-high",
               "input_tokens": 500, "cache_read_tokens": 100, "output_tokens": 50, "response_id": "r1"}),
    ];
    fs::write(logs.join("transcript_full.jsonl"), jsonl(&records)).unwrap();

    let table = price_table(&json!({
        "gemini/gemini-4-neon": {
            "input_cost_per_token": 3e-6,
            "output_cost_per_token": 1.5e-5,
            "cache_read_input_token_cost": 3e-7
        }
    }))
    .unwrap();
    let pricing = Pricing::new(table, PricingOverrides::default(), json!({}));

    let summary = build_summary(SummaryInput {
        output: dir.path(),
        pricing: &pricing,
        subscriptions: &Default::default(),
        zone: &DisplayZone::named("UTC").unwrap(),
    })
    .unwrap();

    let sessions = summary["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["harness"], "antigravity");
    assert_eq!(sessions[0]["id"], "33333333-4444-5555-6666-777777777777");
    assert_eq!(sessions[0]["host"], "local");
}
