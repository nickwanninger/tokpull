use std::fs;

use serde_json::{json, Value};
use tokpull_core::summary::{build_summary, SummaryInput};
use tokpull_core::time::DisplayZone;

fn rollout(id: &str, source: Value, model: &str) -> String {
    let records = [
        json!({"type":"session_meta", "payload":{"id":id, "source":source}}),
        json!({"type":"turn_context", "payload":{"model":model, "effort":"high"}}),
        json!({"type":"response_item", "payload":{"type":"function_call", "call_id":id, "name":"read"}}),
        json!({"type":"event_msg", "payload":{"type":"token_count",
            "info":{"total_token_usage":{"input_tokens":12}},
            "rate_limits":{"primary":{"used_percent":10,"window_minutes":300,"resets_at":1780000000}}
        }}),
        json!({"type":"token_usage_record","payload":{"model":model,"usage":{"input_tokens":12,"output_tokens":3}}}),
    ];
    records
        .into_iter()
        .map(|mut record| {
            record["timestamp"] = json!("2026-01-02T12:00:00Z");
            record.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn guardian_rollouts_contribute_nothing_to_the_summary() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("local-codex");
    fs::create_dir(&folder).unwrap();
    let summary = || {
        let mut result = build_summary(SummaryInput {
            output: dir.path(),
            pricing: &Default::default(),
            subscriptions: &Default::default(),
            zone: &DisplayZone::named("UTC").unwrap(),
        })
        .unwrap();
        result.as_object_mut().unwrap().remove("generated_at");
        result
    };
    let empty = summary();
    let guardian = rollout(
        "review",
        json!({"subagent":{"other":"guardian"}}),
        "codex-auto-review",
    );
    fs::write(
        folder.join("review.jsonl"),
        format!("{guardian}\nunreadable\n"),
    )
    .unwrap();
    assert_eq!(summary(), empty);

    let user = rollout("user", json!("cli"), "gpt-5");
    let agent = rollout("agent", json!({"subagent":{"thread_spawn":{}}}), "gpt-5");
    fs::write(folder.join("user.jsonl"), user).unwrap();
    fs::write(folder.join("agent.jsonl"), agent).unwrap();
    let result = summary();
    assert_eq!(result["files_scanned"], 2);
    assert_eq!(result["sessions"].as_array().unwrap().len(), 2);
    assert_eq!(result["tokens"]["input"], 24);
}
