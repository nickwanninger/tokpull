/**
 * Pi session files: `<cwd>/<time>_<session>.jsonl`. Each entry has an `id` and
 * a `parentId`, so a session is a tree. Messages are `type: message` entries
 * with roles `user`, `assistant`, `toolResult`, `bashExecution`, and `system`.
 * Assistant messages record usage and cost for each request.
 */
import { byPath, emptyResult, isObject, num, objects, records, str, usage } from "./parse";
import { newestPath } from "./tree";
import type { Block, Json, SourceText, Transcript, Turn } from "./types";

const message = (r: Json): Json => (isObject(r.message) ? r.message : {});
const image = (b: Json) => (str(b.data) ? `data:${str(b.mimeType) ?? "image/png"};base64,${b.data}` : undefined);

function contentBlocks(content: unknown): Block[] {
  if (typeof content === "string") return content.trim() ? [{ type: "text", text: content }] : [];
  const blocks: Block[] = [];
  for (const b of objects(content)) {
    if (b.type === "text" && str(b.text)?.trim()) blocks.push({ type: "text", text: b.text as string });
    else if (b.type === "image") {
      const src = image(b);
      if (src) blocks.push({ type: "image", src });
    }
  }
  return blocks;
}

export function piTranscript(files: SourceText[]): Transcript {
  const warnings: string[] = [];
  const all: Json[] = [];
  for (const file of [...files].sort(byPath)) {
    const { rows, bad } = records(file.text);
    if (bad) warnings.push(`${bad} unreadable ${bad === 1 ? "line" : "lines"} in ${file.path}`);
    all.push(...rows);
  }
  const isMessage = (r: Json) => r.type === "message" && ["user", "assistant", "toolResult"].includes(str(message(r).role) ?? "");
  const { path, splits } = newestPath(
    all.filter((r) => str(r.id)),
    (r) => str(r.id),
    (r) => [str(r.parentId)],
    isMessage,
    (r) => str(r.timestamp) ?? "",
  );
  const skipped = new Set(all.filter(isMessage).map((r) => str(r.id))).size - path.filter(isMessage).length;
  if (skipped > 0) warnings.push(`${skipped} messages on other branches are not shown.`);

  const turns: Turn[] = [];
  const tools = new Map<string, Extract<Block, { type: "tool" }>>();
  for (const r of path) {
    const key = str(r.id)!;
    const time = str(r.timestamp);
    const m = message(r);
    if (r.type === "message") {
      switch (m.role) {
        case "user": {
          const blocks = contentBlocks(m.content);
          if (blocks.length) turns.push({ kind: "user", key, time, blocks });
          break;
        }
        case "system": {
          const blocks = contentBlocks(m.content);
          if (blocks.length) turns.push({ kind: "user", key, time, blocks, meta: "System prompt" });
          break;
        }
        case "assistant": {
          const blocks: Block[] = [];
          for (const b of objects(m.content)) {
            if (b.type === "text" && str(b.text)?.trim()) blocks.push({ type: "text", text: b.text as string });
            else if (b.type === "thinking") blocks.push({ type: "thinking", text: str(b.thinking) ?? "" });
            else if (b.type === "toolCall") {
              const tool: Extract<Block, { type: "tool" }> = { type: "tool", id: str(b.id) ?? key, name: str(b.name) ?? "tool", input: b.arguments };
              tools.set(tool.id, tool);
              blocks.push(tool);
            }
          }
          const u = isObject(m.usage) ? m.usage : undefined;
          const cost = u && isObject(u.cost) ? u.cost : undefined;
          const stop = str(m.stopReason);
          turns.push({
            kind: "assistant",
            key,
            time,
            model: str(m.model),
            blocks,
            usage: u ? usage(num(u.input), num(u.output), num(u.cacheRead), num(u.cacheWrite), { reasoning: num(u.reasoning) || undefined, cost: cost ? num(cost.total) : undefined }) : undefined,
            error: stop === "error" ? (str(m.errorMessage) ?? "Error") : stop === "aborted" ? "Stopped" : undefined,
          });
          break;
        }
        case "toolResult": {
          const tool = tools.get(str(m.toolCallId) ?? "");
          if (!tool) break;
          const result = emptyResult();
          for (const b of contentBlocks(m.content)) {
            if (b.type === "text") result.text += (result.text ? "\n" : "") + b.text;
            else if (b.type === "image") result.images.push(b.src);
          }
          result.error = m.isError === true;
          tool.result = result;
          const details = isObject(m.details) ? m.details : {};
          if (str(details.diff)) tool.diff = details.diff as string;
          break;
        }
        case "bashExecution": {
          const exit = m.exitCode;
          turns.push({
            kind: "user",
            key,
            time,
            blocks: [
              {
                type: "tool",
                id: key,
                name: "user shell",
                input: { command: m.command },
                result: { ...emptyResult(), text: str(m.output) ?? "", error: m.cancelled === true || (typeof exit === "number" && exit !== 0) },
              },
            ],
          });
          break;
        }
      }
    } else if (r.type === "compaction") {
      turns.push({ kind: "event", key, time, label: "Context compacted", detail: str(r.summary) });
    } else if (r.type === "branch_summary") {
      turns.push({ kind: "event", key, time, label: "Branch summary", detail: str(r.summary) });
    } else if (r.type === "model_change") {
      turns.push({ kind: "event", key, time, label: `Model: ${[str(r.provider), str(r.modelId)].filter(Boolean).join("/")}` });
    } else if (r.type === "custom_message" && r.display === true) {
      const blocks = contentBlocks(r.content);
      if (blocks.length) turns.push({ kind: "user", key, time, blocks, meta: str(r.customType) ?? "Extension" });
    }
    const split = splits.get(key);
    if (split) turns.push({ kind: "event", key: `${key}-split`, time, label: `${split} other ${split === 1 ? "branch starts" : "branches start"} here`, detail: "Only the newest branch is shown." });
  }
  return { turns, warnings };
}
