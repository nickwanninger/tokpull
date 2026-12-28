/**
 * Codex rollout files: `rollout-<time>-<session>.jsonl`. Two formats:
 *
 * - New: `{timestamp, type, payload}`. Conversation items are `response_item`
 *   records. `event_msg` records repeat some items for the UI; the adapter
 *   reads only `token_count`, `turn_aborted`, and compaction from them.
 * - Old: the first line holds the session; items are top-level records with a
 *   `type` (`message`, `reasoning`, `function_call`, ...); `record_type: state`
 *   lines carry no content.
 *
 * Codex does not group items by request. A `token_count` event closes the
 * request: the items since the last close form one assistant turn.
 * Codex `input_tokens` includes cached tokens; `usage` subtracts them, as the
 * pipeline does.
 */
import { byPath, emptyResult, isObject, jsonOrText, num, objects, records, str, usage } from "./parse";
import type { Block, Json, SourceText, ToolResult, Transcript, Turn } from "./types";

const ITEM_TYPES = new Set(["message", "reasoning", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output", "web_search_call", "tool_search_call", "tool_search_output", "compaction"]);

/** Text that Codex injects as a user message: context, instructions, notices. */
const INJECTED = /^\s*(<[a-z_]+>|# AGENTS\.md)/;

function output(v: unknown): ToolResult {
  const result = emptyResult();
  if (typeof v === "string") {
    // Old function_call_output strings wrap the text: {"output": ..., "metadata": {"exit_code": ...}}.
    const parsed = jsonOrText(v);
    if (isObject(parsed) && typeof parsed.output === "string") {
      result.text = parsed.output;
      const meta = isObject(parsed.metadata) ? parsed.metadata : {};
      result.error = typeof meta.exit_code === "number" && meta.exit_code !== 0;
    } else result.text = v;
    return result;
  }
  for (const part of objects(v)) {
    if (part.type === "input_text") result.text += (result.text ? "\n" : "") + (str(part.text) ?? "");
    else if (part.type === "input_image" && str(part.image_url)) result.images.push(part.image_url as string);
  }
  return result;
}

/** Pick one rollout file. Copies (" 2") are the same file or an older prefix in almost all cases. */
function pick(files: SourceText[], warnings: string[]): SourceText | undefined {
  const sorted = [...files].sort(byPath);
  const largest = sorted.reduce<SourceText | undefined>((best, f) => (!best || f.text.length > best.text.length ? f : best), undefined);
  const differs = sorted.filter((f) => f !== largest && !largest?.text.startsWith(f.text));
  if (largest && differs.length) warnings.push(`${differs.length} ${differs.length === 1 ? "copy differs" : "copies differ"} from ${largest.path}; the largest file is shown.`);
  return largest;
}

export function codexTranscript(files: SourceText[]): Transcript {
  const warnings: string[] = [];
  const file = pick(files, warnings);
  if (!file) return { turns: [], warnings };
  const { rows, bad } = records(file.text);
  if (bad) warnings.push(`${bad} unreadable ${bad === 1 ? "line" : "lines"} in ${file.path}`);
  const hasTokenCount = rows.some((r) => r.type === "event_msg" && isObject(r.payload) && r.payload.type === "token_count");

  const turns: Turn[] = [];
  const tools = new Map<string, Extract<Block, { type: "tool" }>>();
  let model: string | undefined;
  let assistant: Extract<Turn, { kind: "assistant" }> | undefined;
  let lastTotal: number | undefined;
  const open = (key: string, time?: string) => {
    if (!assistant) {
      assistant = { kind: "assistant", key, time, model, blocks: [] };
      turns.push(assistant);
    }
    return assistant;
  };
  const close = (u: Json, time?: string) => {
    const cached = num(u.cached_input_tokens);
    const written = num(u.cache_write_input_tokens);
    const turn = open(`usage-${turns.length}`, time);
    turn.usage = usage(num(u.input_tokens) - cached - written, num(u.output_tokens), cached, written, { reasoning: num(u.reasoning_output_tokens) || undefined });
    assistant = undefined;
  };

  rows.forEach((r, index) => {
    const key = String(index);
    const time = str(r.timestamp);
    const payload = isObject(r.payload) ? r.payload : undefined;
    if (r.type === "session_meta" || r.type === "turn_context") {
      model = str(payload?.model) ?? model;
      return;
    }
    if (r.type === "event_msg" && payload) {
      if (payload.type === "token_count" && isObject(payload.info)) {
        const total = isObject(payload.info.total_token_usage) ? num(payload.info.total_token_usage.total_tokens) : undefined;
        // Codex repeats a token_count with an unchanged total; count each request once.
        if (total !== undefined && total === lastTotal) return;
        lastTotal = total;
        if (isObject(payload.info.last_token_usage)) close(payload.info.last_token_usage, time);
      } else if (payload.type === "turn_aborted") {
        assistant = undefined;
        turns.push({ kind: "event", key, time, label: "Turn stopped", detail: str(payload.reason) });
      }
      return;
    }
    if (r.type === "token_usage_record" && !hasTokenCount && payload && isObject(payload.usage)) {
      close(payload.usage, time);
      return;
    }
    if (r.type === "compacted") {
      assistant = undefined;
      turns.push({ kind: "event", key, time, label: "Context compacted", detail: str(payload?.message) });
      return;
    }
    const item = r.type === "response_item" ? payload : !payload && ITEM_TYPES.has(str(r.type) ?? "") ? r : undefined;
    if (!item) return;

    switch (item.type) {
      case "message": {
        const role = str(item.role);
        const blocks: Block[] = [];
        for (const b of objects(item.content)) {
          const text = str(b.text);
          if ((b.type === "input_text" || b.type === "output_text") && text?.trim()) blocks.push({ type: "text", text });
          else if (b.type === "input_image" && str(b.image_url)) blocks.push({ type: "image", src: b.image_url as string });
        }
        if (!blocks.length) return;
        if (role === "assistant") {
          open(key, time).blocks.push(...blocks);
        } else {
          assistant = undefined;
          const injected = role === "developer" || blocks.every((b) => b.type === "text" && INJECTED.test(b.text));
          turns.push({ kind: "user", key, time, blocks, meta: role === "developer" ? "Developer instructions" : injected ? "Context" : undefined });
        }
        return;
      }
      case "reasoning": {
        const text = objects(item.summary).map((s) => str(s.text) ?? "").filter(Boolean).join("\n\n");
        const raw = objects(item.content).map((s) => str(s.text) ?? "").filter(Boolean).join("\n\n");
        open(key, time).blocks.push({ type: "thinking", text: text || raw });
        return;
      }
      case "function_call":
      case "custom_tool_call":
      case "web_search_call":
      case "tool_search_call": {
        const id = str(item.call_id) ?? str(item.id) ?? key;
        const name = str(item.name) ?? (item.type === "web_search_call" ? "web_search" : item.type === "tool_search_call" ? "tool_search" : "tool");
        const input = item.type === "function_call" ? jsonOrText(item.arguments) : item.type === "custom_tool_call" ? item.input : (item.action ?? item.arguments);
        const tool: Extract<Block, { type: "tool" }> = { type: "tool", id, name, input };
        if (item.type === "web_search_call") tool.result = { ...emptyResult(), text: str(item.status) ?? "" };
        tools.set(id, tool);
        open(key, time).blocks.push(tool);
        return;
      }
      case "function_call_output":
      case "custom_tool_call_output":
      case "tool_search_output": {
        const tool = tools.get(str(item.call_id) ?? "");
        if (tool) tool.result = output(item.output ?? item.tools);
        return;
      }
      case "compaction":
        assistant = undefined;
        turns.push({ kind: "event", key, time, label: "Context compacted" });
        return;
    }
  });
  return { turns, warnings };
}
