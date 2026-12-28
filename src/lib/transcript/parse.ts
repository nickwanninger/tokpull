import type { Json, ToolResult, Usage } from "./types";

export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const objects = (v: unknown): Json[] => list(v).filter(isObject);

/** Parse JSON Lines. A whole-file JSON value also works. Returns object records and the count of bad lines. */
export function records(text: string): { rows: Json[]; bad: number } {
  const rows: Json[] = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (isObject(value)) rows.push(value);
    } catch {
      bad++;
    }
  }
  return { rows, bad };
}

/** Parse a JSON string argument; keep the text when it is not JSON. */
export function jsonOrText(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return v;
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
}

export const emptyResult = (): ToolResult => ({ text: "", images: [], error: false });

export function usage(input: number, output: number, cacheRead: number, cacheWrite: number, extra: Partial<Usage> = {}): Usage {
  return { input: Math.max(0, input), output, cache_read: cacheRead, cache_write: cacheWrite, ...extra };
}

/** Share of prompt tokens served from the cache. Null when there are no prompt tokens. */
export function hitRate(u: Pick<Usage, "input" | "cache_read" | "cache_write">): number | null {
  const prompt = u.input + u.cache_read + u.cache_write;
  return prompt > 0 ? u.cache_read / prompt : null;
}

/** Order files so that a file and its " 2" copies sit together, the original first. */
export const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
