// Shapes returned by the dashboard queries.
export const TOKEN_FIELDS = ["input", "output", "cache_read", "cache_write"] as const;
export type TokenField = (typeof TOKEN_FIELDS)[number];
export type Tokens = Record<TokenField | "total", number>;
export type CategoryCost = Record<TokenField | "unallocated", number>;

/** Fields that the global filters read. */
export interface Scoped {
  date: string | null;
  harness: string;
  model: string;
  host: string;
}

export interface Costed {
  recorded_cost_usd: number;
  priced_estimate_usd: number;
}

export type ModelSpendPoint = Pick<Scoped, "date" | "model"> & Costed;

export interface CacheUsage {
  date: string | null;
  model: string;
  hour?: number;
  tokens: Pick<Tokens, "input" | "cache_read" | "cache_write">;
}

export interface TimelinePoint extends Scoped, Costed {
  tokens: Tokens;
  session_ids: string[];
  unpriced_observations: number;
  verification_observations: number;
  snapshot_observations: number;
  inferred_token_cost_usd: number;
  token_cost_usd?: { recorded: CategoryCost; estimated: CategoryCost };
}

export interface ThinkingPoint extends Scoped {
  level: string;
  requests: number;
}

export interface ToolPoint extends Scoped {
  tool: string;
  calls: number;
  success: number;
  failure: number;
  unknown: number;
}

export interface ActivityPoint extends Scoped {
  hour: number;
  requests: number;
}

export interface SessionRow extends Costed {
  id: string;
  has_recorded_cost?: boolean;
  has_estimated_cost?: boolean;
  harness: string;
  host: string;
  sources: string[];
  cwd: string | null;
  branch: string | null;
  start: string | null;
  end: string | null;
  first_date: string | null;
  last_date: string | null;
  models: string[];
  tokens: Tokens;
  requests: number;
  tool_calls: number;
  unpriced_observations: number;
  verification_observations: number;
}

export interface LimitRow {
  observed_at: string;
  harness: string;
  limit_id: string | null;
  window_minutes: number;
  used_percent: number;
  resets_at: string | null;
}

export interface SubscriptionPeriod {
  start: string | null;
  end: string | null;
  payer: "self" | "work";
  monthly_usd: number | null;
  start_inferred?: boolean;
  outside_dataset?: boolean;
}

export interface ModelSummary {
  names: string[];
  unpriced_sessions: number;
  verification_issue_sessions: number;
  sessions: number;
}

export interface Audit {
  session_id: string;
  status: string;
  snapshot_file: string | null;
  issues: { type: string; model?: string; [key: string]: unknown }[];
}

/** One Artificial Analysis model variant (a model at one effort level). */
export interface BenchmarkModel {
  id: string;
  name: string;
  /** Creator and family name; groups the effort variants of one model. */
  family: string;
  family_name: string;
  creator: string;
  /** low, medium, high, xhigh, max, minimal; "none" is non-reasoning; "default" has no effort in its name. */
  effort: string;
  release_date: string | null;
  /** AA measured cost per Intelligence Index task, USD. */
  cost_per_task: number | null;
  scores: Record<string, number>;
}

export interface Benchmarks {
  source: string;
  status: string;
  fetched_at: number | null;
  intelligence_index_version: string | null;
  warnings: string[];
  indices: { id: string; label: string }[];
  models: BenchmarkModel[];
  /** tokpull model key -> BenchmarkModel.family */
  matches: Record<string, string>;
}

export interface SummaryMetadata {
  version: number;
  generated_at: string;
  timezone?: string;
  files_scanned: number;
  recorded_cost_usd: number;
  priced_estimate_usd: number;
  total_cost_usd: number | null;
  pricing?: { status?: string; url?: string; fetched_at?: number; table_sha256?: string; warnings?: string[] };
  subscriptions?: Record<string, SubscriptionPeriod[]>;
  models: Record<string, ModelSummary>;
  limits?: LimitRow[];
  benchmarks?: Benchmarks;
  verification: { status: string; issue_sessions: number; claude_sessions?: Audit[] };
  parse_errors: Record<string, number>;
}
