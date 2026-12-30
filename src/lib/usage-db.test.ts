import { expect, test } from "bun:test";
import initSqlJs from "sql.js";
import { breakdownSeries } from "@/components/dashboard/spend-chart";
import { makeDataset } from "./aggregate";
import { rankColor } from "./colors";
import { DEFAULT_FILTERS } from "./state";
import { UsageDb } from "./usage-db";

async function withDb(sql: string, testDb: (db: UsageDb) => void) {
  const { Database } = await initSqlJs();
  const raw = new Database();
  try {
    raw.run(await Bun.file(new URL("../../core/src/usage_schema.sql", import.meta.url)).text());
    raw.run(sql);
    testDb(new UsageDb(raw));
  } finally {
    raw.close();
  }
}

test("SQLite groups hourly cache counts in the selected scope", async () => {
  await withDb(`
    INSERT INTO cache_hourly VALUES
      ('2026-01-05', 10, 'local', 'pi', 'small', 1, 8, 1),
      ('2026-01-05', 10, 'remote', 'pi', 'small', 2, 7, 1),
      ('2026-01-05', 11, 'local', 'pi', 'small', 0, 4, 0),
      ('2026-01-06', 10, 'local', 'pi', 'small', 9, 0, 1);
  `, (db) => {
    const filters = { ...DEFAULT_FILTERS, to: "2026-01-05", model: "small", harness: "pi" };
    expect(db.hourlyCacheUsage(filters)).toEqual([
      { date: "2026-01-05", model: "small", hour: 10, tokens: { input: 3, cache_read: 15, cache_write: 2 } },
      { date: "2026-01-05", model: "small", hour: 11, tokens: { input: 0, cache_read: 4, cache_write: 0 } },
    ]);
    expect(db.hourlyCacheUsage({ ...filters, host: "remote" })[0]?.tokens.cache_read).toBe(7);
  });
  await withDb("DROP TABLE cache_hourly", (db) => {
    expect(db.hourlyCacheUsage(DEFAULT_FILTERS)).toEqual([]);
  });
});

test("SQLite groups spend by date for the selected session keys", async () => {
  await withDb(`
    INSERT INTO session_daily_spend VALUES
      ('pi', 'a', '2026-01-01', 9, 1),
      ('pi', 'a', '2026-01-02', 2, 1),
      ('pi', 'b', '2026-01-02', 1, 3),
      ('codex', 'a', '2026-01-02', 5, 8)
  `, (db) => {
    const sessions = ["a", "a", "b"].map((id) => ({ id, harness: "pi" }));
    const filters = { from: "2026-01-02", to: "2026-01-02" };
    expect(db.projectSpendByDate(sessions, { ...filters, cost: "combined" })).toEqual([{ date: "2026-01-02", spend: 7 }]);
    expect(db.projectSpendByDate(sessions, { ...filters, cost: "estimated" })).toEqual([{ date: "2026-01-02", spend: 4 }]);
    expect(db.projectSpendByDate([], { ...filters, cost: "recorded" })).toEqual([]);
    expect(() => db.query("DELETE FROM session_daily_spend")).toThrow();
  });
});

