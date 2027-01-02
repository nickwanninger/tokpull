import { DatabaseZap } from "lucide-react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ModelIcon } from "@/components/provider-icon";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { cacheHitBuckets, cacheHitRates, type Dataset, type Filters } from "@/lib/aggregate";
import { OTHER, rankColor } from "@/lib/colors";
import { percent } from "@/lib/format";
import type { Update } from "@/lib/state";
import type { TimelinePoint } from "@/lib/types";
import { StackTooltip } from "./chart-tooltip";
import { Empty, Panel } from "./panel";
import { config } from "./spend-chart";

const shortDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const shortHour = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", hour: "numeric" });
const fullHour = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric" });

export function CacheHitChart({ ds, filters, rows, update }: {
  ds: Dataset;
  filters: Filters;
  rows: TimelinePoint[];
  update: Update;
}) {
  const { buckets, hoursPerPoint } = cacheHitBuckets(rows, filters, ds, () => ds.usageDb.hourlyCacheUsage(filters));
  const { periods, overall } = cacheHitRates(buckets);
  const present = new Set<string>();
  let lowest = 100;
  for (const { rates } of periods) {
    for (const [model, rate] of rates) {
      present.add(model);
      lowest = Math.min(lowest, rate);
    }
  }

  const ranked = [...new Set([...ds.rankedModels, ...ds.models])];
  const series = ranked
    .map((label, rank) => {
      const assigned = ds.modelColor(label);
      const color = assigned === OTHER ? rankColor(rank) : assigned;
      return {
        key: `s${rank}`,
        label,
        color,
        icon: <ModelIcon model={label} color={color} tint className="size-3.5" />,
      };
    })
    .filter(({ label }) => present.has(label));
  const data = periods.map(({ date, rates }, index) => ({
    date,
    end: buckets[index].end,
    ...Object.fromEntries(series.map(({ key, label }) => [key, rates.get(label) ?? null])),
  }));

  const step = lowest >= 90 ? 5 : lowest >= 60 ? 10 : 25;
  const floor = Math.min(100 - 2 * step, Math.floor(lowest / step) * step);
  const ticks = Array.from({ length: (100 - floor) / step + 1 }, (_, i) => floor + i * step);
  const hourly = hoursPerPoint < 24;
  const spansYears = buckets[0]?.date.slice(0, 4) !== buckets.at(-1)?.end.slice(0, 4);
  const axisFormat = hourly ? shortHour : spansYears ? fullDate : shortDate;
  const tooltipFormat = hourly ? fullHour : fullDate;
  const dateLabel = (date: string) => axisFormat.format(new Date(date));
  const periodLabel = hourly ? `${hoursPerPoint}-hour points · Timestamped usage` : `${hoursPerPoint / 24}-day points`;
  const tooltipTitle = (row: Record<string, unknown>) =>
    tooltipFormat.formatRange(new Date(String(row.date)), new Date(String(row.end)));

  return (
    <Panel
      title="Cache hit rate"
      icon={DatabaseZap}
      note={overall === null ? undefined : `${percent(overall)} of prompt tokens read from cache · ${periodLabel}`}
      className="col-span-12"
    >
      {series.length ? (
        <ChartContainer config={config(series)} className="aspect-auto min-h-56 w-full flex-1">
          <LineChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={dateLabel} />
            <YAxis domain={[floor, 100]} ticks={ticks} tickLine={false} axisLine={false} width={44} tickFormatter={(rate) => percent(rate, 0)} />
            <ChartTooltip
              content={<StackTooltip series={series} format={percent} title={tooltipTitle} total={false} showZero />}
            />
            {series.map(({ key, color, label }) => (
              <Line
                key={key}
                dataKey={key}
                type="linear"
                stroke={color}
                strokeWidth={1.5}
                className="cursor-pointer"
                onClick={() => update({ model: label })}
                activeDot={{ cursor: "pointer", onClick: () => update({ model: label }) }}
                dot={{ r: 2.5, fill: color, strokeWidth: 0 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty label="No dated prompt tokens in this range" />
      )}
    </Panel>
  );
}
