import { Database as DatabaseIcon, Download, PanelLeftClose, PanelLeftOpen, Play, RefreshCw } from "lucide-react";
import { Component, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SessionList } from "@/components/sessions/session-list";
import { SessionReader } from "@/components/sessions/session-reader";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { LimitsView } from "@/components/dashboard/limits";
import { MetricStrip } from "@/components/dashboard/metric-strip";
import { ToolsView } from "@/components/dashboard/tools";
import { ProjectsView } from "@/components/projects/projects-view";
import { SettingsView } from "@/components/app/settings-view";
import { SyncView } from "@/components/app/sync-view";
import { APP_VIEWS, Sidebar, VIEW_META } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ActivityView } from "@/components/views/activity-view";
import { WhatIfView } from "@/components/views/what-if-view";
import { ApiPricesView } from "@/components/views/api-prices-view";
import { BenchmarksView } from "@/components/views/benchmarks-view";
import { DataView } from "@/components/views/data-view";
import { HostsView } from "@/components/views/hosts-view";
import { ModelsView } from "@/components/views/models-view";
import { OverviewView } from "@/components/views/overview-view";
import { SessionsView } from "@/components/views/sessions-view";
import { buildModels, groups, type Dataset } from "@/lib/aggregate";
import { useNative } from "@/hooks/use-native";
import { isNative, native, type AppInfo } from "@/lib/native";
import { useFilters, type Update } from "@/lib/state";
import type { Filters } from "@/lib/aggregate";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

export function App() {
  return <TooltipProvider delayDuration={200}>{isNative ? <NativeApp /> : <BrowserApp />}</TooltipProvider>;
}

/** `bun run dev` in a browser: choose a usage.db file. */
function BrowserApp() {
  const [ds, setDataset] = useState<Dataset>();
  const database = ds?.usageDb;
  useEffect(() => () => database?.close(), [database]);
  return ds ? <Dashboard ds={ds} /> : <Loader onLoad={setDataset} />;
}

/** The desktop app: the shell owns the database and reloads it after each sync. */
function NativeApp() {
  const { info, error, refresh } = useNative();
  const [ds, setDataset] = useState<Dataset>();
  const [loadError, setLoadError] = useState("");
  const database = ds?.usageDb;
  useEffect(() => () => database?.close(), [database]);
  const hasDatabase = info?.has_database ?? false;
  useEffect(() => {
    if (!hasDatabase) return;
    let alive = true;
    const load = () =>
      native
        .readDatabase()
        .then(readDatabase)
        .then(
          (dataset) => {
            if (alive) {
              setDataset(dataset);
              setLoadError("");
            } else dataset.usageDb.close();
          },
          (e) => alive && setLoadError(String(e)),
        );
    load();
    const off = native.onDatabase(load);
    return () => {
      alive = false;
      off.then((f) => f());
    };
  }, [hasDatabase]);
  return <Dashboard ds={ds} info={info} onInfoChanged={refresh} loadError={loadError} startupError={error} />;
}

async function readDatabase(bytes: ArrayBuffer) {
  const { openUsageDb } = await import("@/lib/open-usage-db");
  return openUsageDb(bytes);
}

function Loader({ onLoad }: { onLoad: (dataset: Dataset) => void }) {
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const read = async (file?: File) => {
    if (!file) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    try {
      const dataset = await readDatabase(await file.arrayBuffer());
      if (controller.signal.aborted) dataset.usageDb.close();
      else onLoad(dataset);
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e));
    }
  };
  return (
    <div
      className="flex min-h-screen items-center justify-center p-6"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        read(e.dataTransfer.files[0]);
      }}
    >
      <label className="flex max-w-md cursor-pointer flex-col items-center gap-3 rounded-xl border-2 border-dashed p-10 text-center hover:bg-muted/50">
        <DatabaseIcon className="size-8 text-muted-foreground" />
        <div className="font-medium">Open usage database</div>
        <p className="text-sm text-muted-foreground">
          Choose or drop <code className="font-mono">usage.db</code>.
        </p>
        <input
          type="file"
          accept=".db,.sqlite,.sqlite3"
          className="sr-only"
          onChange={(e) => {
            void read(e.target.files?.[0]);
            e.currentTarget.value = "";
          }}
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
      </label>
    </div>
  );
}

