/**
 * Claude Code session files: `<project>/<session>.jsonl`, plus
 * `<session>/subagents/agent-<id>.jsonl` for subagents.
 *
 * - Records form a tree through `parentUuid`. After compaction, a
 *   `compact_boundary` record links back through `logicalParentUuid`.
 * - One API response is split into several `assistant` records with the same
 *   `message.id`, one content block each. Each carries the response usage.
 * - Tool results come back as `tool_result` blocks in `user` records.
 * - Subagent records have `isSidechain` and `agentId`. The Agent tool result
 *   names the same `agentId` in `toolUseResult`.
 */
import { byPath, emptyResult, isObject, num, objects, records, str, usage } from "./parse";
import { newestPath } from "./tree";
import type { Block, Json, SourceText, ToolResult, Transcript, Turn } from "./types";

const image = (b: Json): string | undefined => {
  const source = isObject(b.source) ? b.source : {};
  if (source.type === "base64" && str(source.data)) return `data:${str(source.media_type) ?? "image/png"};base64,${source.data}`;
  return str(source.url);
};

function toolResult(b: Json): ToolResult {
  const result = emptyResult();
  result.error = b.is_error === true;
  if (typeof b.content === "string") result.text = b.content;
  for (const part of objects(b.content)) {
    if (part.type === "text") result.text += (result.text ? "\n" : "") + (str(part.text) ?? "");
    else if (part.type === "image") {
      const src = image(part);
      if (src) result.images.push(src);
    } else if (part.type === "tool_reference") result.text += (result.text ? "\n" : "") + `[tool: ${str(part.tool_name) ?? "?"}]`;
  }
  return result;
}

const message = (r: Json): Json => (isObject(r.message) ? r.message : {});

// Only complete Claude envelopes at a line boundary count as context.
const envelope = /^[ \t]*<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|command-name|command-message|command-args|task-notification|ide_opened_file|ide_selection|user-prompt-submit-hook|bash-input|bash-stdout|bash-stderr|teammate-message)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gm;

