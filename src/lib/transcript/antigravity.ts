/**
 * Antigravity CLI transcripts: `<session>/.system_generated/logs/transcript_full.jsonl`.
 * Each record has `source`, `type`, `status`, `step_index`, and `created_at`.
 * Tool results follow each `PLANNER_RESPONSE` as `GENERIC` records in call order.
 */
import { byPath, num, objects, records, str, usage } from "./parse";
import type { Block, Json, SourceText, Transcript, Turn } from "./types";

const EFFORT_SUFFIX = /-(?:extra-high|extra_high|xhigh|minimal|medium|high|low|none|off)$/i;

// Remove a trailing effort level from an Antigravity model name.
function stripEffort(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const trimmed = model.trim();
  const stripped = trimmed.replace(EFFORT_SUFFIX, "");
  return stripped || trimmed;
}

function selectFiles(files: SourceText[]): SourceText[] {
  const nonChunks = files.filter((f) => !f.path.includes("/.system_generated/logs/chunks/"));
  const hasFull = nonChunks.some((f) => f.path.endsWith("/transcript_full.jsonl") || f.path === "transcript_full.jsonl");
  return hasFull ? nonChunks.filter((f) => !f.path.endsWith("/transcript.jsonl") && f.path !== "transcript.jsonl") : nonChunks;
}

export function antigravityTranscript(files: SourceText[]): Transcript {
  const warnings: string[] = [];
  const selected = selectFiles(files).sort(byPath);
  const rows: Json[] = [];
  const seen = new Set<string>();
  for (const file of selected) {
    const parsed = records(file.text);
    if (parsed.bad) warnings.push(`${parsed.bad} unreadable ${parsed.bad === 1 ? "line" : "lines"} in ${file.path}`);
    for (const r of parsed.rows) {
      const id = str(r.response_id) ?? (typeof r.step_index === "number" ? `step:${r.step_index}` : undefined);
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      rows.push(r);
    }
  }
  rows.sort((a, b) => num(a.step_index) - num(b.step_index));

  const turns: Turn[] = [];
  let pending: Extract<Block, { type: "tool" }>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const key = typeof r.step_index === "number" ? String(r.step_index) : String(i);
    const time = str(r.created_at);
    if (r.type === "USER_INPUT" && r.source === "USER_EXPLICIT") {
      pending = [];
      const text = str(r.content);
      if (text?.trim()) turns.push({ kind: "user", key, time, blocks: [{ type: "text", text }] });
    } else if (r.type === "PLANNER_RESPONSE" && r.source === "MODEL") {
      pending = [];
      const blocks: Block[] = [];
      const thinking = str(r.thinking);
      if (thinking?.trim()) blocks.push({ type: "thinking", text: thinking });
      const text = str(r.content);
      if (text?.trim()) blocks.push({ type: "text", text });
      const calls = objects(r.tool_calls);
      for (let c = 0; c < calls.length; c++) {
        const call = calls[c];
        const tool: Extract<Block, { type: "tool" }> = {
          type: "tool",
          id: `${key}:${c}`,
          name: str(call.name) ?? "tool",
          input: call.args,
        };
        pending.push(tool);
        blocks.push(tool);
      }
      const hasUsage = typeof r.input_tokens === "number" || typeof r.output_tokens === "number" || typeof r.cache_read_tokens === "number";
      turns.push({
        kind: "assistant",
        key,
        time,
        model: stripEffort(str(r.model)),
        blocks,
        usage: hasUsage ? usage(num(r.input_tokens), num(r.output_tokens), num(r.cache_read_tokens), 0) : undefined,
        error: r.status === "ERROR" ? "Error" : undefined,
      });
    } else if (r.type === "GENERIC" && r.source === "MODEL") {
      const tool = pending.shift();
      if (!tool) continue;
      const exit = typeof r.exit_code === "number" ? r.exit_code : undefined;
      tool.result = {
        text: str(r.content) ?? "",
        images: [],
        error: r.status === "ERROR" || (exit !== undefined && exit !== 0),
      };
    }
  }
  return { turns, warnings };
}