test("SQL scopes keep undated usage only on request and count distinct sessions", async () => {
  await withDb(`
    INSERT INTO usage_daily VALUES
      (1, '2026-01-05', 'local', 'pi', 'small', 1, 0, 1, 0, 0, 0, 0, 0, 0, 0),
      (2, '2026-01-05', 'local', 'pi', 'free', 0, 0, 3, 0, 0, 0, 0, 0, 0, 0),
      (3, NULL, 'local', 'pi', 'small', 1, 0, 2, 0, 0, 0, 0, 0, 0, 0),
      (4, '2026-02-01', 'remote', 'codex', 'big', 0, 10, 0, 2, 0, 0, 0, 0, 0, 0);
    INSERT INTO usage_sessions VALUES (1, 'a'), (2, 'a'), (4, 'b');
    INSERT INTO usage_token_costs VALUES (4, 'estimated', 'output', 10);
    INSERT INTO activity_hourly VALUES ('2026-01-05', 'pi', 'small', 'local', 10, 2);
    INSERT INTO thinking_daily VALUES (NULL, 'pi', 'small', 'local', 'unknown', 1);
    INSERT INTO tools_daily VALUES ('2026-01-05', 'pi', 'small', 'local', 'Read', 3, 2, 1, 0);
    INSERT INTO summary_run VALUES (1, 5, '2026-02-02', 'UTC', 3, 2, 10, 12, 'consistent', 0, '{}');
  `, (db) => {
    expect(db.usage(DEFAULT_FILTERS)).toHaveLength(4);
    expect(db.usage({ ...DEFAULT_FILTERS, undated: false })).toHaveLength(3);
    expect(db.usage({ ...DEFAULT_FILTERS, from: "2026-01-10" })).toHaveLength(2);
    for (const scope of [
      DEFAULT_FILTERS,
      { ...DEFAULT_FILTERS, from: "2026-01-10" },
      { ...DEFAULT_FILTERS, undated: false, to: "2026-01-05", host: "local", harness: "pi", model: "small" },
    ]) {
      expect(db.modelSpend(scope)).toEqual(db.usage(scope).map(
        ({ date, model, recorded_cost_usd, priced_estimate_usd }) => ({ date, model, recorded_cost_usd, priced_estimate_usd }),
      ));
    }
    const [remote] = db.usage({ ...DEFAULT_FILTERS, harness: "codex", host: "remote" });
    expect(remote.tokens.total).toBe(2);
    expect(remote.session_ids).toEqual(["b"]);
    expect(remote.token_cost_usd?.estimated.output).toBe(10);
    expect(db.tokensByModel({ ...DEFAULT_FILTERS, undated: false, model: "small" })).toEqual([
      { model: "small", input: 1, output: 0, cache_read: 0, cache_write: 0, total: 1 },
    ]);
    expect(db.tools({ ...DEFAULT_FILTERS, model: "small" })[0].calls).toBe(3);
    expect(db.thinking({ ...DEFAULT_FILTERS, undated: false })).toEqual([]);
    expect(db.calendar({ ...DEFAULT_FILTERS, to: "2026-01-05" })).toEqual([
      { date: "2026-01-05", spend: 1, tokens: 4, requests: 2, sessions: 1 },
    ]);
    expect(db.dailySpend({ ...DEFAULT_FILTERS, cost: "estimated" })).toEqual([
      { date: "2026-01-05", spend: 0 }, { date: "2026-02-01", spend: 10 },
    ]);
    const ds = makeDataset(db);
    expect(ds.rankedModels).toEqual(["big", "small"]);
    expect(ds.modelColor("big")).toBe("var(--series-1)");
    expect(ds.modelColor("free")).toBe("var(--series-other)");
    const spendRows = db.usage(DEFAULT_FILTERS);
    expect(breakdownSeries(spendRows, "model", ds, "combined").map((s) => s.label)).toEqual(["big", "small"]);
    expect(breakdownSeries(spendRows, "model", ds, "recorded").map((s) => s.label)).toEqual(["small"]);
    expect(ds.summary.files_scanned).toBe(3);
  });
});

