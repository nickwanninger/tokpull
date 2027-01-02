import { History, ScatterChart as ScatterIcon, Search } from "lucide-react";
import { useMemo } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { CartesianGrid, Scatter, ScatterChart, XAxis, YAxis, ZAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import { spendOf, sum, type Dataset, type Filters } from "@/lib/aggregate";
import { compact, count, money, tickMoney } from "@/lib/format";
import { normalizePath } from "@/lib/projects";
import { sessionCostBins, type SessionCostBin } from "@/lib/session-costs";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { Empty, Legend, Panel } from "@/components/dashboard/panel";
import { SessionCostChart } from "@/components/sessions/session-cost-chart";
import { duration, formatDuration, SessionTable } from "@/components/sessions/session-table";
import { openSession } from "@/lib/state";

export function SessionsView({ ds, filters: f }: { ds: Dataset; filters: Filters }) {
  const [query, setQuery] = useViewState("sessions.query", "");
  const [costRange, setCostRange] = useViewState<SessionCostBin["id"] | undefined>("sessions.costRange", undefined);
  const sessions = useMemo(() => ds.usageDb.sessions(f), [ds, f]);
  const costBins = useMemo(() => sessionCostBins(sessions, f.cost), [sessions, f.cost]);
  const selectedBin = costBins.find((bin) => bin.id === costRange && bin.sessions.length);
  const tableSessions = selectedBin?.sessions ?? sessions;
  const spend = spendOf(f.cost);
  const harnesses = ds.harnesses.filter((h) => sessions.some((s) => s.harness === h));
  const points = sessions
    .map((s) => ({ s, minutes: (duration(s) ?? 0) / 60000, spend: spend(s), requests: s.requests }))
    .filter((p) => p.minutes > 0 && p.spend > 0);
  const durations = sessions.map(duration).filter((d): d is number => d !== null && d > 0).sort((a, b) => a - b);
  const median = durations[Math.floor(durations.length / 2)] ?? null;
  const total = sum(sessions, spend);
  const top = [...sessions].sort((a, b) => spend(b) - spend(a));
  const top10 = sum(top.slice(0, Math.ceil(sessions.length / 10)), spend);
  return (
    <>
      <Panel
        title="Session cost vs. length"
        icon={ScatterIcon}
        note="Log scales · dot size shows requests"
        className="col-span-12 xl:col-span-8"
        footer={`${count(points.length)} sessions with a length and a cost. Length runs from the first to the last record.`}
      >
        {points.length ? (
          <>
            <ChartContainer config={{}} className="aspect-auto min-h-80 w-full flex-1">
              <ScatterChart margin={{ left: 4, right: 12, top: 8 }}>
                <CartesianGrid stroke="var(--grid)" />
                <XAxis dataKey="minutes" type="number" scale="log" domain={["auto", "auto"]} tickLine={false} axisLine={false} tickFormatter={(m) => formatDuration(m * 60000)} name="Length" />
                <YAxis dataKey="spend" type="number" scale="log" domain={["auto", "auto"]} tickLine={false} axisLine={false} width={56} tickFormatter={tickMoney} name="Spend" />
                <ZAxis dataKey="requests" range={[12, 160]} />
                <ChartTooltip
                  cursor={false}
                  content={({ active, payload }) => {
                    const p = active && payload?.[0]?.payload;
                    return p ? (
                      <div className="max-w-80 rounded-md border bg-popover px-2.5 py-2 text-xs shadow-lg">
                        <div className="mb-1 truncate font-mono font-medium">{normalizePath(p.s.cwd)}</div>
                        <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
                          <span>{p.s.host} ·</span>
                          <HarnessIcon harness={p.s.harness} color={ds.harnessColor(p.s.harness)} className="size-3" />
                          <span>{p.s.harness}</span>
                          {p.s.models.length > 0 && (
                            <>
                              <span>·</span>
                              <ModelIcon model={p.s.models[0]} color={ds.modelColor(p.s.models[0])} className="size-3" fallback={false} />
                              <span>{p.s.models.join(", ")}</span>
                            </>
                          )}
                        </div>
                        <div className="mt-1 grid grid-cols-2 gap-x-4 font-mono">
                          <span>{money(p.spend)}</span>
                          <span>{formatDuration(duration(p.s))}</span>
                          <span>{count(p.requests)} req.</span>
                          <span>{compact(p.s.tokens.total)} tok.</span>
                        </div>
                      </div>
                    ) : null;
                  }}
                />
                {harnesses.map((h) => (
                  <Scatter key={h} data={points.filter((p) => p.s.harness === h)} fill={ds.harnessColor(h)} fillOpacity={0.7} isAnimationActive={false} />
                ))}
              </ScatterChart>
            </ChartContainer>
            <Legend items={harnesses.map((h) => ({
              key: h,
              label: h,
              color: ds.harnessColor(h),
              icon: <HarnessIcon harness={h} color={ds.harnessColor(h)} className="size-3.5" />,
            }))} />
          </>
        ) : (
          <Empty label={ds.sessionCount ? "No sessions in this range" : "This summary has no session data"} />
        )}
      </Panel>
      <Panel title="Session stats" icon={History} className="col-span-12 xl:col-span-4">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border text-xs">
          {[
            ["Sessions", count(sessions.length)],
            ["Spend", money(total)],
            ["Median length", formatDuration(median)],
            ["Mean spend", money(sessions.length ? total / sessions.length : 0)],
            ["Top 10% share", total ? `${((top10 / total) * 100).toFixed(1)}%` : "—"],
            ["Requests", count(sum(sessions, (s) => s.requests))],
            ["Tool calls", count(sum(sessions, (s) => s.tool_calls))],
            ["Folders", count(new Set(sessions.map((s) => s.host + normalizePath(s.cwd))).size)],
          ].map(([k, v]) => (
            <div key={k} className="bg-background px-3 py-2.5">
              <dt className="text-[10px] tracking-wider text-muted-foreground uppercase">{k}</dt>
              <dd className="tabular mt-0.5 font-mono text-base font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3 text-[10px] tracking-wider text-muted-foreground uppercase">Most expensive</div>
        <ol className="mt-1 flex flex-col gap-1 text-xs">
          {top.slice(0, 6).map((s) => (
            <li key={s.harness + s.id}>
              <button type="button" onClick={() => openSession(s)} className="grid w-full grid-cols-[1fr_auto] gap-2 rounded text-left hover:bg-muted/60">
                <span className="truncate font-mono" title={s.cwd ?? ""}>
                  {normalizePath(s.cwd)}
                </span>
                <span className="tabular font-mono">{money(spend(s))}</span>
              </button>
            </li>
          ))}
        </ol>
      </Panel>
      <SessionCostChart
        bins={costBins}
        selected={selectedBin?.id}
        onSelect={(id) => setCostRange(selectedBin?.id === id ? undefined : id)}
      />
      <Panel
        title="Sessions"
        icon={History}
        note={<span aria-live="polite">{count(tableSessions.length)} sessions{selectedBin ? ` · ${selectedBin.label}` : ""}</span>}
        className="col-span-12"
        bodyClassName="p-0"
        actions={
          <>
            {selectedBin && (
              <button type="button" onClick={() => setCostRange(undefined)} className="px-2 text-xs text-muted-foreground hover:text-foreground">
                Clear cost filter
              </button>
            )}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Folder, branch, model, or ID" className="h-7 w-64 pl-7 text-xs" />
            </div>
          </>
        }
      >
        <SessionTable ds={ds} sessions={tableSessions} mode={f.cost} query={query} onOpen={openSession} />
      </Panel>
    </>
  );
}
