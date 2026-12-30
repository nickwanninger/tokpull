import { ArrowDownRight, ArrowUpRight, TriangleAlert } from "lucide-react";
import { COST_LABELS, previousRange, sessionCount, spendOf, sum, tokenSum, type Dataset, type Filters } from "@/lib/aggregate";
import { count, money } from "@/lib/format";
import type { TimelinePoint } from "@/lib/types";

function Delta({ cur, prev, label }: { cur: number; prev: number; label: string }) {
  if (!prev) return null;
  const change = (cur - prev) / Math.abs(prev);
  if (!Number.isFinite(change)) return null;
  const up = change > 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-foreground" title={`vs ${label}`}>
      <Icon className="size-3" />
      <span className="tabular">{Math.abs(change * 100).toFixed(0)}%</span>
    </span>
  );
}

function Tile({
  label,
  value,
  foot,
  delta,
  badge,
}: {
  label: string;
  value: string;
  foot: React.ReactNode;
  delta?: React.ReactNode;
  badge?: string;
}) {
  const [whole, fraction] = value.split(".");
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3 py-2">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {label}
        {badge && (
          <span className="inline-flex items-center gap-1 rounded-sm bg-warning-surface px-1 py-px text-[10px] tracking-normal text-warning normal-case">
            <TriangleAlert className="size-3" />
            {badge}
          </span>
        )}
      </div>
      <div title={value} className="tabular truncate text-[22px] font-medium tracking-tight">
        {whole}{fraction && <span className="text-muted-foreground">.{fraction}</span>}
      </div>
      <div className="flex items-center justify-between gap-2 truncate text-[11px] text-muted-foreground">
        <span className="truncate">{foot}</span>
        {delta}
      </div>
    </div>
  );
}

export function MetricStrip({ ds, filters: f, rows }: { ds: Dataset; filters: Filters; rows: TimelinePoint[] }) {
  const spend = spendOf(f.cost);
  const dated = rows.filter((p) => p.date);
  const ts = tokenSum(rows);
  const tokenTotal = ts.input + ts.output + ts.cache_read + ts.cache_write;
  const days = new Set(dated.map((p) => p.date)).size;
  const undated = sum(rows.filter((p) => !p.date), spend);
  const partial =
    rows.some((p) => p.unpriced_observations || p.verification_observations) ||
    Object.keys(ds.summary.parse_errors).length > 0;
  const prev = previousRange(f, ds);
  const label = prev ? `prior ${prev.days} days` : "";
  const d = (get: (r: TimelinePoint[]) => number) =>
    prev ? <Delta cur={get(dated)} prev={get(prev.rows)} label={label} /> : null;
  const models = new Set(rows.map((p) => p.model).filter((m) => m !== "[allocation adjustment]")).size;

  return (
    <div className="grid shrink-0 grid-cols-2 gap-y-2 px-2 pt-4 xl:px-3 sm:grid-cols-3 2xl:grid-cols-6">
      <Tile
        label="Known spend"
        value={money(sum(rows, spend))}
        foot={COST_LABELS[f.cost]}
        badge={partial ? "Partial" : undefined}
        delta={d((r) => sum(r, spend))}
      />
      <Tile
        label="Recorded"
        value={money(sum(rows, (p) => p.recorded_cost_usd))}
        foot="Agent-reported USD"
        delta={d((r) => sum(r, (p) => p.recorded_cost_usd))}
      />
      <Tile
        label="Priced estimates"
        value={money(sum(rows, (p) => p.priced_estimate_usd))}
        foot="Current API rates"
        delta={d((r) => sum(r, (p) => p.priced_estimate_usd))}
      />
      <Tile
        label="Tokens"
        value={count(tokenTotal)}
        foot={`${tokenTotal ? ((ts.cache_read / tokenTotal) * 100).toFixed(1) : "0.0"}% cache read`}
        delta={d((r) => sum(r, (p) => p.tokens.total))}
      />
      <Tile label="Sessions" value={count(sessionCount(rows))} foot={`${models} models`} delta={d(sessionCount)} />
      <Tile
        label="Active days"
        value={count(days)}
        foot={undated ? `Undated: ${money(undated)}` : days ? `${money(sum(dated, spend) / days)} / active day` : "No dated usage"}
        delta={d((r) => new Set(r.map((p) => p.date)).size)}
      />
    </div>
  );
}