test("SQLite selects sessions by overlap and joins models by harness and ID", async () => {
  await withDb(`
    INSERT INTO sessions (
      harness, id, host, first_date, last_date, recorded_cost_usd, priced_estimate_usd, requests, tool_calls,
      has_recorded_cost, has_estimated_cost, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
      unpriced_observations, verification_observations
    ) VALUES
      ('pi', 'a', 'local', '2026-01-01', '2026-01-10', 0, 0, 2, 0, 1, 0, 10, 5, 0, 0, 0, 0),
      ('pi', 'b', 'local', NULL, NULL, 3, 0, 1, 0, 1, 0, 2, 0, 0, 0, 0, 0),
      ('codex', 'a', 'local', '2026-01-01', '2026-01-10', 0, 2, 1, 0, 0, 1, 2, 0, 0, 0, 0, 0);
    INSERT INTO session_models VALUES ('pi', 'a', 'one'), ('pi', 'b', 'one'), ('codex', 'a', 'two');
    INSERT INTO session_sources VALUES ('pi', 'a', 'local-pi');
  `, (db) => {
    const scope = { ...DEFAULT_FILTERS, from: "2026-01-05", to: "2026-01-05", model: "one" };
    expect(db.sessions(scope).map((r) => r.id)).toEqual(["a", "b"]);
    const [session] = db.sessions({ ...scope, undated: false });
    expect(session.models).toEqual(["one"]);
    expect(session.sources).toEqual(["local-pi"]);
    expect(db.session("pi", "a")).toEqual(session);
    expect(db.session("claude", "a")).toBeUndefined();
    expect(db.session("pi", "missing")).toBeUndefined();
    expect(session.tokens.total).toBe(15);
    expect(session.has_recorded_cost).toBe(true);
    expect(session.has_estimated_cost).toBe(false);
    expect(db.sessions({ ...scope, from: "2026-01-11", to: "", undated: false })).toEqual([]);
  });
});

test("SQLite splits daily spend by hourly requests in the same scope", async () => {
  await withDb(`
    INSERT INTO usage_daily VALUES
      (1, '2026-01-05', 'local', 'pi', 'gpt-5', 8, 4, 0, 0, 0, 0, 0, 0, 0, 0),
      (2, '2026-01-05', 'remote', 'pi', 'gpt-5', 0, 20, 0, 0, 0, 0, 0, 0, 0, 0),
      (3, '2026-01-05', 'local', 'claude', 'claude-sonnet', 3, 0, 0, 0, 0, 0, 0, 0, 0, 0),
      (4, '2026-01-05', 'local', 'pi', 'claude-sonnet', 50, 0, 0, 0, 0, 0, 0, 0, 0, 0),
      (5, '2026-01-06', 'local', 'pi', 'gpt-5', 0, 100, 0, 0, 0, 0, 0, 0, 0, 0);
    INSERT INTO activity_hourly VALUES
      ('2026-01-05', 'pi', 'gpt-5', 'local', 9, 1),
      ('2026-01-05', 'pi', 'gpt-5', 'local', 17, 3),
      ('2026-01-05', 'pi', 'gpt-5', 'remote', 9, 1),
      ('2026-01-05', 'claude', 'claude-sonnet', 'local', 9, 1),
      ('2026-01-05', 'pi', 'free', 'local', 9, 1),
      ('2026-01-06', 'pi', 'gpt-5', 'local', 9, 1);
  `, (db) => {
    const date = "2026-01-05";
    const scope = { ...DEFAULT_FILTERS, from: date, to: date };
    expect(db.hourlySpend(scope)).toEqual([
      { date, model: "claude-sonnet", hour: 9, spend: 3 },
      { date, model: "gpt-5", hour: 9, spend: 23 },
      { date, model: "gpt-5", hour: 17, spend: 9 },
    ]);
    expect(db.hourlySpend({ ...scope, host: "local", harness: "pi", cost: "recorded" })).toEqual([
      { date, model: "gpt-5", hour: 9, spend: 2 },
      { date, model: "gpt-5", hour: 17, spend: 6 },
    ]);
    expect(db.hourlySpend({ ...scope, model: "gpt-5", cost: "estimated" })).toEqual([
      { date, model: "gpt-5", hour: 9, spend: 21 },
      { date, model: "gpt-5", hour: 17, spend: 3 },
    ]);
  });
});

test("Spend ranks have distinct colors", () => {
  expect(new Set(Array.from({ length: 100 }, (_, i) => rankColor(i))).size).toBe(100);
});
