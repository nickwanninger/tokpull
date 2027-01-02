import { describe, expect, test } from "bun:test";
import { antigravityTranscript } from "./antigravity";
import { claudeTranscript } from "./claude";
import { codexTranscript } from "./codex";
import { hitRate } from "./parse";
import { piTranscript } from "./pi";
import type { Block, Turn } from "./types";

const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const tools = (turns: Turn[]) => turns.flatMap((t) => (t.kind === "event" ? [] : t.blocks)).filter((b): b is Extract<Block, { type: "tool" }> => b.type === "tool");
const kinds = (turns: Turn[]) => turns.map((t) => (t.kind === "event" ? `event:${t.label}` : t.kind));

describe("claude", () => {
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 80, cache_creation_input_tokens: 10 };
  const rows = [
    { type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "fix it" } },
    // One response in two records with parallel tool calls; the first result sits between them.
    { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-01-01T00:00:01Z", message: { id: "m1", model: "claude-x", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a" } }], usage } },
    { type: "user", uuid: "r1", parentUuid: "a1", timestamp: "2026-01-01T00:00:02Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "A" }] } },
    { type: "assistant", uuid: "a2", parentUuid: "a1", timestamp: "2026-01-01T00:00:02Z", message: { id: "m1", model: "claude-x", content: [{ type: "tool_use", id: "t2", name: "Agent", input: { description: "look" } }], usage } },
    { type: "user", uuid: "r2", parentUuid: "a2", timestamp: "2026-01-01T00:00:03Z", toolUseResult: { agentId: "ag1" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "done" }], is_error: false }] } },
    { type: "user", uuid: "u1b", parentUuid: "r2", timestamp: "2026-01-01T00:00:03Z", message: { role: "user", content: "first try" } },
    { type: "assistant", uuid: "a3", parentUuid: "u1b", timestamp: "2026-01-01T00:00:04Z", message: { id: "m2", model: "claude-x", content: [{ type: "text", text: "old answer" }], usage } },
    // A rewind: the prompt u2 replaces u1b, so both have the parent r2.
    { type: "user", uuid: "u2", parentUuid: "r2", timestamp: "2026-01-01T00:00:05Z", message: { role: "user", content: "try again" } },
    { type: "assistant", uuid: "a4", parentUuid: "u2", timestamp: "2026-01-01T00:00:06Z", message: { id: "m3", model: "claude-x", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "new answer" }], usage } },
    { type: "ai-title", aiTitle: "x" },
  ];
  const subagent = [
    { type: "user", uuid: "s1", parentUuid: null, isSidechain: true, agentId: "ag1", timestamp: "2026-01-01T00:00:02Z", message: { role: "user", content: "look" } },
    { type: "assistant", uuid: "s2", parentUuid: "s1", isSidechain: true, agentId: "ag1", timestamp: "2026-01-01T00:00:02Z", message: { id: "sm", content: [{ type: "text", text: "found" }], usage } },
  ];
  const t = claudeTranscript([
    { path: "p/sess.jsonl", text: jsonl(rows) + "not json\n" },
    { path: "p/sess 2.jsonl", text: jsonl(rows.slice(0, 3)) },
    { path: "p/sess/subagents/agent-ag1.jsonl", text: jsonl(subagent) },
  ]);

  test("merges one response, attaches results, and follows the newest branch", () => {
    expect(kinds(t.turns)).toEqual(["user", "assistant", "event:1 other branch starts here", "user", "assistant"]);
    const [read, agent] = tools(t.turns);
    expect(read.result?.text).toBe("A");
    expect(agent.result?.text).toBe("done");
    expect(agent.agent?.map((x) => x.kind)).toEqual(["user", "assistant"]);
    const last = t.turns.at(-1)!;
    expect(last.kind === "assistant" && last.blocks.map((b) => b.type)).toEqual(["thinking", "text"]);
  });

  test("reports bad lines and hidden branches", () => {
    expect(t.warnings).toContain("1 unreadable line in p/sess.jsonl");
    expect(t.warnings).toContain("2 messages on other branches are not shown.");
  });

  test("usage and hit rate", () => {
    const a = t.turns[1];
    expect(a.kind === "assistant" && a.usage).toEqual({ input: 10, output: 5, cache_read: 80, cache_write: 10 });
    expect(hitRate({ input: 10, cache_read: 80, cache_write: 10 })).toBe(0.8);
    expect(hitRate({ input: 0, cache_read: 0, cache_write: 0 })).toBeNull();
  });
});

