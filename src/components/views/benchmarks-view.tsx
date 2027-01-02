import { LineChart as LineIcon, RefreshCw, Table2, Trophy } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CreatorIcon, ModelIcon } from "@/components/provider-icon";
import { Empty, Panel } from "@/components/dashboard/panel";
import { GrainToggle } from "@/components/dashboard/spend-chart";
import { groups, rangeOf, spendOf, sum, type Dataset, type Filters } from "@/lib/aggregate";
import {
  cheaperAlternative,
  effortLabel,
  familyIndex,
  frontier,
  place,
  REASON_LABELS,
  weighted,
  type Placement,
  type Reason,
} from "@/lib/benchmarks";
import { labColor, LEVEL_COLORS, LEVELS, OTHER } from "@/lib/colors";
import { bucketLabel, money, percent } from "@/lib/format";
import { native, type AppInfo } from "@/lib/native";
import type { Update } from "@/lib/state";
import type { BenchmarkModel, Benchmarks, ModelSpendPoint, ThinkingPoint } from "@/lib/types";
import { PricePerformance } from "./price-performance";

function spendByModel(rows: ModelSpendPoint[], spend: (p: ModelSpendPoint) => number) {
  const out = new Map<string, number>();
  for (const p of rows) out.set(p.model, (out.get(p.model) ?? 0) + spend(p));
  for (const [k, v] of out) if (v <= 0) out.delete(k);
  return out;
}

const variantLabel = (m: BenchmarkModel) => [m.family_name, effortLabel(m.effort)].filter(Boolean).join(" · ");

export function BenchmarksView({ ds, filters: f, update, info }: { ds: Dataset; filters: Filters; update: Update; info?: AppInfo }) {
  const [submitting, setSubmitting] = useState(false);
  const [requestError, setRequestError] = useState("");
  const bench = ds.summary.benchmarks;
  const report = info?.status.last_report;
  const offline = info?.config.sync.offline;
  const reloading = submitting || info?.status.mode === "reload_benchmarks";
  const reloadError = requestError || (!info?.status.running && report?.mode === "reload_benchmarks"
    ? report.error || report.warnings.find((warning) => warning.startsWith("[benchmarks] "))?.slice("[benchmarks] ".length)
    : undefined);
  const actions = info && (
    <>
      {offline && <span className="text-xs text-muted-foreground">Offline mode</span>}
      <Button size="sm" variant="outline" disabled={offline || submitting || info.status.running} onClick={async () => {
        setSubmitting(true);
        setRequestError("");
        try {
          await native.syncNow("reload_benchmarks");
        } catch (error) {
          setRequestError(String(error));
        } finally {
          setSubmitting(false);
        }
      }}>
        <RefreshCw />
        {reloading ? "Reloading benchmarks…" : "Reload benchmarks"}
      </Button>
    </>
  );
  const notice = reloadError && <p role="alert" className="px-4 py-2 text-xs text-destructive">{reloadError}</p>;
  if (!bench?.models.length || !bench.indices.length) return <Missing bench={bench} actions={actions} notice={notice} />;
  const index = bench.indices.some((i) => i.id === f.index) ? f.index : bench.indices[0].id;
  return <Loaded ds={ds} filters={f} update={update} bench={bench} index={index} actions={actions} notice={notice} />;
}

function Missing({ bench, actions, notice }: { bench?: Benchmarks; actions?: ReactNode; notice?: ReactNode }) {
  return (
    <Panel title="Benchmarks" icon={Trophy} actions={actions} className="shrink-0">
      {notice}
      <div className="flex min-h-48 flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
        <p>No Artificial Analysis scores in this summary{bench ? ` (status: ${bench.status})` : ""}.</p>
        <p>
          Add your Artificial Analysis API key in Settings, then {actions ? "reload benchmarks" : "run a sync"}.
        </p>
        {!notice && bench?.warnings.map((w) => <p key={w}>{w}</p>)}
      </div>
    </Panel>
  );
}

