import type { Update } from "@/lib/state";
import { Coins, Layers } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { sum, tokenMix, type Bucket, type Filters } from "@/lib/aggregate";
import { TOKEN_COLORS, TOKEN_LABELS } from "@/lib/colors";
import { bucketLabel, compact, count, money } from "@/lib/format";
import { TOKEN_FIELDS, type TimelinePoint } from "@/lib/types";
import { StackTooltip } from "./chart-tooltip";
import { Empty, Legend, Panel, Swatch } from "./panel";
import { config, GrainToggle } from "./spend-chart";

const SERIES = TOKEN_FIELDS.map((f) => ({ key: f, label: TOKEN_LABELS[f], color: TOKEN_COLORS[f] }));

export function TokenMix({ filters: f, rows }: { filters: Filters; rows: TimelinePoint[] }) {
  const { totals, total, costs, inferred, partial } = tokenMix(rows, f.cost);
  const notes = [
    f.cost === "recorded" ? "Recorded costs." : f.cost === "estimated" ? "Estimated API costs." : "Recorded + estimated API costs.",
    inferred && "≈ Includes price-based splits that match recorded totals within $0.000001.",
    partial && "* Partial totals: unallocated costs have no category split; missing prices are excluded.",
    "Subscription fees are not included.",
  ].filter(Boolean);
  return (
    <Panel title="Token mix" icon={Coins} className="col-span-12 xl:col-span-4" footer={notes.join(" ")}>
      <div className="flex flex-col gap-3">
        <div className="flex items-baseline gap-1.5">
          <span className="tabular font-mono text-xl font-semibold">{count(total)}</span>
          <span className="text-xs text-muted-foreground">tokens</span>
        </div>
        <div className="flex h-3 gap-px overflow-hidden rounded-[3px] bg-muted">
          {TOKEN_FIELDS.map((k) => (
            <span
              key={k}
              title={`${TOKEN_LABELS[k]}: ${count(totals[k])}`}
              style={{ width: `${total ? (totals[k] / total) * 100 : 0}%`, background: TOKEN_COLORS[k] }}
            />
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="inset-table w-full text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="text-left font-medium">Category</th>
                <th className="text-right font-medium">Tokens</th>
                <th className="text-right font-medium">Share</th>
                <th className="text-right font-medium">Known cost</th>
              </tr>
            </thead>
            <tbody className="tabular">
              {TOKEN_FIELDS.map((k) => (
                <tr key={k} className="border-t">
                  <td className="font-sans">
                    <span className="flex items-center gap-1.5">
                      <Swatch className="size-2 shrink-0" color={TOKEN_COLORS[k]} />
                      {TOKEN_LABELS[k]}
                    </span>
                  </td>
                  <td className="text-right" title={count(totals[k])}>
                    {compact(totals[k])}
                  </td>
                  <td className="text-right text-muted-foreground">{total ? ((totals[k] / total) * 100).toFixed(1) : "0.0"}%</td>
                  <td className="text-right">
                    {inferred && "≈ "}
                    {money(costs[k])}
                    {partial && " *"}
                  </td>
                </tr>
              ))}
              {Math.abs(costs.unallocated) > 1e-9 && (
                <tr className="border-t">
                  <td className="font-sans text-muted-foreground">Unallocated</td>
                  <td />
                  <td />
                  <td className="text-right">{money(costs.unallocated)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  );
}

export function TokenVolume({
  filters: f,
  buckets,
  update,
}: {
  filters: Filters;
  buckets: Bucket[];
  update: Update;
}) {
  const data = buckets.map((b) => ({
    date: b.date,
    ...Object.fromEntries(TOKEN_FIELDS.map((k) => [k, sum(b.rows, (p) => p.tokens[k])])),
  }));
  return (
    <Panel
      title="Token volume"
      icon={Layers}
      className="col-span-12 xl:col-span-8"
      actions={<GrainToggle value={f.grain} onChange={(grain) => update({ grain })} />}
    >
      {data.length ? (
        <>
          <ChartContainer config={config(SERIES)} className="aspect-auto min-h-60 w-full flex-1">
            <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }} barCategoryGap="18%">
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
              <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={compact} />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.6 }}
                content={<StackTooltip series={SERIES} format={count} title={(r) => bucketLabel(String(r.date), f.grain)} />}
              />
              {SERIES.map((s, i) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  stackId="t"
                  fill={s.color}
                  stroke="var(--background)"
                  strokeWidth={1}
                  radius={i === SERIES.length - 1 ? [3, 3, 0, 0] : 0}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          </ChartContainer>
          <Legend items={SERIES} />
        </>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}