describe("codex", () => {
  const item = (payload: object, timestamp = "2026-01-01T00:00:00Z") => ({ timestamp, type: "response_item", payload });
  const count = (total: number) => ({
    type: "event_msg",
    payload: { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: 100, cached_input_tokens: 60, cache_write_input_tokens: 10, output_tokens: 7, reasoning_output_tokens: 3 } } },
  });
  const rows = [
    { type: "session_meta", payload: { id: "s" } },
    { type: "turn_context", payload: { model: "gpt-x" } },
    item({ type: "message", role: "developer", content: [{ type: "input_text", text: "rules" }] }),
    item({ type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] }),
    item({ type: "message", role: "user", content: [{ type: "input_text", text: "do it" }] }),
    item({ type: "reasoning", summary: [{ type: "summary_text", text: "plan" }], encrypted_content: "zz" }),
    item({ type: "function_call", name: "shell", arguments: '{"command":["ls"]}', call_id: "c1" }),
    item({ type: "function_call_output", call_id: "c1", output: '{"output":"boom","metadata":{"exit_code":1}}' }),
    count(177),
    count(177),
    { type: "event_msg", payload: { type: "agent_message", message: "repeated text" } },
    item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }),
    count(354),
  ];
  const t = codexTranscript([{ path: "r.jsonl", text: jsonl(rows) }, { path: "r 2.jsonl", text: jsonl(rows.slice(0, 4)) }]);

  test("groups items by request and skips repeated events", () => {
    expect(kinds(t.turns)).toEqual(["user", "user", "user", "assistant", "assistant"]);
    expect(t.turns.slice(0, 3).map((x) => x.kind === "user" && x.meta)).toEqual(["Developer instructions", "Context", undefined]);
    expect(t.warnings).toEqual([]);
  });

  test("subtracts cached input and reads wrapped output", () => {
    const a = t.turns[3];
    expect(a.kind === "assistant" && a.model).toBe("gpt-x");
    expect(a.kind === "assistant" && a.usage).toEqual({ input: 30, output: 7, cache_read: 60, cache_write: 10, reasoning: 3 });
    const [shell] = tools(t.turns);
    expect(shell.input).toEqual({ command: ["ls"] });
    expect(shell.result).toEqual({ text: "boom", images: [], error: true });
  });

  test("reads the old format", () => {
    const old = codexTranscript([
      {
        path: "old.jsonl",
        text: jsonl([
          { id: "s", timestamp: "2025-01-01", instructions: "" },
          { record_type: "state" },
          { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "hello" }] },
        ]),
      },
    ]);
    expect(kinds(old.turns)).toEqual(["user", "assistant"]);
  });
});

describe("pi", () => {
  const msg = (id: string, parentId: string | null, timestamp: string, message: object) => ({ type: "message", id, parentId, timestamp, message });
  const rows = [
    { type: "session", id: "s", cwd: "/x" },
    msg("1", null, "2026-01-01T00:00:00Z", { role: "user", content: [{ type: "text", text: "go" }] }),
    msg("2", "1", "2026-01-01T00:00:01Z", {
      role: "assistant",
      model: "m",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "c1", name: "edit", arguments: { path: "a" } }],
      usage: { input: 5, output: 2, cacheRead: 20, cacheWrite: 0, cost: { total: 0.01 } },
    }),
    msg("3", "2", "2026-01-01T00:00:02Z", { role: "toolResult", toolCallId: "c1", isError: false, content: [{ type: "text", text: "ok" }], details: { diff: "-a\n+b" } }),
    msg("4", "3", "2026-01-01T00:00:03Z", { role: "assistant", model: "m", stopReason: "aborted", content: [{ type: "text", text: "first" }] }),
    msg("5", "3", "2026-01-01T00:00:04Z", { role: "assistant", model: "m", stopReason: "stop", content: [{ type: "text", text: "second" }] }),
  ];
  const t = piTranscript([{ path: "x.jsonl", text: jsonl(rows) }]);

  test("follows the newest branch and attaches results", () => {
    expect(kinds(t.turns)).toEqual(["user", "assistant", "event:1 other branch starts here", "assistant"]);
    const [edit] = tools(t.turns);
    expect(edit.result?.text).toBe("ok");
    expect(edit.diff).toBe("-a\n+b");
    const a = t.turns[1];
    expect(a.kind === "assistant" && a.usage?.cost).toBe(0.01);
  });
});

describe("antigravity", () => {
  const rows = [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-31T19:00:00Z", content: "check it" },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-31T19:00:05Z",
      model: "gemini-helium-high",
      input_tokens: 100,
      cache_read_tokens: 40,
      output_tokens: 10,
      response_id: "r1",
      thinking: "plan",
      tool_calls: [
        { name: "read_file", args: { Path: "a.rs" } },
        { name: "run_command", args: { CommandLine: "false" } },
      ],
    },
    { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: "2026-12-31T19:00:06Z", content: "file text" },
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", created_at: "2026-12-31T19:00:07Z", exit_code: 1, content: "boom" },
  ];
  const t = antigravityTranscript([
    { path: "local-antigravity/s/.system_generated/logs/transcript_full.jsonl", text: jsonl(rows) },
    { path: "local-antigravity/s/.system_generated/logs/transcript.jsonl", text: jsonl(rows.slice(0, 2)) },
    { path: "local-antigravity/s/.system_generated/logs/chunks/transcript_full/00000000.jsonl", text: jsonl(rows) },
  ]);

  test("prefers transcript_full.jsonl and pairs tool results in order", () => {
    expect(kinds(t.turns)).toEqual(["user", "assistant"]);
    const a = t.turns[1];
    expect(a.kind === "assistant" && a.model).toBe("gemini-helium");
    expect(a.kind === "assistant" && a.usage).toEqual({ input: 100, output: 10, cache_read: 40, cache_write: 0 });
    expect(a.kind === "assistant" && a.blocks[0]).toEqual({ type: "thinking", text: "plan" });
    const [read, run] = tools(t.turns);
    expect(read.result).toEqual({ text: "file text", images: [], error: false });
    expect(run.result).toEqual({ text: "boom", images: [], error: true });
    expect(t.warnings).toEqual([]);
  });

  test("strips effort suffixes from model names", () => {
    const models = antigravityTranscript([{
      path: "local-antigravity/s/.system_generated/logs/transcript_full.jsonl",
      text: jsonl([
        { step_index: 0, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-4-neon-xhigh" },
        { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-4-hydrogen-medium" },
        { step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-helium" },
      ]),
    }]).turns.map((turn) => (turn.kind === "assistant" ? turn.model : undefined));
    expect(models).toEqual(["gemini-4-neon", "gemini-4-hydrogen", "gemini-helium"]);
  });
});
