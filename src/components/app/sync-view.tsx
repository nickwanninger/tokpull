import { CircleCheck, CircleSlash, CircleX, Play, RefreshCw, ScrollText, Square, TerminalSquare, Wrench } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { Panel } from "@/components/dashboard/panel";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useLog } from "@/hooks/use-native";
import { count, money } from "@/lib/format";
import { native, type AppInfo, type RunReport, type ToolStatus } from "@/lib/native";
import { cn } from "@/lib/utils";

const time = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : "—");
const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

function relative(epoch: number | null) {
  if (!epoch) return "not scheduled";
  const minutes = Math.round((epoch * 1000 - Date.now()) / 60000);
  if (minutes <= 0) return "due now";
  return minutes < 60 ? `in ${minutes} min` : `in ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function outcome(report: RunReport | null) {
  if (!report) return { label: "No sync yet", tone: "text-muted-foreground" };
  if (report.cancelled) return { label: "Cancelled", tone: "text-muted-foreground" };
  if (report.exit_code === 0) return { label: "Succeeded", tone: "text-emerald-600 dark:text-emerald-400" };
  if (report.exit_code === 1) return { label: "Finished with problems", tone: "text-warning" };
  return { label: "Failed", tone: "text-destructive" };
}

export function SyncView({ info }: { info: AppInfo }) {
  const { status, config } = info;
  const report = status.last_report;
  const result = outcome(report);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(id);
  }, []);
  return (
    <>
      <Panel
        title="Status"
        icon={RefreshCw}
        className="col-span-12 lg:col-span-5"
        actions={
          status.running ? (
            <Button size="sm" variant="outline" onClick={() => native.cancelSync()}>
              <Square /> Cancel
            </Button>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => native.syncNow("summarize_only")} title="Rebuild the summary from collected files without a pull">
                Rebuild
              </Button>
              <Button size="sm" onClick={() => native.syncNow("pull")}>
                <Play /> Sync now
              </Button>
            </>
          )
        }
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-muted-foreground">State</dt>
          <dd className="flex items-center gap-2">
            {status.running ? (
              <>
                <RefreshCw className="size-3.5 animate-spin" /> {status.mode === "pull" ? "Syncing" : "Rebuilding"} since{" "}
                {new Date(status.started_at!).toLocaleTimeString()}
              </>
            ) : (
              <span className={result.tone}>{result.label}</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Last success</dt>
          <dd>{time(status.last_success_at)}</dd>
          <dt className="text-muted-foreground">Next sync</dt>
          <dd>{config.sync.enabled ? relative(status.next_run_at) : "Scheduled sync is off"}</dd>
          <dt className="text-muted-foreground">Interval</dt>
          <dd>{config.sync.enabled ? `Every ${config.sync.interval_minutes} min` : "Manual"}</dd>
        </dl>
        {report?.error && !report.cancelled && <p className="mt-3 rounded-md bg-destructive/10 p-2 font-mono text-xs text-destructive">{report.error}</p>}
      </Panel>
      <Panel title="Last run" icon={ScrollText} note={report ? `${time(report.finished_at)} · ${seconds(report.duration_ms)}` : undefined} className="col-span-12 lg:col-span-7">
        {report ? <ReportDetail report={report} /> : <p className="text-sm text-muted-foreground">Run a sync to collect sessions and build the dashboard.</p>}
      </Panel>
      <LogPanel />
      <ToolsPanel />
    </>
  );
}

function ReportDetail({ report }: { report: RunReport }) {
  const s = report.summary;
  return (
    <div className="flex flex-col gap-3">
      {s && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Files scanned", count(s.files_scanned)],
            ["Sessions", count(s.sessions)],
            ["Recorded spend", money(s.recorded_cost_usd)],
            ["Estimated spend", money(s.priced_estimate_usd)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-md border px-3 py-2">
              <div className="text-[11px] text-muted-foreground">{label}</div>
              <div className="tabular font-mono text-sm">{value}</div>
            </div>
          ))}
        </div>
      )}
      {report.sources.length > 0 && (
        <table className="w-full text-xs">
          <thead className="text-[10px] tracking-wider text-muted-foreground uppercase">
            <tr>
              <th className="py-1 text-left font-medium">Source</th>
              <th className="py-1 text-left font-medium">Result</th>
              <th className="py-1 text-right font-medium">Changes</th>
              <th className="py-1 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody>
            {report.sources.map((source) => (
              <tr key={source.name} className="border-t align-top">
                <td className="py-1.5 font-mono">{source.name}</td>
                <td className="py-1.5">
                  {source.skipped ? (
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <CircleSlash className="size-3.5" /> Off
                    </span>
                  ) : source.ok ? (
                    <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <CircleCheck className="size-3.5" /> OK
                    </span>
                  ) : (
                    <span className="flex items-start gap-1 text-destructive">
                      <CircleX className="mt-px size-3.5 shrink-0" /> <span className="break-all">{source.error}</span>
                    </span>
                  )}
                </td>
                <td className="tabular py-1.5 text-right font-mono">{source.skipped ? "" : count(source.changed_files)}</td>
                <td className="tabular py-1.5 text-right font-mono">{source.skipped ? "" : seconds(source.duration_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report.warnings.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-warning">
          {report.warnings.slice(0, 8).map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const LEVEL_TONE = { detail: "text-muted-foreground", info: "", warn: "text-warning", error: "text-destructive" } as const;

function LogPanel() {
  const [detail, setDetail] = useViewState("sync.log.detail", false);
  const events = useLog(detail);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "nearest" }), [events]);
  return (
    <Panel
      title="Log"
      icon={TerminalSquare}
      className="col-span-12"
      bodyClassName="p-0"
      actions={
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          File changes <Switch size="sm" checked={detail} onCheckedChange={setDetail} />
        </label>
      }
    >
      <div className="max-h-[22rem] min-h-40 overflow-auto px-4 pb-3 font-mono text-[11px] leading-5">
        {events.length === 0 && <p className="py-2 text-muted-foreground">No log entries in this session.</p>}
        {events.map((e, i) => (
          <div key={i} className={cn("flex gap-3", LEVEL_TONE[e.level])}>
            <span className="shrink-0 text-muted-foreground">{new Date(e.time).toLocaleTimeString()}</span>
            <span className="shrink-0 text-muted-foreground">[{e.scope}]</span>
            <span className="break-all whitespace-pre-wrap">{e.message}</span>
          </div>
        ))}
        <div ref={end} />
      </div>
    </Panel>
  );
}

function ToolsPanel() {
  const [tools, setTools] = useState<ToolStatus[]>();
  const [commands, setCommands] = useState<string[]>();
  const load = () => native.checkTools().then(setTools);
  useEffect(() => {
    load();
  }, []);
  const problems = useMemo(() => tools?.filter((t) => t.problem).length ?? 0, [tools]);
  return (
    <Panel
      title="External tools"
      icon={Wrench}
      note={tools ? (problems ? `${problems} need attention` : "All found") : undefined}
      className="col-span-12"
      actions={
        <>
          <Button size="xs" variant="ghost" onClick={() => native.dryRun().then(setCommands, (e) => setCommands([String(e)]))}>
            Show commands
          </Button>
          <Button size="xs" variant="ghost" onClick={load}>
            Check again
          </Button>
        </>
      }
    >
      <table className="w-full text-xs">
        <tbody>
          {tools?.map((t) => (
            <tr key={t.name} className="border-t first:border-t-0">
              <td className="w-20 py-1.5 font-mono">{t.name}</td>
              <td className="py-1.5 text-muted-foreground">{t.required_for}</td>
              <td className="py-1.5 font-mono">{t.path ?? "—"}</td>
              <td className="py-1.5 text-muted-foreground">{t.version}</td>
              <td className="py-1.5 text-warning">{t.problem}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {commands && (
        <pre className="mt-3 max-h-60 overflow-auto rounded-md bg-muted p-3 font-mono text-[11px] whitespace-pre-wrap">{commands.join("\n\n")}</pre>
      )}
    </Panel>
  );
}