function Loaded({
  ds,
  filters: f,
  update,
  bench,
  index,
  actions,
  notice,
}: {
  ds: Dataset;
  filters: Filters;
  update: Update;
  bench: Benchmarks;
  index: string;
  actions?: ReactNode;
  notice?: ReactNode;
}) {
  const { from, to, host, harness, model, undated } = f;
  const releaseCutoff = from || to ? rangeOf(f, ds).end : "";
  const { rows, thinking } = useMemo(() => {
    const scope = { from, to, host, harness, model, undated };
    return { rows: ds.usageDb.modelSpend(scope), thinking: ds.usageDb.thinking(scope) };
  }, [ds, from, to, host, harness, model, undated]);
  const tables = useRef<HTMLDivElement>(null);
  const usageFamilies = useMemo(() => {
    const ids = new Set<string>();
    for (const points of [rows, thinking]) {
      for (const { model } of points) {
        const family = bench.matches[model];
        if (family) ids.add(family);
      }
    }
    return ids;
  }, [bench.matches, rows, thinking]);
  const families = useMemo(() => familyIndex(bench, index), [bench, index]);
  const spend = useMemo(() => spendByModel(rows, spendOf(f.cost)), [rows, f.cost]);
  const placements = useMemo(() => place(spend, thinking, bench, families), [spend, thinking, bench, families]);
  const front = useMemo(() => frontier(bench.models, index), [bench, index]);
  const label = bench.indices.find((i) => i.id === index)!.label;
  const fetched = bench.fetched_at ? new Date(bench.fetched_at * 1000).toLocaleDateString() : "unknown date";
  const version = index === "intelligence" && bench.intelligence_index_version ? ` v${bench.intelligence_index_version}` : "";

  const picker = (
    <Select value={index} onValueChange={(v) => update({ index: v })}>
      <SelectTrigger size="sm" className="h-7 w-44 text-xs" aria-label="Benchmark index">
        <Trophy className="size-3.5" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {bench.indices.map((i) => (
          <SelectItem key={i.id} value={i.id} disabled={!bench.models.some((m) => m.scores[i.id] !== undefined)}>
            {i.label}
            {i.id === "intelligence" && bench.intelligence_index_version ? ` v${bench.intelligence_index_version}` : ""}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const source = (
    <>
      {label}{version} data from {fetched} ({bench.status}).{" "}
      <a href={bench.source} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        Artificial Analysis
      </a>.
    </>
  );
  return (
    <>
      {notice}
      <PricePerformance bench={bench} index={index} label={label} placements={placements} usageFamilies={usageFamilies} releaseCutoff={releaseCutoff} picker={picker} source={source} actions={actions} onShowTables={() => {
        tables.current?.scrollIntoView({ block: "start" });
        tables.current?.focus({ preventScroll: true });
      }} />
      <div ref={tables} tabIndex={-1} className="grid shrink-0 grid-cols-12 gap-px border-y bg-border">
        <UsedModels ds={ds} index={index} placements={placements} front={front} thinking={thinking} />
        <ScoreOverTime ds={ds} filters={f} rows={rows} thinking={thinking} bench={bench} families={families} index={index} label={label} update={update} />
      </div>
    </>
  );
}

/** Each model you used: effort mix, AA score, and a cheaper frontier option. */
function UsedModels({
  ds,
  index,
  placements,
  front,
  thinking,
}: {
  ds: Dataset;
  index: string;
  placements: Placement[];
  front: BenchmarkModel[];
  thinking: ThinkingPoint[];
}) {
  const byModel = new Map<string, Placement[]>();
  for (const p of placements) (byModel.get(p.model) ?? byModel.set(p.model, []).get(p.model)!).push(p);
  const rows = [...byModel]
    .map(([model, parts]) => {
      const spend = sum(parts, (p) => p.spend);
      const w = weighted(parts, index);
      const reasons = new Map<Reason, number>();
      for (const p of parts) reasons.set(p.reason, (reasons.get(p.reason) ?? 0) + p.spend);
      const alt = w.score !== null && w.cost !== null ? cheaperAlternative(front, index, w.score, w.cost) : undefined;
      return { model, parts, spend, score: w.score, cost: w.cost, reasons, alt };
    })
    .sort((a, b) => b.spend - a.spend);
  const levels = new Map<string, Map<string, number>>();
  for (const t of thinking) {
    const m = levels.get(t.model) ?? levels.set(t.model, new Map()).get(t.model)!;
    m.set(t.level, (m.get(t.level) ?? 0) + t.requests);
  }
  const levelOrder = (l: string) => (LEVELS.indexOf(l as (typeof LEVELS)[number]) + 1 || 99);
  return (
    <Panel title="Models you used" icon={Table2} note="Spend-weighted over the effort levels you used" className="col-span-12 xl:col-span-7" bodyClassName="p-0">
      <div className="max-h-[420px] overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-background text-[10px] tracking-wider text-muted-foreground uppercase">
            <tr>
              <th className="px-4 py-2 text-left font-medium">Model</th>
              <th className="px-3 py-2 text-right font-medium">Spend</th>
              <th className="px-3 py-2 text-left font-medium">Effort (requests)</th>
              <th className="px-3 py-2 text-right font-medium">Score</th>
              <th className="px-3 py-2 text-right font-medium">AA $/task</th>
              <th className="px-4 py-2 text-left font-medium">Cheaper on frontier</th>
            </tr>
          </thead>
          <tbody className="tabular font-mono">
            {rows.map((r) => {
              const mix = [...(levels.get(r.model) ?? [])].sort((a, b) => levelOrder(a[0]) - levelOrder(b[0]));
              const requests = sum(mix, ([, n]) => n);
              const missing = [...r.reasons].filter(([k, v]) => k !== "placed" && v > 0);
              return (
                <tr key={r.model} className="border-t align-top">
                  <td className="max-w-48 px-4 py-1.5">
                    <span className="flex items-center gap-1.5">
                      <ModelIcon model={r.model} color={ds.modelColor(r.model)} className="size-3.5" />
                      <span className="truncate">{r.model}</span>
                    </span>
                    {missing.map(([k, v]) => (
                      <div key={k} className="pl-4 font-sans text-[10.5px] text-muted-foreground" title={REASON_LABELS[k as Exclude<Reason, "placed">]}>
                        {money(v)}: {REASON_LABELS[k as Exclude<Reason, "placed">]}
                      </div>
                    ))}
                  </td>
                  <td className="px-3 py-1.5 text-right">{money(r.spend)}</td>
                  <td className="px-3 py-1.5">
                    {requests ? (
                      <span className="flex h-2 w-28 gap-px overflow-hidden rounded-sm" title={mix.map(([l, n]) => `${l}: ${percent((n / requests) * 100, 0)}`).join("\n")}>
                        {mix.map(([l, n]) => (
                          <span key={l} style={{ width: `${(n / requests) * 100}%`, background: LEVEL_COLORS[l] ?? OTHER }} />
                        ))}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right">{r.score === null ? "—" : r.score.toFixed(1)}</td>
                  <td className="px-3 py-1.5 text-right">{r.cost === null ? "—" : money(r.cost)}</td>
                  <td className="max-w-56 px-4 py-1.5 font-sans">
                    {r.alt ? (
                      <span title={`${r.alt.name}: score ${r.alt.scores[index].toFixed(1)}, ${money(r.alt.cost_per_task)} per task`}>
                        <span className="flex items-center gap-1.5">
                          <CreatorIcon creator={r.alt.creator} color={labColor(r.alt.creator)} className="size-3.5" />
                          <span className="truncate">{variantLabel(r.alt)}</span>
                        </span>
                        <span className="text-muted-foreground">
                          {r.alt.scores[index].toFixed(1)} at {money(r.alt.cost_per_task)} (−{percent((1 - r.alt.cost_per_task! / r.cost!) * 100, 0)})
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">{r.score === null ? "—" : "None"}</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={6} className="py-8 text-center font-sans text-muted-foreground">
                  No spend in this range
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="px-4 py-2 text-[11px] text-muted-foreground">
        "Cheaper on frontier" is the cheapest Pareto variant with an equal or higher score than your weighted score, by AA cost per task. AA tasks are not
        your tasks.
      </p>
    </Panel>
  );
}

/** Spend-weighted score of the models you used, per period. */
function ScoreOverTime({
  ds,
  filters: f,
  rows,
  thinking,
  bench,
  families,
  index,
  label,
  update,
}: {
  ds: Dataset;
  filters: Filters;
  rows: ModelSpendPoint[];
  thinking: ThinkingPoint[];
  bench: Benchmarks;
  families: ReturnType<typeof familyIndex>;
  index: string;
  label: string;
  update: Update;
}) {
  const spend = spendOf(f.cost);
  const thinkingBuckets = new Map(groups(thinking, f, ds).map((b) => [b.date, b.rows]));
  const data = groups(rows, f, ds).map((b) => {
    const parts = place(spendByModel(b.rows, spend), thinkingBuckets.get(b.date) ?? [], bench, families);
    const w = weighted(parts, index);
    const total = sum(parts, (p) => p.spend);
    return { date: b.date, score: w.score, coverage: total ? w.spend / total : null, placed: w.spend, total };
  });
  return (
    <Panel
      title="Score over time"
      icon={LineIcon}
      note={`Spend-weighted ${label}`}
      className="col-span-12 xl:col-span-5"
      actions={<GrainToggle value={f.grain} onChange={(grain) => update({ grain })} />}
      footer="Periods without scored spend show gaps. The tooltip shows the share of spend with a score."
    >
      {data.some((d) => d.score !== null) ? (
        <ChartContainer config={{ score: { label, color: "var(--series-1)" } }} className="aspect-auto min-h-64 w-full flex-1">
          <LineChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
            <YAxis tickLine={false} axisLine={false} width={32} domain={[0, "auto"]} />
            <ChartTooltip
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as (typeof data)[number] | undefined;
                if (!active || !r) return null;
                return (
                  <div className="min-w-44 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-lg">
                    <div className="mb-1 font-medium">{bucketLabel(r.date, f.grain)}</div>
                    <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
                      <span className="text-muted-foreground">Score</span>
                      <span className="tabular font-mono">{r.score === null ? "—" : r.score.toFixed(1)}</span>
                      <span className="text-muted-foreground">Spend with a score</span>
                      <span className="tabular font-mono">
                        {money(r.placed)} of {money(r.total)}
                        {r.coverage !== null ? ` (${percent(r.coverage * 100, 0)})` : ""}
                      </span>
                    </div>
                  </div>
                );
              }}
            />
            <Line dataKey="score" stroke="var(--color-score)" strokeWidth={2} dot={{ r: 2.5 }} connectNulls={false} isAnimationActive={false} />
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty label="No spend with a score in this range" />
      )}
    </Panel>
  );
}
