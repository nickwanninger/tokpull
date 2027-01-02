import type { Database, SqlValue } from "sql.js";
import type { Filters } from "./aggregate";
import type {
  ActivityPoint, Audit, BenchmarkModel, Benchmarks, CacheUsage, LimitRow, ModelSpendPoint, ModelSummary, Scoped,
  SessionRow, SubscriptionPeriod, SummaryMetadata, ThinkingPoint, TimelinePoint, Tokens, ToolPoint,
} from "./types";

const APPLICATION_ID = 1414482768;
const VERSION = 2;
type Params = Record<string, SqlValue>;
type Scope = Pick<Filters, "from" | "to" | "host" | "harness" | "model" | "undated">;
type SpendScope = Scope & Pick<Filters, "cost">;

function whereScope(f: Scope, sessions = false) {
  const terms: string[] = [];
  const params: Params = {};
  for (const key of ["host", "harness", "model"] as const) {
    if (!f[key]) continue;
    terms.push(sessions && key === "model"
      ? "EXISTS (SELECT 1 FROM session_models m WHERE m.id = r.id AND m.harness = r.harness AND m.model = $model)"
      : `r.${key} = $${key}`);
    params[`$${key}`] = f[key];
  }
  if (!f.undated || f.from || f.to) {
    const start = sessions ? "r.first_date" : "r.date";
    const end = sessions ? "r.last_date" : "r.date";
    const dated = sessions ? [`${start} IS NOT NULL`, `${end} IS NOT NULL`] : [`${start} IS NOT NULL`];
    if (f.from) {
      dated.push(`${end} >= $from`);
      params.$from = f.from;
    }
    if (f.to) {
      dated.push(`${start} <= $to`);
      params.$to = f.to;
    }
    const undated = sessions ? `${start} IS NULL OR ${end} IS NULL` : `${start} IS NULL`;
    terms.push(f.undated ? `(${undated} OR (${dated.join(" AND ")}))` : dated.join(" AND "));
  }
  return { where: terms.length ? `WHERE ${terms.join(" AND ")}` : "", params };
}

const dimensions = `
  WITH facts AS (
    SELECT date, host, harness, model FROM usage_daily
    UNION ALL SELECT date, host, harness, model FROM thinking_daily
    UNION ALL SELECT date, host, harness, model FROM tools_daily
    UNION ALL SELECT date, host, harness, model FROM activity_hourly
    UNION ALL SELECT NULL, host, harness, NULL FROM sessions
  )
`;
const tokens = `json_object('input', r.input_tokens, 'output', r.output_tokens,
  'cache_read', r.cache_read_tokens, 'cache_write', r.cache_write_tokens,
  'total', r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens) AS tokens`;
const spend = (alias: "r" | "d") => `CASE $cost
  WHEN 'recorded' THEN ${alias}.recorded_cost_usd
  WHEN 'estimated' THEN ${alias}.priced_estimate_usd
  ELSE ${alias}.recorded_cost_usd + ${alias}.priced_estimate_usd END`;

export class UsageDb {
  constructor(private readonly db: Database) {
    db.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    const app = this.query("PRAGMA application_id")[0]?.[0];
    const version = this.query("PRAGMA user_version")[0]?.[0];
    if (app !== APPLICATION_ID) throw new Error("This is not a tokpull database.");
    if (version !== VERSION) throw new Error("Unsupported database version. Run tokpull.py --summarize-only to regenerate usage.db.");
  }

  query(sql: string, params: Params = {}) {
    return this.db.exec(sql, params)[0]?.values ?? [];
  }

  private records<T>(sql: string, params: Params = {}): T[] {
    const result = this.db.exec(sql, params)[0];
    return result?.values.map((row) => Object.fromEntries(result.columns.map((key, i) => [key, row[i]])) as T) ?? [];
  }