function syncLine(info: AppInfo) {
  const { status } = info;
  if (status.running) return <span className="flex items-center gap-1.5"><RefreshCw className="size-3 animate-spin" /> Syncing…</span>;
  const report = status.last_report;
  const tone = report && report.exit_code !== 0 && !report.cancelled ? "text-warning" : "";
  const when = status.last_success_at ? new Date(status.last_success_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  return <span className={tone}>{when ? `Synced ${when}` : "Not synced yet"}{tone && " · problems"}</span>;
}

function Dashboard({ ds, info, onInfoChanged, loadError, startupError }: {
  ds?: Dataset;
  info?: AppInfo;
  onInfoChanged?: () => void;
  loadError?: string;
  startupError?: string;
}) {
  const [filters, update, reset] = useFilters();
  const openSettings = useEffectEvent(() => update({ view: "settings" }));
  useEffect(() => {
    if (!isNative) return;
    const off = native.onOpenSettings(() => openSettings());
    return () => { void off.then((unlisten) => unlisten()); };
  }, []);
  const [theme, setTheme] = useTheme();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("tokpull-sidebar") === "collapsed";
    } catch {
      return false;
    }
  });
  const route = filters.session;
  const [listHidden, setListHidden] = useState(false);
  const sidebarHidden = route ? listHidden : collapsed;
  const session = useMemo(() => route && ds?.usageDb.session(route.harness, route.id), [ds, route]);
  const back = () => history.state?.fromList ? history.back() : update({ view: filters.view });
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [filters.view, route]);
  useEffect(() => {
    if (!isNative) return;
    native.setWindowTheme(theme === "system" ? null : theme).catch((error) => console.warn("Could not set the window theme", error));
  }, [theme]);

  const toggleSidebar = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem("tokpull-sidebar", next ? "collapsed" : "open");
    } catch {
      /* Storage can be unavailable on file:// pages. */
    }
  };

  const appView = APP_VIEWS.includes(filters.view);
  const issues = ds ? ds.summary.verification.issue_sessions + Object.keys(ds.summary.parse_errors).length : 0;
  const report = info?.status.last_report;
  const syncProblems = report && report.exit_code !== 0 && !report.cancelled ? 1 : 0;
  const benchmarksView = filters.view === "benchmarks" && !!ds;
  const SidebarIcon = sidebarHidden ? PanelLeftOpen : PanelLeftClose;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--window-background)]">
      <header className={cn("relative flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4", isNative && "pl-[84px]")}>
        {isNative && <div aria-hidden="true" data-tauri-drag-region className="absolute inset-y-0 right-0 left-[80px]" />}
        <button
          type="button"
          onClick={route ? () => setListHidden(!listHidden) : toggleSidebar}
          aria-label={route ? "Session list" : "Sidebar"}
          aria-controls={route ? "session-list" : "dashboard-sidebar"}
          aria-expanded={!sidebarHidden}
          className="relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2"
        >
          <SidebarIcon className="size-4" />
        </button>
        <h1 id="dashboard-title" className="pointer-events-none relative min-w-0 truncate text-[13px] font-semibold tracking-tight select-none">
          {route ? "Session" : VIEW_META[filters.view].label}
        </h1>
        {ds && !appView && !route && (
          <div className="relative ml-auto">
            <FilterBar ds={ds} filters={filters} update={update} reset={reset} />
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        <Sidebar
          collapsed={!!route || collapsed}
          view={filters.view}
          onView={(view) => update({ view })}
          badges={{ data: issues, sync: syncProblems }}
          status={info && syncLine(info)}
          onSyncNow={() => void native.syncNow("pull")}
          syncRunning={info?.status.running}
        />
        {route && ds && <SessionList ds={ds} filters={filters} current={route} hidden={listHidden} />}
        <section aria-labelledby="dashboard-title" className="dashboard-panel flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div ref={scroll} className={cn("flex min-h-0 flex-1 flex-col overscroll-none", benchmarksView || route ? "overflow-hidden" : "overflow-y-auto")}>
            {startupError ? (
              <p role="alert" className="p-6 font-mono text-sm text-destructive">{startupError}</p>
            ) : route && ds ? (
              <DashboardBoundary key={location.hash} reset={back}>
                {session ? (
                  <SessionReader session={session} mode={filters.cost} pricing={info?.config.pricing} onBack={back} />
                ) : (
                  <div className="p-6 text-sm">Session unavailable. <button className="underline" onClick={back}>Go back</button></div>
                )}
              </DashboardBoundary>
            ) : appView && info ? (
              <main className="grid grid-cols-12 gap-px border-b bg-border">
                {filters.view === "sync" ? (
                  <SyncView info={info} />
                ) : (
                  <SettingsView info={info} onChanged={() => onInfoChanged?.()} theme={theme} onTheme={setTheme} />
                )}
              </main>
            ) : filters.view === "prices" ? (
              <DashboardBoundary key={filters.view} reset={reset}>
                <ApiPricesView ds={ds} filters={filters} pricing={info?.config.pricing} viewport={scroll} />
              </DashboardBoundary>
            ) : filters.view === "what-if" && ds ? (
              <DashboardBoundary key={filters.view} reset={reset}>
                <WhatIfView ds={ds} filters={filters} pricing={info?.config.pricing} />
              </DashboardBoundary>
            ) : ds ? (
              <DashboardBoundary key={filters.view} reset={reset}>
                <DashboardBody ds={ds} filters={filters} update={update} info={info} />
              </DashboardBoundary>
            ) : info ? (
              <EmptyState info={info} loadError={loadError} onView={(view) => update({ view })} />
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}

function EmptyState({ info, loadError, onView }: { info?: AppInfo; loadError?: string; onView: (view: "sync" | "settings") => void }) {
  const running = info?.status.running;
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <DatabaseIcon className="size-8 text-muted-foreground" />
        <div className="font-medium">{running ? "The first sync is running" : "No usage data yet"}</div>
        <p className="text-sm text-muted-foreground">
          {running
            ? "The dashboard opens when the summary is ready."
            : "Add your machines in Settings, then run a sync. tokpull copies session files from each machine and builds the dashboard."}
        </p>
        {loadError && <p className="font-mono text-xs text-destructive">{loadError}</p>}
        <div className="flex gap-2">
          {info?.legacy && (
            <Button variant="outline" onClick={() => onView("settings")}>
              <Download /> Import from tokpull.yaml
            </Button>
          )}
          <Button variant="outline" onClick={() => onView("settings")}>
            Settings
          </Button>
          <Button disabled={running} onClick={() => native.syncNow("pull").then(() => onView("sync"))}>
            <Play /> Sync now
          </Button>
        </div>
      </div>
    </div>
  );
}

class DashboardBoundary extends Component<{ reset: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
        <p role="alert" className="text-sm">The dashboard could not display this view.</p>
        <Button
          variant="outline"
          onClick={() => {
            this.props.reset();
            this.setState({ failed: false });
          }}
        >
          Reset filters and retry
        </Button>
      </div>
    );
  }
}