function userMessages(blocks: Block[], key: string, time?: string): Turn[] {
  const messages: Turn[] = [];
  function add(block: Block, meta?: string) {
    const previous = messages.at(-1);
    if (previous?.kind === "user" && previous.meta === meta) previous.blocks.push(block);
    else messages.push({ kind: "user", key: messages.length ? key + "-" + messages.length : key, time, blocks: [block], meta });
  }
  for (const block of blocks) {
    if (block.type !== "text") {
      add(block);
      continue;
    }
    let start = 0;
    let scanned = 0;
    let fenced = false;
    for (const match of block.text.matchAll(envelope)) {
      const prefix = block.text.slice(scanned, match.index);
      if ((prefix.match(/^[ \t]*(?:```|~~~)/gm)?.length ?? 0) % 2) fenced = !fenced;
      scanned = match.index + match[0].length;
      if (fenced) continue;
      const before = block.text.slice(start, match.index).trim();
      if (before) add({ type: "text", text: before });
      add({ type: "text", text: match[0] }, "Claude context");
      start = scanned;
    }
    const rest = block.text.slice(start);
    if (rest.trim()) add({ type: "text", text: start ? rest.trimStart() : rest });
  }
  return messages;
}

/** Convert records on one path, in order, to turns. */
function convert(path: Json[], agents: Map<string, Turn[]>, splits: Map<string, number>): Turn[] {
  const turns: Turn[] = [];
  const tools = new Map<string, Extract<Block, { type: "tool" }>>();
  // Parts of one response can sit on both sides of a tool result. Keep one turn per response.
  const responses = new Map<unknown, Extract<Turn, { kind: "assistant" }>>();

  for (const r of path) {
    const key = str(r.uuid) ?? String(turns.length);
    const time = str(r.timestamp);
    const m = message(r);
    if (r.type === "assistant") {
      const id = m.id ?? r.requestId ?? key;
      let assistant = responses.get(id);
      if (!assistant) {
        const model = str(m.model);
        assistant = { kind: "assistant", key, time, model: model === "<synthetic>" ? undefined : model, blocks: [] };
        if (r.isApiErrorMessage === true) assistant.error = "API error";
        turns.push(assistant);
        responses.set(id, assistant);
      }
      const u = isObject(m.usage) ? m.usage : undefined;
      if (u) {
        assistant.usage = usage(num(u.input_tokens), num(u.output_tokens), num(u.cache_read_input_tokens), num(u.cache_creation_input_tokens));
      }
      for (const b of objects(m.content)) {
        if (b.type === "text" && str(b.text)?.trim()) assistant.blocks.push({ type: "text", text: b.text as string });
        else if (b.type === "thinking" || b.type === "redacted_thinking") assistant.blocks.push({ type: "thinking", text: str(b.thinking) ?? "" });
        else if (b.type === "tool_use" || b.type === "server_tool_use") {
          const tool: Extract<Block, { type: "tool" }> = { type: "tool", id: str(b.id) ?? key, name: str(b.name) ?? "tool", input: b.input };
          tools.set(tool.id, tool);
          assistant.blocks.push(tool);
        }
      }
      if (m.stop_reason === "refusal") assistant.error = "Refusal";
    } else if (r.type === "user") {
      const blocks: Block[] = [];
      const content = m.content;
      if (typeof content === "string") {
        if (content.trim()) blocks.push({ type: "text", text: content });
      }
      for (const b of objects(content)) {
        if (b.type === "tool_result") {
          const tool = tools.get(str(b.tool_use_id) ?? "");
          if (!tool) continue;
          tool.result = toolResult(b);
          const extra = isObject(r.toolUseResult) ? r.toolUseResult : {};
          const agentId = str(extra.agentId);
          if (agentId && agents.has(agentId)) tool.agent = agents.get(agentId);
        } else if (b.type === "text" && str(b.text)?.trim()) blocks.push({ type: "text", text: b.text as string });
        else if (b.type === "image") {
          const src = image(b);
          if (src) blocks.push({ type: "image", src });
        }
      }
      if (r.isCompactSummary === true) {
        const text = blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
        turns.push({ kind: "event", key, time, label: "Compaction summary", detail: text });
      } else if (blocks.length) {
        if (r.isMeta === true) turns.push({ kind: "user", key, time, blocks, meta: "Context" });
        else turns.push(...userMessages(blocks, key, time));
      }
    } else if (r.type === "system") {
      const detail = str(r.content);
      if (r.subtype === "compact_boundary") turns.push({ kind: "event", key, time, label: "Context compacted" });
      else if (r.subtype === "api_error") turns.push({ kind: "event", key, time, label: "API error", detail });
      else if (r.subtype === "local_command") turns.push({ kind: "event", key, time, label: "Local command", detail });
    }
    const split = splits.get(str(r.uuid) ?? "");
    if (split) {
      turns.push({ kind: "event", key: `${key}-split`, time, label: `${split} other ${split === 1 ? "branch starts" : "branches start"} here`, detail: "Only the newest branch is shown." });
    }
  }
  return turns;
}

const isMessage = (r: Json) => r.type === "user" || r.type === "assistant";

/** A user message that the person typed: not a tool result and not injected context. */
const isPrompt = (r: Json) =>
  r.type === "user" && r.isMeta !== true && !objects(message(r).content).some((b) => b.type === "tool_result");

/**
 * The records to show, in time order.
 *
 * Parallel tool calls also give a record two children: the next part of the
 * response and a tool result. Those side paths belong to the same conversation.
 * Only a side path that starts with a prompt is a rewind; the view leaves it out.
 */
function conversation(main: Json[]): { path: Json[]; splits: Map<string, number> } {
  const newest = newestPath(
    main,
    (r) => str(r.uuid),
    (r) => [str(r.parentUuid), str(r.logicalParentUuid)],
    isMessage,
    (r) => str(r.timestamp) ?? "",
  );
  const onPath = new Set(newest.path.map((r) => str(r.uuid)!));
  const byId = new Map(main.map((r) => [str(r.uuid)!, r]));
  const parent = (r: Json) => byId.get(str(r.parentUuid) ?? "") ?? byId.get(str(r.logicalParentUuid) ?? "");
  // Record ID → keep it. A record off the path is kept when its side path reaches the path without starting at a prompt.
  const keep = new Map<string, boolean>();
  const splits = new Map<string, number>();
  const decide = (start: Json): boolean => {
    const chain: Json[] = [];
    let result = false;
    for (let r: Json | undefined = start; r; r = parent(r)) {
      const id = str(r.uuid)!;
      if (onPath.has(id)) {
        const root = chain[chain.length - 1];
        result = !!root && !isPrompt(root);
        if (root && !result && !keep.has(str(root.uuid)!)) splits.set(id, (splits.get(id) ?? 0) + 1);
        break;
      }
      if (keep.has(id)) {
        result = keep.get(id)!;
        break;
      }
      if (chain.includes(r)) break;
      chain.push(r);
    }
    for (const r of chain) keep.set(str(r.uuid)!, result);
    return result;
  };
  const path = main
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => onPath.has(str(r.uuid)!) || decide(r))
    .sort((a, b) => (str(a.r.timestamp) ?? "").localeCompare(str(b.r.timestamp) ?? "") || a.index - b.index)
    .map(({ r }) => r);
  return { path, splits };
}

export function claudeTranscript(files: SourceText[]): Transcript {
  const warnings: string[] = [];
  const all: Json[] = [];
  const seen = new Set<string>();
  for (const file of [...files].sort(byPath)) {
    const { rows, bad } = records(file.text);
    if (bad) warnings.push(`${bad} unreadable ${bad === 1 ? "line" : "lines"} in ${file.path}`);
    for (const r of rows) {
      const id = str(r.uuid);
      // Copies (" 2" files) repeat records; keep the first of each ID.
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      all.push(r);
    }
  }

  // Subagent turns, by agent ID. A subagent does not branch; file order is its order.
  const sidechains = new Map<string, Json[]>();
  for (const r of all) {
    const agentId = str(r.agentId);
    if (r.isSidechain === true && agentId) sidechains.set(agentId, [...(sidechains.get(agentId) ?? []), r]);
  }
  const agents = new Map<string, Turn[]>();
  for (const [agentId, rows] of sidechains) {
    rows.sort((a, b) => (str(a.timestamp) ?? "").localeCompare(str(b.timestamp) ?? ""));
    agents.set(agentId, convert(rows, agents, new Map()));
  }

  const main = all.filter((r) => r.isSidechain !== true && str(r.uuid));
  const { path, splits } = conversation(main);
  const skipped = main.filter(isMessage).length - path.filter(isMessage).length;
  if (skipped > 0) warnings.push(`${skipped} messages on other branches are not shown.`);
  return { turns: convert(path, agents, splits), warnings };
}