  catalog() {
    const [range] = this.records<{ first: string | null; last: string | null }>(`${dimensions} SELECT MIN(date) AS first, MAX(date) AS last FROM facts`);
    const rankedModels = this.query(`
      SELECT model FROM usage_daily GROUP BY model
      HAVING SUM(ABS(recorded_cost_usd + priced_estimate_usd)) > 0
      ORDER BY SUM(ABS(recorded_cost_usd + priced_estimate_usd)) DESC, MIN(point_id)
    `).map(([model]) => String(model));
    const hostRank = this.query(`
      SELECT host FROM usage_daily GROUP BY host
      ORDER BY SUM(ABS(recorded_cost_usd + priced_estimate_usd)) DESC, MIN(point_id)
    `).map(([host]) => String(host));
    const allHosts = this.query(`${dimensions} SELECT DISTINCT host FROM facts`).map(([host]) => String(host));
    return {
      first: range?.first ?? "",
      last: range?.last ?? "",
      rankedModels,
      hosts: [...new Set([...hostRank, ...allHosts])],
      models: this.query(`${dimensions} SELECT DISTINCT model FROM facts WHERE model IS NOT NULL ORDER BY model`).map(([model]) => String(model)),
      harnesses: this.query(`${dimensions} SELECT DISTINCT harness FROM facts ORDER BY harness`).map(([harness]) => String(harness)),
      sessionCount: Number(this.query("SELECT COUNT(*) FROM sessions")[0][0]),
      hasActivity: this.query("SELECT 1 FROM activity_hourly LIMIT 1").length > 0,
    };
  }

  metadata(): SummaryMetadata {
    type Run = Omit<SummaryMetadata, "pricing" | "models" | "verification" | "parse_errors"> &
      { pricing: string; verification_status: string; issue_sessions: number };
    const [run] = this.records<Run>(`
      SELECT version, generated_at, timezone, files_scanned, recorded_cost_usd, priced_estimate_usd,
        total_cost_usd, verification_status, issue_sessions, pricing
      FROM summary_run WHERE id = 1
    `);
    if (!run) throw new Error("The database has no dashboard data.");
    const { pricing, verification_status, issue_sessions, ...metadata } = run;
    const modelRows = this.records<Omit<ModelSummary, "names"> & { model: string; names: string }>("SELECT * FROM model_summary ORDER BY model");
    const audits = this.records<Omit<Audit, "issues"> & { issues: string }>("SELECT * FROM snapshot_audits ORDER BY session_id");
    const subs = new Map<string, SubscriptionPeriod[]>();
    for (const { harness, start_inferred, outside_dataset, ...period } of this.records<
      Omit<SubscriptionPeriod, "start_inferred" | "outside_dataset"> &
      { harness: string; start_inferred: number | null; outside_dataset: number | null }
    >("SELECT * FROM subscriptions ORDER BY rowid")) {
      const periods = subs.get(harness) ?? [];
      periods.push({ ...period, start_inferred: Boolean(start_inferred), outside_dataset: Boolean(outside_dataset) });
      subs.set(harness, periods);
    }
    return {
      ...metadata,
      pricing: JSON.parse(pricing),
      models: Object.fromEntries(modelRows.map(({ model, names, ...rest }) => [model, { ...rest, names: JSON.parse(names) }])),
      verification: { status: verification_status, issue_sessions, claude_sessions: audits.map((row) => ({ ...row, issues: JSON.parse(row.issues) })) },
      parse_errors: Object.fromEntries(this.records<{ file: string; records: number }>("SELECT * FROM parse_errors ORDER BY file").map((r) => [r.file, r.records])),
      subscriptions: Object.fromEntries(subs),
      limits: this.records<LimitRow>("SELECT * FROM limit_samples ORDER BY rowid"),
      benchmarks: this.benchmarks(),
    };
  }

  private benchmarks(): Benchmarks | undefined {
    type Run = Omit<Benchmarks, "warnings" | "indices" | "models" | "matches"> & { warnings: string };
    const [run] = this.records<Run>("SELECT source, status, fetched_at, intelligence_index_version, warnings FROM benchmark_run WHERE id = 1");
    if (!run) return;
    const models = this.records<Omit<BenchmarkModel, "scores"> & { scores: string }>(`
      SELECT b.*, (SELECT json_group_object(index_id, score) FROM benchmark_scores WHERE model_id = b.id) AS scores
      FROM benchmark_models b ORDER BY b.rowid
    `);
    return {
      ...run,
      warnings: JSON.parse(run.warnings),
      models: models.map((row) => ({ ...row, scores: JSON.parse(row.scores) })),
      indices: this.records<Benchmarks["indices"][number]>("SELECT * FROM benchmark_indices ORDER BY rowid"),
      matches: Object.fromEntries(this.records<{ model: string; family: string }>("SELECT * FROM benchmark_matches").map((r) => [r.model, r.family])),
    };
  }