function DashboardBody({ ds, filters, update, info }: { ds: Dataset; filters: Filters; update: Update; info?: AppInfo }) {
  const needsUsage = filters.view === "overview" || filters.view === "hosts" || filters.view === "models";
  const rows = useMemo(() => (needsUsage ? ds.usageDb.usage(filters) : []), [ds, filters, needsUsage]);
  const buckets = useMemo(() => groups(rows, filters, ds), [rows, filters, ds]);
  const models = useMemo(() => buildModels(rows, filters.cost), [rows, filters.cost]);
  const common = { ds, filters, update };
  const projectsView = filters.view === "projects";
  const benchmarksView = filters.view === "benchmarks";
  const activityView = filters.view === "activity";
  const footer = (
    <footer className="shrink-0 px-4 py-3 text-[11px] text-muted-foreground">
      Recorded costs come from agents; estimates use current API rates. Neither is an invoice. Times in {ds.summary.timezone ?? "local time"}.
    </footer>
  );
  return (
    <>
      {filters.view === "overview" && <MetricStrip ds={ds} filters={filters} rows={rows} />}
      {benchmarksView ? (
        <main aria-label="Benchmark chart and tables" tabIndex={0} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-none">
          <BenchmarksView {...common} info={info} />
          {footer}
        </main>
      ) : (
        <main className={cn(
          "grid grid-cols-12",
          projectsView
            ? "gap-px border-b bg-border lg:min-h-0 lg:flex-1 lg:auto-rows-fr"
            : cn("dashboard-grid gap-4 p-4 xl:gap-5 xl:px-6", activityView && "mx-auto w-full max-w-[1120px]"),
        )}>
          {filters.view === "overview" && <OverviewView {...common} rows={rows} buckets={buckets} models={models} />}
          {projectsView && <ProjectsView ds={ds} filters={filters} />}
          {filters.view === "sessions" && <SessionsView ds={ds} filters={filters} />}
          {filters.view === "hosts" && <HostsView {...common} rows={rows} />}
          {filters.view === "models" && <ModelsView {...common} rows={rows} buckets={buckets} models={models} />}
          {filters.view === "activity" && <ActivityView {...common} />}
          {filters.view === "tools" && <ToolsView {...common} />}
          {filters.view === "limits" && <LimitsView ds={ds} filters={filters} />}
          {filters.view === "data" && <DataView ds={ds} />}
        </main>
      )}
      {!benchmarksView && footer}
    </>
  );
}
