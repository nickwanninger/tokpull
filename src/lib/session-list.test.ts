import { expect, test } from "bun:test";
import { recentSessions, searchSessions } from "./session-list";
import type { SessionRow } from "./types";

const session = (patch: Partial<SessionRow>): SessionRow => ({
  id: "s",
  harness: "claude",
  host: "local",
  sources: [],
  cwd: null,
  branch: null,
  start: null,
  end: null,
  first_date: "2026-01-01",
  last_date: "2026-01-01",
  models: ["m"],
  recorded_cost_usd: 1,
  priced_estimate_usd: 0,
  tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 10 },
  requests: 1,
  tool_calls: 0,
  unpriced_observations: 0,
  verification_observations: 0,
  ...patch,
});

test("recent sessions sort by start time and keep undated rows last", () => {
  const rows = recentSessions([
    session({ id: "none", first_date: null }),
    session({ id: "early", start: "2026-01-03T11:00:00Z" }),
    session({ id: "date" }),
    session({ id: "late", start: "2026-01-03T09:00:00-04:00" }),
  ]);
  expect(rows.map(r => r.session.id)).toEqual(["late", "early", "date", "none"]);
  expect(rows.at(-1)?.date).toBe("Undated");
});

test("search matches terms across fields and keeps harnesses with the same ID distinct", () => {
  const rows = recentSessions([
    session({ cwd: "/home/test/dev/app/", branch: "main", models: ["Model-A"] }),
    session({ harness: "pi", cwd: "/tmp/example" }),
  ]);
  expect(searchSessions(rows, "  APP model-A Main ").map(r => r.name)).toEqual(["app"]);
  expect(searchSessions(rows, "pi local").map(r => r.session.harness)).toEqual(["pi"]);
  expect(searchSessions(rows, " ")).toHaveLength(2);
});