  usage(f: Scope): TimelinePoint[] {
    const { where, params } = whereScope(f);
    type Row = Omit<TimelinePoint, "tokens" | "session_ids" | "token_cost_usd"> &
      { tokens: string; session_ids: string; recorded: string; estimated: string };
    return this.records<Row>(`
      SELECT r.date, r.harness, r.model, r.host, r.recorded_cost_usd, r.priced_estimate_usd,
        r.unpriced_observations, r.verification_observations, r.snapshot_observations, r.inferred_token_cost_usd, ${tokens},
        (SELECT json_group_array(session_id) FROM usage_sessions WHERE point_id = r.point_id) AS session_ids,
        (SELECT json_group_object(category, usd) FROM usage_token_costs WHERE point_id = r.point_id AND kind = 'recorded') AS recorded,
        (SELECT json_group_object(category, usd) FROM usage_token_costs WHERE point_id = r.point_id AND kind = 'estimated') AS estimated
      FROM usage_daily r ${where} ORDER BY r.point_id
    `, params).map(({ recorded, estimated, ...row }) => ({
      ...row,
      tokens: JSON.parse(row.tokens),
      session_ids: JSON.parse(row.session_ids),
      token_cost_usd: recorded === "{}" && estimated === "{}" ? undefined
        : { recorded: JSON.parse(recorded), estimated: JSON.parse(estimated) },
    }));
  }

  modelSpend(f: Scope): ModelSpendPoint[] {
    const { where, params } = whereScope(f);
    return this.records<ModelSpendPoint>(`
      SELECT r.date, r.model, r.recorded_cost_usd, r.priced_estimate_usd
      FROM usage_daily r ${where} ORDER BY r.point_id
    `, params);
  }

  sessions(f: Scope): SessionRow[] {
    return this.sessionRows(whereScope(f, true));
  }

  session(harness: string, id: string): SessionRow | undefined {
    return this.sessionRows({ where: "WHERE r.harness = $harness AND r.id = $id", params: { $harness: harness, $id: id } })[0];
  }

  private sessionRows({ where, params }: { where: string; params: Params }): SessionRow[] {
    type Row = Omit<SessionRow, "models" | "sources" | "tokens" | "has_recorded_cost" | "has_estimated_cost"> &
      { models: string; sources: string; tokens: string; has_recorded_cost: number; has_estimated_cost: number };
    return this.records<Row>(`
      SELECT r.id, r.harness, r.host, r.cwd, r.branch, r.start, r.end, r.first_date, r.last_date,
        r.recorded_cost_usd, r.priced_estimate_usd, r.requests, r.tool_calls,
        r.has_recorded_cost, r.has_estimated_cost, r.unpriced_observations, r.verification_observations, ${tokens},
        (SELECT json_group_array(model) FROM session_models WHERE harness = r.harness AND id = r.id) AS models,
        (SELECT json_group_array(source) FROM session_sources WHERE harness = r.harness AND id = r.id) AS sources
      FROM sessions r ${where} ORDER BY r.harness, r.id
    `, params).map((row) => ({
      ...row,
      models: JSON.parse(row.models),
      sources: JSON.parse(row.sources),
      tokens: JSON.parse(row.tokens),
      has_recorded_cost: Boolean(row.has_recorded_cost),
      has_estimated_cost: Boolean(row.has_estimated_cost),
    }));
  }

  private scoped<T extends Scoped>(table: "activity_hourly" | "thinking_daily" | "tools_daily", f: Scope) {
    const { where, params } = whereScope(f);
    return this.records<T>(`SELECT r.* FROM ${table} r ${where} ORDER BY r.rowid`, params);
  }

  activity(f: Scope) { return this.scoped<ActivityPoint>("activity_hourly", f); }
  thinking(f: Scope) { return this.scoped<ThinkingPoint>("thinking_daily", f); }
  tools(f: Scope) { return this.scoped<ToolPoint>("tools_daily", f); }

