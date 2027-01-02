/** The bridge to the desktop shell. In a plain browser (`bun run dev`) it is absent. */
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow, type Theme } from "@tauri-apps/api/window";
import type { PriceCatalog } from "./api-prices";

export const isNative = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function setPageZoom(factor: number) {
  return getCurrentWebview().setZoom(factor);
}

export type Mode = "pull" | "summarize_only" | "reload_benchmarks";
export type Level = "detail" | "info" | "warn" | "error";

export interface LogEvent {
  time: string;
  level: Level;
  scope: string;
  message: string;
}

export interface SourceReport {
  name: string;
  ok: boolean;
  skipped: boolean;
  error: string | null;
  duration_ms: number;
  changed_files: number;
}

export interface RunReport {
  mode: Mode;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  exit_code: number;
  cancelled: boolean;
  error: string | null;
  sources: SourceReport[];
  warnings: string[];
  summary: {
    files_scanned: number;
    recorded_cost_usd: number;
    priced_estimate_usd: number;
    total_cost_usd: number | null;
    issue_sessions: number;
    parse_error_files: number;
    sessions: number;
  } | null;
}

export interface Status {
  running: boolean;
  mode: Mode | null;
  started_at: string | null;
  next_run_at: number | null;
  last_report: RunReport | null;
  last_success_at: string | null;
}

export const AGENTS = ["claude", "codex", "pi", "hermes", "opencode", "antigravity"] as const;
export type Agent = (typeof AGENTS)[number];

export interface Machine {
  name: string;
  host?: string;
  user?: string;
  port?: number;
  identity_file?: string;
  agents: string[];
  enabled?: boolean;
}

export interface CustomSource {
  name: string;
  path: string;
  host?: string;
  user?: string;
  port?: number;
  identity_file?: string;
  format: "files" | "hermes" | "opencode";
  include?: string[];
  enabled?: boolean;
}

export interface SubscriptionPeriod {
  start?: string;
  end?: string;
  monthly_usd?: number;
  payer: "self" | "work";
}

export interface ModelRates {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

export interface Config {
  timezone?: string;
  include?: string[];
  sync: { enabled: boolean; interval_minutes: number; on_launch: boolean; offline: boolean; export_json: boolean };
  tools: { rsync?: string; ssh?: string; extra_path?: string[] };
  machines: Machine[];
  sources: CustomSource[];
  subscriptions: Record<string, SubscriptionPeriod[]>;
  pricing: { models?: Record<string, ModelRates>; aliases?: Record<string, string> };
}

export interface Legacy {
  config: string;
  sessions: string | null;
  sessions_bytes: number;
}

export interface AppInfo {
  version: string;
  paths: { data_dir: string; config: string; sessions: string; database: string; logs: string };
  config: Config;
  status: Status;
  has_api_key: boolean;
  launch_at_login: boolean;
  has_database: boolean;
  legacy: Legacy | null;
}

export interface ToolStatus {
  name: string;
  path: string | null;
  version: string | null;
  required_for: string;
  problem: string | null;
}

/** Spend is recorded plus estimated cost. Days are in the summary time zone. */
export interface TodayTotals {
  spend_usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  sessions: number;
}

export interface TodaySummary {
  generated_at: string;
  timezone: string;
  today: TodayTotals;
  week: TodayTotals;
  /** The last 7 days, oldest first; the last one is today. */
  days: { date: string; totals: TodayTotals }[];
  harnesses: { harness: string; today_usd: number; week_usd: number }[];
}

export interface SessionFile {
  source: string;
  /** Relative to the source folder, with `/` separators. */
  path: string;
  bytes: number;
}

export const native = {
  setWindowTheme: (theme: Theme | null) => getCurrentWindow().setTheme(theme),
  appInfo: () => invoke<AppInfo>("app_info"),
  readDatabase: () => invoke<ArrayBuffer>("read_database"),
  apiPrices: (usageModels: string[]) => invoke<PriceCatalog>("api_prices", { usageModels }),
  sessionFiles: (sources: string[], id: string) => invoke<SessionFile[]>("session_files", { sources, id }),
  readSessionFile: (source: string, path: string) => invoke<ArrayBuffer>("read_session_file", { source, path }),
  todaySummary: () => invoke<TodaySummary | null>("today_summary"),
  syncStatus: () => invoke<Status>("sync_status"),
  showDashboard: (settings = false) => invoke<void>("show_dashboard", { settings }),
  onOpenSettings: (fn: () => void) => listen("config://open-settings", fn),
  hidePopover: () => invoke<void>("hide_popover"),
  resizePopover: (height: number) => invoke<void>("resize_popover", { height }),
  onPopoverShown: (fn: () => void): Promise<UnlistenFn> => listen("popover://shown", () => fn()),
  syncNow: (mode: Mode = "pull") => invoke<void>("sync_now", { mode }),
  cancelSync: () => invoke<void>("cancel_sync"),
  logs: (limit = 500, detail = false) => invoke<LogEvent[]>("logs", { limit, detail }),
  validateConfig: (config: Config) => invoke<string | null>("validate_config", { config }),
  saveConfig: (config: Config) => invoke<Config>("save_config", { config }),
  configText: () => invoke<string>("config_text"),
  saveConfigText: (text: string) => invoke<Config>("save_config_text", { text }),
  setApiKey: (key: string | null) => invoke<boolean>("set_api_key", { key }),
  checkTools: () => invoke<ToolStatus[]>("check_tools"),
  dryRun: () => invoke<string[]>("dry_run"),
  setLaunchAtLogin: (enabled: boolean) => invoke<boolean>("set_launch_at_login", { enabled }),
  revealDataDir: () => invoke<void>("reveal_data_dir"),
  inspectLegacy: (path: string) => invoke<Legacy>("inspect_legacy", { path }),
  importLegacy: (configPath: string, copySessions: boolean) => invoke<Config>("import_legacy", { configPath, copySessions }),
  onStatus: (fn: (s: Status) => void): Promise<UnlistenFn> => listen<Status>("sync://status", (e) => fn(e.payload)),
  onLog: (fn: (e: LogEvent) => void): Promise<UnlistenFn> => listen<LogEvent>("sync://log", (e) => fn(e.payload)),
  onDatabase: (fn: () => void): Promise<UnlistenFn> => listen("db://updated", () => fn()),
  onConfig: (fn: (c: Config) => void): Promise<UnlistenFn> => listen<Config>("config://updated", (e) => fn(e.payload)),
};
