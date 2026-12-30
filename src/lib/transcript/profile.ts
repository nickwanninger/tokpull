import { estimateReplacementCost, ratesFor, type PriceCatalog } from "../api-prices";
import { hitRate } from "./parse";
import type { Block, Turn } from "./types";

export type ResponseTurn = Extract<Turn, { kind: "assistant" }>;
type Tool = Extract<Block, { type: "tool" }>;

export function activityLabel(blocks: Block[]) {
  const counts = new Map<string, number>();
  let failures = 0;
  for (const b of blocks) {
    if (b.type !== "tool") continue;
    if (b.result?.error) failures++;
    const name = b.name.toLowerCase();
    const category = /^(read|read_file|view_file)$/.test(name) ? "read"
      : /search|grep|glob|find/.test(name) ? "search"
      : /edit|write|patch|replace/.test(name) ? "edit"
      : /bash|shell|exec|command|terminal/.test(name) ? "command"
      : b.agent || /^(agent|task)$/.test(name) ? "subagent" : "tool call";
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const parts = [...counts].map(([key, n]) => `${n} ${key}${n === 1 ? "" : key === "search" ? "es" : "s"}`);
  return { label: parts.join(", ") || "Request details", failures };
}

export function isActivity(turn: Turn) {
  return turn.kind === "assistant" && !turn.error && !turn.blocks.some(b => b.type === "text" || b.type === "image");
}

export function groupTurns(turns: Turn[], context: boolean) {
  const groups: Turn[][] = [];
  let run: Turn[] | undefined;
  for (const turn of turns) {
    if (!context && turn.kind === "user" && turn.meta) continue;
    if (isActivity(turn)) {
      if (!run) groups.push(run = []);
      run.push(turn);
    } else {
      run = undefined;
      groups.push([turn]);
    }
  }
  return groups;
}

export function profile(turns: Turn[], catalog?: PriceCatalog) {
  const prices = new Map(catalog?.models.map(m => [m.id, m]));
  function cost(t: ResponseTurn) {
    const u = t.usage;
    if (!u) return null;
    if (u.cost != null) return u.cost;
    if (!t.model) return null;
    const model = prices.get(catalog?.usage_matches[t.model] ?? t.model);
    if (!model) return null;
    const prompt = u.input + u.cache_read + u.cache_write;
    return estimateReplacementCost({ ...u, total: prompt + u.output }, ratesFor(model, "standard", prompt, false));
  }

  let compacted = false;
  return turns.flatMap(turn => {
    if (turn.kind === "event" && /compact/i.test(turn.label)) compacted = true;
    if (turn.kind !== "assistant") return [];
    const u = turn.usage;
    const tools = turn.blocks.filter((b): b is Tool => b.type === "tool");
    const agents = tools.flatMap(t => t.agent ?? []).filter((t): t is ResponseTurn => t.kind === "assistant");
    const costs = agents.map(cost);
    const point = {
      turn, compacted, cost: cost(turn),
      prompt: u ? u.input + u.cache_read + u.cache_write : null,
      cache: u ? hitRate(u) : null,
      output: u?.output ?? null,
      tools: tools.length,
      failures: tools.filter(t => t.result?.error).length,
      resultSize: tools.reduce((n, t) => n + (t.result?.text.length ?? 0), 0),
      agents: agents.length,
      agentCost: costs.length && costs.every(c => c !== null) ? costs.reduce((a, b) => a + b, 0) : null,
    };
    compacted = false;
    return [point];
  });
}
export type ProfilePoint = ReturnType<typeof profile>[number];