  toolsByCalls() {
    return this.records<{ tool: string }>(`
      SELECT tool FROM tools_daily GROUP BY tool ORDER BY SUM(calls) DESC, MIN(rowid)
    `).map((r) => r.tool);
  }

  requestsByModel(f: Scope) {
    const { where, params } = whereScope(f);
    return this.records<{ model: string; requests: number }>(`
      SELECT model, SUM(requests) AS requests FROM thinking_daily r ${where} GROUP BY model
    `, params);
  }

  tokensByModel(f: Scope) {
    const { where, params } = whereScope(f);
    return this.records<Tokens & { model: string }>(`
      SELECT model, SUM(input_tokens) AS input, SUM(output_tokens) AS output,
        SUM(cache_read_tokens) AS cache_read, SUM(cache_write_tokens) AS cache_write,
        SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS total
      FROM usage_daily r ${where} GROUP BY model
    `, params);
  }

  dailySpend(f: SpendScope) {
    const { where, params } = whereScope({ ...f, undated: false });
    return this.records<{ date: string; spend: number }>(`
      SELECT r.date, SUM(${spend("r")}) AS spend FROM usage_daily r ${where} GROUP BY r.date ORDER BY r.date
    `, { ...params, $cost: f.cost });
  }

  hourlyCacheUsage(f: Scope): CacheUsage[] {
    if (!this.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'cache_hourly'").length) {
      return [];
    }

    const { where, params } = whereScope({ ...f, undated: false });
    type Row = { date: string; model: string; hour: number } & CacheUsage["tokens"];
    return this.records<Row>(`
      SELECT date, model, hour, SUM(input_tokens) AS input,
        SUM(cache_read_tokens) AS cache_read, SUM(cache_write_tokens) AS cache_write
      FROM cache_hourly r ${where} GROUP BY date, model, hour
    `, params).map(({ date, model, hour, ...tokens }) => ({ date, model, hour, tokens }));
  }

  hourlySpend(f: SpendScope) {
    const { where, params } = whereScope({ ...f, undated: false });
    return this.records<{ date: string; model: string; hour: number; spend: number }>(`
      WITH hours AS (
        SELECT date, harness, model, host, hour, SUM(requests) AS requests
        FROM activity_hourly r ${where}
        GROUP BY date, harness, model, host, hour
        HAVING SUM(requests) > 0
      ), shares AS (
        SELECT *, 1.0 * requests / SUM(requests) OVER (PARTITION BY date, harness, model, host) AS share
        FROM hours
      ), daily AS (
        SELECT date, harness, model, host, SUM(${spend("r")}) AS spend
        FROM usage_daily r ${where}
        GROUP BY date, harness, model, host
      )
      SELECT date, model, hour, SUM(spend * share) AS spend
      FROM shares JOIN daily USING (date, harness, model, host)
      GROUP BY date, model, hour
      HAVING SUM(spend * share) <> 0
      ORDER BY date, model, hour
    `, { ...params, $cost: f.cost });
  }

  hourlySpendByHarness(f: SpendScope) {
    const { where, params } = whereScope({ ...f, undated: false });
    return this.records<{ date: string; harness: string; hour: number; spend: number }>(`
      WITH hours AS (
        SELECT date, harness, model, host, hour, SUM(requests) AS requests
        FROM activity_hourly r ${where}
        GROUP BY date, harness, model, host, hour
        HAVING SUM(requests) > 0
      ), shares AS (
        SELECT *, 1.0 * requests / SUM(requests) OVER (PARTITION BY date, harness, model, host) AS share
        FROM hours
      ), daily AS (
        SELECT date, harness, model, host, SUM(${spend("r")}) AS spend
        FROM usage_daily r ${where}
        GROUP BY date, harness, model, host
      )
      SELECT date, harness, hour, SUM(spend * share) AS spend
      FROM shares JOIN daily USING (date, harness, model, host)
      GROUP BY date, harness, hour
      HAVING SUM(spend * share) <> 0
      ORDER BY date, harness, hour
    `, { ...params, $cost: f.cost });
  }

