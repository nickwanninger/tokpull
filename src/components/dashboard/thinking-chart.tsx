import { Brain } from "lucide-react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { groups, sum, type Dataset, type Filters } from "@/lib/aggregate";
import { LEVEL_COLORS, LEVELS } from "@/lib/colors";
import { bucketLabel, count } from "@/lib/format";
import type { Update } from "@/lib/state";
import { StackTooltip } from "./chart-tooltip";
import { Empty, Legend, Panel } from "./panel";
import { config, GrainToggle } from "./spend-chart";

/** Share of requests per thinking level. Levels are not equal compute across providers. */
export function ThinkingChart({ ds, filters: f, update, className = "col-span-12 xl:col-span-6" }: { ds: Dataset; filters: Filters; update: Update; className?: string }) {
  const rows = ds.usageDb.thinking(f);
  const present = LEVELS.filter((l) => rows.some((r) => r.level === l));
  const series = present.map((l) => ({ key: l, label: l, color: LEVEL_COLORS[l] }));
  const buckets = groups(rows, f, ds);
  // Empty periods stay as gaps; a share of nothing is undefined.
  const data = buckets.map((b) => ({
    date: b.date,
    ...Object.fromEntries(present.map((l) => [l, b.rows.length ? sum(b.rows.filter((r) => r.level === l), (r) => r.requests) : null])),
  }));
  const total = sum(rows, (r) => r.requests);
  const known = total - sum(rows.filter((r) => r.level === "unknown"), (r) => r.requests);
  return (
    <Panel
      title="Thinking level"
      icon={Brain}
      note="Share of requests"
      className={className}
      actions={<GrainToggle value={f.grain} onChange={(grain) => update({ grain })} />}
      footer={total ? `${count(total)} requests · ${((known / total) * 100).toFixed(0)}% with a known level` : undefined}
    >
      {data.length ? (
        <>
          <ChartContainer config={config(series)} className="aspect-auto min-h-56 w-full flex-1">
            <AreaChart data={data} stackOffset="expand" margin={{ left: 4, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
              <YAxis tickLine={false} axisLine={false} width={36} tickFormatter={(v) => `${Math.round(v * 100)}%`} />
              <ChartTooltip content={<StackTooltip series={series} format={count} title={(r) => bucketLabel(String(r.date), f.grain)} />} />
              {series.map((s) => (
                <Area key={s.key} dataKey={s.key} stackId="t" type="linear" stroke={s.color} fill={s.color} fillOpacity={0.85} isAnimationActive={false} />
              ))}
            </AreaChart>
          </ChartContainer>
          <Legend items={series} />
        </>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}
