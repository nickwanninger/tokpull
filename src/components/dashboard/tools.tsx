import { Wrench } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useViewState } from "@/hooks/use-view-state";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Badge } from "@/components/ui/badge";
import { groups, seriesFor, sum, type Dataset, type Filters } from "@/lib/aggregate";
import { bucketLabel, count, percent } from "@/lib/format";
import type { Update } from "@/lib/state";
import { cn } from "@/lib/utils";
import { StackTooltip } from "./chart-tooltip";
import { Empty, Legend, Panel, Swatch } from "./panel";
import { config, GrainToggle } from "./spend-chart";

export function ToolsView({ ds, filters: f, update }: { ds: Dataset; filters: Filters; update: Update }) {
  const [focus, setFocus] = useViewState("tools.focus", "");
  const rows = ds.usageDb.tools(f);
  const byTool = new Map<string, { calls: number; success: number; failure: number; unknown: number }>();
  for (const r of rows) {
    const t = byTool.get(r.tool) ?? { calls: 0, success: 0, failure: 0, unknown: 0 };
    t.calls += r.calls;
    t.success += r.success;
    t.failure += r.failure;
    t.unknown += r.unknown;
    byTool.set(r.tool, t);
  }
  const ranked = [...byTool].sort((a, b) => b[1].calls - a[1].calls);
  // Tool colors follow all-time rank, so a filter never repaints a tool.
  const order = ds.usageDb.toolsByCalls();
  const slot = (t: string) => {
    const i = order.indexOf(t);
    return i >= 0 && i < 8 ? `var(--series-${i + 1})` : "var(--series-other)";
  };
  const chartRows = focus ? rows.filter((r) => r.tool === focus) : rows;
  const series = seriesFor(chartRows, (r) => r.tool, order, slot, 8);
  const data = groups(chartRows, f, ds).map((b) => ({
    date: b.date,
    ...Object.fromEntries(series.map((s) => [s.key, sum(b.rows.filter(s.match), (r) => r.calls)])),
  }));
  const calls = sum(rows, (r) => r.calls);
  const knownCalls = sum(rows, (r) => r.success + r.failure);
  return (
    <>
      <Panel
        title="Tool calls over time"
        icon={Wrench}
        note={focus ? `${focus} only` : "Top 8 tools"}
        className="col-span-12"
        actions={<GrainToggle value={f.grain} onChange={(grain) => update({ grain })} />}
        footer={`${count(calls)} calls · outcomes known for ${calls ? percent((knownCalls / calls) * 100) : "0%"} · a successful call does not prove that the task succeeded`}
      >
        {data.length ? (
          <>
            <ChartContainer config={config(series)} className="aspect-auto min-h-64 w-full flex-1">
              <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }} barCategoryGap="18%">
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d) => bucketLabel(d, f.grain)} />
                <YAxis tickLine={false} axisLine={false} width={44} />
                <ChartTooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={<StackTooltip series={series} format={count} title={(r) => bucketLabel(String(r.date), f.grain)} />} />
                {series.map((s, i) => (
                  <Bar key={s.key} dataKey={s.key} stackId="t" fill={s.color} stroke="var(--background)" strokeWidth={1} radius={i === series.length - 1 ? [3, 3, 0, 0] : 0} isAnimationActive={false} />
                ))}
              </BarChart>
            </ChartContainer>
            <Legend items={series} onSelect={(k) => setFocus(series.find((s) => s.key === k && k !== "other")?.label ?? "")} />
          </>
        ) : (
          <Empty />
        )}
      </Panel>
      <Panel title="Tools" icon={Wrench} note={`${ranked.length} tools · click a row to isolate it`} className="col-span-12" bodyClassName="p-0">
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background text-[10px] tracking-wider text-muted-foreground uppercase shadow-[0_1px_0_var(--border)]">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Tool</th>
                <th className="px-4 py-2 text-right font-medium">Calls</th>
                <th className="px-4 py-2 text-right font-medium">Share</th>
                <th className="px-4 py-2 text-right font-medium">Success</th>
                <th className="px-4 py-2 text-right font-medium">Failure</th>
                <th className="px-4 py-2 text-right font-medium">Unknown</th>
                <th className="px-4 py-2 text-left font-medium">Outcomes</th>
                <th className="px-4 py-2 text-right font-medium" title="Success share of calls with a known outcome">
                  Success rate
                </th>
              </tr>
            </thead>
            <tbody className="tabular font-mono">
              {ranked.map(([tool, t]) => {
                const known = t.success + t.failure;
                return (
                  <tr
                    key={tool}
                    onClick={() => setFocus(focus === tool ? "" : tool)}
                    className={cn("cursor-pointer border-t hover:bg-muted/60", focus === tool && "bg-muted")}
                  >
                    <td className="px-4 py-1.5">
                      <span className="flex items-center gap-2">
                        <Swatch color={slot(tool)} />
                        {tool}
                      </span>
                    </td>
                    <td className="px-4 py-1.5 text-right">{count(t.calls)}</td>
                    <td className="px-4 py-1.5 text-right text-muted-foreground">{percent((t.calls / calls) * 100)}</td>
                    <td className="px-4 py-1.5 text-right">{count(t.success)}</td>
                    <td className="px-4 py-1.5 text-right">{count(t.failure)}</td>
                    <td className="px-4 py-1.5 text-right text-muted-foreground">{count(t.unknown)}</td>
                    <td className="px-4 py-1.5">
                      <span className="flex h-2 w-32 gap-px overflow-hidden rounded-sm bg-muted">
                        <span style={{ width: `${(t.success / t.calls) * 100}%`, background: "var(--good)" }} />
                        <span style={{ width: `${(t.failure / t.calls) * 100}%`, background: "var(--destructive)" }} />
                      </span>
                    </td>
                    <td className="px-4 py-1.5 text-right">
                      {known ? (
                        percent((t.success / known) * 100)
                      ) : (
                        <Badge variant="outline" className="text-[10px] text-muted-foreground">
                          No outcomes
                        </Badge>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