  calendar(f: SpendScope) {
    const { where, params } = whereScope({ ...f, undated: false });
    return this.records<{ date: string; spend: number; tokens: number; requests: number; sessions: number }>(`
      WITH points AS (SELECT * FROM usage_daily r ${where}),
      usage AS (
        SELECT date, SUM(${spend("r")}) AS spend,
          SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens
        FROM points r GROUP BY date
      ), requests AS (
        SELECT date, SUM(requests) AS requests FROM activity_hourly r ${where} GROUP BY date
      ), sessions AS (
        SELECT date, COUNT(*) AS sessions FROM (
          SELECT DISTINCT r.date, r.harness, s.session_id FROM points r JOIN usage_sessions s USING (point_id)
        ) GROUP BY date
      ), dates AS (SELECT date FROM usage UNION SELECT date FROM requests)
      SELECT date, COALESCE(spend, 0) AS spend, COALESCE(tokens, 0) AS tokens,
        COALESCE(requests, 0) AS requests, COALESCE(sessions, 0) AS sessions
      FROM dates LEFT JOIN usage USING (date) LEFT JOIN requests USING (date) LEFT JOIN sessions USING (date)
      ORDER BY date
    `, { ...params, $cost: f.cost });
  }

  harnessCalendar(f: SpendScope) {
    const { where, params } = whereScope({ ...f, undated: false });
    const days = this.records<{
      harness: string;
      date: string;
      spend: number;
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_write_tokens: number;
      tokens: number;
      requests: number;
      sessions: number;
    }>(`
      WITH points AS (SELECT * FROM usage_daily r ${where}),
      usage AS (
        SELECT harness, date,
          SUM(${spend("r")}) AS spend,
          SUM(input_tokens) AS input_tokens,
          SUM(output_tokens) AS output_tokens,
          SUM(cache_read_tokens) AS cache_read_tokens,
          SUM(cache_write_tokens) AS cache_write_tokens,
          SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens
        FROM points r GROUP BY harness, date
      ), requests AS (
        SELECT harness, date, SUM(requests) AS requests
        FROM activity_hourly r ${where} GROUP BY harness, date
      ), sessions AS (
        SELECT harness, date, COUNT(*) AS sessions FROM (
          SELECT DISTINCT r.harness, r.date, s.session_id
          FROM points r JOIN usage_sessions s USING (point_id)
        ) GROUP BY harness, date
      ), keys AS (
        SELECT harness, date FROM usage UNION SELECT harness, date FROM requests
      )
      SELECT harness, date,
        COALESCE(spend, 0) AS spend,
        COALESCE(input_tokens, 0) AS input_tokens,
        COALESCE(output_tokens, 0) AS output_tokens,
        COALESCE(cache_read_tokens, 0) AS cache_read_tokens,
        COALESCE(cache_write_tokens, 0) AS cache_write_tokens,
        COALESCE(tokens, 0) AS tokens,
        COALESCE(requests, 0) AS requests,
        COALESCE(sessions, 0) AS sessions
      FROM keys
      LEFT JOIN usage USING (harness, date)
      LEFT JOIN requests USING (harness, date)
      LEFT JOIN sessions USING (harness, date)
      ORDER BY harness, date
    `, { ...params, $cost: f.cost });
    const sessions = Object.fromEntries(
      this.records<{ harness: string; sessions: number }>(`
        SELECT r.harness, COUNT(DISTINCT s.session_id) AS sessions
        FROM usage_daily r JOIN usage_sessions s USING (point_id)
        ${where}
        GROUP BY r.harness
      `, params).map((row) => [row.harness, row.sessions]),
    );
    return { days, sessions };
  }

  projectSpendByDate(sessions: Pick<SessionRow, "harness" | "id">[], { from, to, cost }: Pick<Filters, "from" | "to" | "cost">) {
    return this.records<{ date: string; spend: number }>(`
      WITH selected AS (
        SELECT DISTINCT json_extract(value, '$[0]') AS harness, json_extract(value, '$[1]') AS id
        FROM json_each($sessions)
      )
      SELECT d.date, SUM(${spend("d")}) AS spend
      FROM selected
      JOIN session_daily_spend d USING (harness, id)
      WHERE d.date BETWEEN $from AND $to
      GROUP BY d.date
      ORDER BY d.date
    `, {
      $sessions: JSON.stringify(sessions.map(({ harness, id }) => [harness, id])),
      $from: from || "0000-01-01",
      $to: to || "9999-12-31",
      $cost: cost,
    });
  }

  close() {
    this.db.close();
  }
}
