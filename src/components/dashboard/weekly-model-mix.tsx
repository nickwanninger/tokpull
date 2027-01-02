import { ChartNoAxesCombined } from "lucide-react";
import { useMemo } from "react";
import { ProviderIcon } from "@/components/provider-icon";
import type { Dataset, Filters } from "@/lib/aggregate";
import { SEQ } from "@/lib/colors";
import { money, percent } from "@/lib/format";
import { Empty, Panel, Swatch } from "./panel";
import { WeekGrid, weekdayIndex, weekRows } from "./week-grid";

const GROUPS = [
  { label: "GPT", color: "var(--provider-openai)", provider: "openai" as const },
  { label: "Claude", color: "var(--provider-anthropic)", provider: "anthropic" as const },
  { label: "Other", color: "var(--provider-google)", provider: null },
] as const;

type Spend = [gpt: number, claude: number, other: number];

function modelGroup(model: string) {
  if (model.startsWith("gpt-")) return 0;
  if (model.startsWith("claude-")) return 1;
  return 2;
}

function blend(gpt: number, claude: number, other: number) {
  const total = gpt + claude + other;
  if (total === 0) return SEQ[0];
  const [blue, orange, green] = GROUPS.map(({ color }) => color);
  const gptAndClaude = gpt + claude;
  if (gptAndClaude === 0) return green;
  const base = gpt === 0 ? orange : claude === 0 ? blue
    : `color-mix(in oklch shorter hue, ${blue} ${percent(100 * gpt / gptAndClaude, 4)}, ${orange})`;
  // Keep one hue direction for green so small share changes do not switch arcs.
  return other === 0 ? base : `color-mix(in oklch increasing hue, ${green} ${percent(100 * other / total, 4)}, ${base})`;
}

function modelMixCell([gpt, claude, other]: Spend) {
  const shares = [gpt, claude, other].map((spend) => Math.max(0, spend));
  const total = shares[0] + shares[1] + shares[2];
  return {
    fill: blend(shares[0], shares[1], shares[2]),
    details: GROUPS.map(({ label, color }, index) => ({
      label,
      color,
      value: `${percent(total ? 100 * shares[index] / total : 0, 1)} · ${money(shares[index])}`,
    })),
  };
}

export function WeeklyModelMix({ ds, filters }: { ds: Dataset; filters: Filters }) {
  const rows = useMemo(() => {
    const grid = weekRows<Spend>(() => [0, 0, 0]);
    for (const { date, hour, model, spend } of ds.usageDb.hourlySpend(filters)) {
      const cell = grid[hour]?.[weekdayIndex(date)];
      if (cell) cell[modelGroup(model)] += spend;
    }
    return grid;
  }, [ds, filters]);
  const hasSpend = rows.some((days) => days.some((cell) => cell.some((spend) => spend > 0)));

  return (
    <Panel
      title="Model mix by hour"
      icon={ChartNoAxesCombined}
      note="Estimated spend share"
      className="col-span-12 md:col-span-6"
      footer={hasSpend ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex gap-3">
            {GROUPS.map(({ label, color, provider }) => (
              <span key={label} className="flex items-center gap-1.5">
                {provider ? <ProviderIcon provider={provider} className="size-3" /> : <Swatch color={color} />}
                {label}
              </span>
            ))}
          </div>
          <span>Daily spend split by hourly request count</span>
        </div>
      ) : undefined}
    >
      {hasSpend ? (
        <WeekGrid label="Model spend share by weekday and hour" rows={rows} cell={modelMixCell} />
      ) : (
        <Empty label="No spend with hourly requests in this range" />
      )}
    </Panel>
  );
}
