import type { ReactNode } from "react";
import { Swatch } from "./panel";

export interface TipSeries {
  key: string;
  label: string;
  color: string;
  icon?: ReactNode;
}

/**
 * Chart tooltip with rows sorted by value and an optional total.
 */
export function StackTooltip({
  active,
  payload,
  series,
  format,
  title,
  total = true,
  showZero = false,
}: {
  active?: boolean;
  payload?: { payload: Record<string, unknown> }[];
  series: TipSeries[];
  format: (n: number) => string;
  title: (row: Record<string, unknown>) => string;
  total?: boolean;
  showZero?: boolean;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const items = series
    .filter((s) => row[s.key] != null)
    .map((s) => ({ ...s, value: Number(row[s.key]) }))
    .filter((s) => showZero || s.value !== 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const sum = items.reduce((a, s) => a + s.value, 0);
  return (
    <div className="dark min-w-48 rounded-xl bg-neutral-900 px-3 py-2.5 text-xs text-white shadow-md ring-1 ring-white/15">
      <div className="mb-1.5 font-medium">{title(row)}</div>
      {items.length === 0 && <div className="text-neutral-300">No usage</div>}
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1">
        {items.map((s) => (
          <div key={s.key} className="contents">
            {s.icon ?? (
              <span aria-hidden className="inline-flex size-3.5 items-center justify-center">
                <Swatch color={s.color} className="size-2" />
              </span>
            )}
            <span className="max-w-52 truncate text-neutral-300">{s.label}</span>
            <span className="tabular text-right">{format(s.value)}</span>
          </div>
        ))}
      </div>
      {total && items.length > 1 && (
        <div className="mt-1.5 flex justify-between border-t border-white/20 pt-1.5 font-medium">
          <span>Total</span>
          <span className="tabular">{format(sum)}</span>
        </div>
      )}
    </div>
  );
}
