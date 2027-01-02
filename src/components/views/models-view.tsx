import { AreaChart as AreaIcon, Gauge } from "lucide-react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { groups, spendOf, sum, type Bucket, type Dataset, type Filters, type ModelRow } from "@/lib/aggregate";
import { bucketLabel, compact, count, money } from "@/lib/format";
import type { Update } from "@/lib/state";
import type { TimelinePoint } from "@/lib/types";
import { ModelIcon } from "@/components/provider-icon";
import { CacheHitChart } from "@/components/dashboard/cache-hit-chart";
import { StackTooltip } from "@/components/dashboard/chart-tooltip";
import { ModelLedger } from "@/components/dashboard/model-ledger";
import { Empty, Panel } from "@/components/dashboard/panel";
import { breakdownSeries, config, GrainToggle } from "@/components/dashboard/spend-chart";
import { TokenMix, TokenVolume } from "@/components/dashboard/token-panels";

export function ModelsView({
  ds,
  filters: f,
  rows,
  buckets,
  models,
  update,
}: {
  ds: Dataset;
  filters: Filters;
  rows: TimelinePoint[];
  buckets: Bucket[];
  models: ModelRow[];
  update: Update;
}) {
  return (
    <>
      <ModelShare ds={ds} filters={f} rows={rows} update={update} />
      <Efficiency ds={ds} filters={f} models={models} />
      <CacheHitChart ds={ds} filters={f} rows={rows} update={update} />
      <TokenMix filters={f} rows={rows} />
      <TokenVolume filters={f} buckets={buckets} update={update} />
      <ModelLedger ds={ds} filters={f} models={models} buckets={buckets} update={update} />
    </>
  );
}

/** Share of spend per model over time; shows shifts that spend bars hide. */
function ModelShare({ ds, filters: f, rows, update }: { ds: Dataset; filters: Filters; rows: TimelinePoint[]; update: Update }) {
  const spend = spendOf(f.cost);
  const series = breakdownSeries(rows, "model", ds, f.cost);
  const data = groups(rows, f, ds).map((b) => ({
    date: b.date,
    // Empty periods stay as gaps; a share of nothing is undefined.
    ...Object.fromEntries(series.map((s) => [s.key, b.rows.length ? Math.max(0, sum(b.rows.filter(s.match), spend)) : null])),
  }));
  return (
    <Panel
      title="Model share"
      icon={AreaIcon}
      note="Share of spend"
      className="col-span-12 xl:col-span-7"
      actions={<GrainToggle value={f.grain} onChange={(grain) => update({ grain })} />}
    >
      {data.length ? (
        <ChartContainer config={config(series)} className="aspect-auto min-h-64 w-full flex-1">
          <AreaChart data={data} stackOffset="expand" margin={{ left: 4, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
            <YAxis tickLine={false} axisLine={false} width={36} tickFormatter={(v) => `${Math.round(v * 100)}%`} />
            <ChartTooltip content={<StackTooltip series={series} format={money} title={(r) => bucketLabel(String(r.date), f.grain)} />} />
            {series.map((s) => (
              <Area
                  key={s.key}
                  dataKey={s.key}
                  stackId="m"
                  type="linear"
                  stroke={s.color}
                  fill={s.color}
                  fillOpacity={0.85}
                  isAnimationActive={false}
                  className="cursor-pointer"
                  onClick={() => update({ model: s.label })}
                />
            ))}
          </AreaChart>
        </ChartContainer>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}

/** Effective price per million tokens and per request, by model. */
function Efficiency({ ds, filters: f, models }: { ds: Dataset; filters: Filters; models: ModelRow[] }) {
  const requests = new Map(ds.usageDb.requestsByModel(f).map((t) => [t.model, t.requests]));
  const rows = models
    .filter((m) => m.tokens > 0 && m.spend > 0)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 12)
    .map((m) => ({ ...m, perM: (m.spend / m.tokens) * 1e6, requests: requests.get(m.model) ?? 0 }));
  const max = Math.max(1e-9, ...rows.map((r) => r.perM));
  return (
    <Panel title="Effective price" icon={Gauge} note="Per 1M tokens, cache included" className="col-span-12 xl:col-span-5" bodyClassName="p-0">
      <table className="w-full text-xs">
        <thead className="text-[10px] tracking-wider text-muted-foreground uppercase">
          <tr>
            <th className="px-4 py-2 text-left font-medium">Model</th>
            <th className="px-4 py-2 text-left font-medium">$ / 1M tokens</th>
            <th className="px-4 py-2 text-right font-medium">$ / request</th>
            <th className="px-4 py-2 text-right font-medium">Cache read</th>
          </tr>
        </thead>
        <tbody className="tabular font-mono">
          {rows.map((r) => (
            <tr key={r.model} className="border-t">
              <td className="max-w-44 truncate px-4 py-1.5">
                <span className="flex items-center gap-1.5">
                  <ModelIcon model={r.model} color={ds.modelColor(r.model)} className="size-3.5" />
                  <span className="truncate">{r.model}</span>
                </span>
              </td>
              <td className="px-4 py-1.5">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-24 overflow-hidden rounded-sm bg-muted">
                    <span className="block h-full" style={{ width: `${(r.perM / max) * 100}%`, background: ds.modelColor(r.model) }} />
                  </span>
                  {money(r.perM)}
                </span>
              </td>
              <td className="px-4 py-1.5 text-right" title={`${count(r.requests)} requests`}>
                {r.requests ? money(r.spend / r.requests) : "—"}
              </td>
              <td className="px-4 py-1.5 text-right">{r.cache.toFixed(1)}%</td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={4} className="py-8 text-center font-sans text-muted-foreground">
                No priced usage in this range
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="px-4 py-2 text-[11px] text-muted-foreground">Selected spend divided by all tokens, including cache reads. {compact(sum(rows, (r) => r.tokens))} tokens.</p>
    </Panel>
  );
}
