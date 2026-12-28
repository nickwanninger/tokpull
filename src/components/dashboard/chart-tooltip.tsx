import { Swatch } from "./panel";

export interface TipSeries {
  key: string;
  label: string;
  color: string;
}

/**
 * Dense tooltip for stacked charts: rows sorted by value, zeros omitted,
 * total last. Recharts passes `active`, `payload`, and `label`.
 */
export function StackTooltip({
  active,
  payload,
  series,
  format,
  title,
  total = true,
}: {
  active?: boolean;
  payload?: { payload: Record<string, unknown> }[];
  series: TipSeries[];
  format: (n: number) => string;
  title: (row: Record<string, unknown>) => string;
  total?: boolean;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const items = series
    .map((s) => ({ ...s, value: Number(row[s.key] ?? 0) }))
    .filter((s) => s.value !== 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const sum = items.reduce((a, s) => a + s.value, 0);
  return (
    <div className="min-w-48 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-lg">
      <div className="mb-1.5 font-medium">{title(row)}</div>
      {items.length === 0 && <div className="text-muted-foreground">No usage</div>}
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1">
        {items.map((s) => (
          <div key={s.key} className="contents">
            <Swatch color={s.color} />
            <span className="max-w-52 truncate text-muted-foreground">{s.label}</span>
            <span className="tabular text-right font-mono">{format(s.value)}</span>
          </div>
        ))}
      </div>
      {total && items.length > 1 && (
        <div className="mt-1.5 flex justify-between border-t pt-1.5 font-medium">
          <span>Total</span>
          <span className="tabular font-mono">{format(sum)}</span>
        </div>
      )}
    </div>
  );
}
