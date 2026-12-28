import { Clock } from "lucide-react";
import { useMemo } from "react";
import type { Dataset, Filters } from "@/lib/aggregate";
import { quantizer } from "@/lib/colors";
import { count } from "@/lib/format";
import { Empty, Panel } from "./panel";
import { hourLabel, WeekGrid, weekdayIndex, weekRows } from "./week-grid";

export function WeeklyActivity({ ds, filters }: { ds: Dataset; filters: Filters }) {
  const requests = useMemo(() => {
    const grid = weekRows(() => 0);
    for (const row of ds.usageDb.activity(filters)) {
      if (!row.date) continue;
      grid[row.hour][weekdayIndex(row.date)] += row.requests;
    }
    return grid;
  }, [ds, filters]);
  const hourTotals = requests.map((days) => days.reduce((sum, value) => sum + value, 0));
  const total = hourTotals.reduce((sum, value) => sum + value, 0);
  const busiest = hourTotals.indexOf(Math.max(...hourTotals));
  const weekend = requests.reduce((sum, days) => sum + days[5] + days[6], 0);
  const color = quantizer(requests.flat());

  return (
    <Panel
      title="When you work"
      icon={Clock}
      note={`Requests by hour · ${ds.summary.timezone ?? "local"}`}
      className="col-span-12 md:col-span-6"
      footer={total ? `Busiest hour ${hourLabel(busiest)} · ${((weekend / total) * 100).toFixed(1)}% on weekends · ${count(total)} requests` : undefined}
    >
      {total > 0 ? (
        <WeekGrid label="Requests by weekday and hour" rows={requests} cell={(value) => {
          const fill = color(value);
          return { fill, details: [{ label: "Requests", value: count(value), color: fill }] };
        }} />
      ) : (
        <Empty label={ds.hasActivity ? "No requests in this range" : "This summary has no hourly data"} />
      )}
    </Panel>
  );
}
