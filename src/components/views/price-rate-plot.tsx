import { memo, useLayoutEffect, useMemo, useRef, type PointerEvent } from "react";
import { rateAxis, type Rates } from "@/lib/api-prices";

export const RATE_LABELS = ["Input", "Output", "Cache read", "Cache write"];
export const RATE_COLORS = ["var(--series-3)", "var(--series-7)", "var(--series-1)", "var(--series-4)"];

type Axis = ReturnType<typeof rateAxis>;
const price = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 4 });
const compactPrice = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumSignificantDigits: 3 });
const priceLabel = (value: number) => {
  if (value >= 1000) return compactPrice.format(value);
  if (value > 0 && value < 0.0001) return "$" + value.toExponential(1);
  return price.format(value);
};
const rail = "relative ml-8 mr-7";
const left = (position: number) => `${100 * position}%`;

export function displayedTicks(axis: Axis, width: number) {
  const ticks = [axis.ticks[0]];
  let last = 0;
  for (const tick of axis.ticks.slice(1, -1)) {
    const x = axis.position(tick) * width;
    if (x - last < 68 || width - x < 68) continue;
    ticks.push(tick);
    last = x;
  }
  return [...ticks, axis.ticks.at(-1)!];
}

export function PriceAxis({ axis, ticks, onWidth }: { axis: Axis; ticks: number[]; onWidth: (width: number) => void }) {
  const plot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = plot.current!;
    const resize = () => onWidth(element.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [onWidth]);
  return (
    <div ref={plot} className={`${rail} grid h-11 grid-rows-2 items-center text-[11px] tabular`}>
      <span className="text-center">USD / 1M tokens</span>
      <div className="relative h-full">
        {ticks.map((value) => (
          <span key={value} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap" style={{ left: left(axis.position(value)) }}>
            {priceLabel(value)}
          </span>
        ))}
      </div>
    </div>
  );
}

function dotColor(colors: string[]) {
  return colors.length === 1 ? colors[0] : `conic-gradient(${colors.map((color, index) =>
    `${color} ${(index / colors.length) * 100}% ${((index + 1) / colors.length) * 100}%`).join(", ")})`;
}

export const RateMarks = memo(function RateMarks({ rates, axis, ticks, log, width }: {
  rates: Rates;
  axis: Axis;
  ticks: number[];
  log: boolean;
  width: number;
}) {
  const grouped = new Map<number, { colors: string[]; names: string[] }>();
  rates.forEach((rate, index) => {
    if (rate === null) return;
    const point = grouped.get(rate) ?? { colors: [], names: [] };
    point.colors.push(RATE_COLORS[index]);
    point.names.push(RATE_LABELS[index]);
    grouped.set(rate, point);
  });
  const labels = rates.map((rate, index) => `${RATE_LABELS[index]} ${rate === null ? "unavailable" : `$${rate} per 1M tokens`}`);
  const zero = log ? grouped.get(0) : undefined;
  const points = [...grouped].filter(([rate]) => rate > 0 || !log).sort(([a], [b]) => a - b);
  const laneEnds: number[] = [];
  const positioned = points.map(([rate, point]) => {
    const label = priceLabel(rate);
    const x = axis.position(rate);
    const halfWidth = label.length * 3.5;
    const start = x * width - halfWidth;
    let lane = laneEnds.findIndex((end) => end + 4 <= start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = start + 2 * halfWidth;
    return { label, x, lane, rate, ...point };
  });
  const lo = positioned[0]?.x ?? 0;
  const hi = positioned.at(-1)?.x ?? lo;

  return (
    <div className={rail} style={{ height: 40 + Math.max(0, laneEnds.length - 1) * 14 }} role="img" aria-label={labels.join(", ")}>
      {ticks.map((value) => (
        <span key={value} aria-hidden className="pointer-events-none absolute inset-y-0 border-l border-border" style={{ left: left(axis.position(value)) }} />
      ))}
      {lo !== hi && <span aria-hidden className="pointer-events-none absolute bottom-3 border-t border-muted-foreground/55" style={{ left: left(lo), width: left(hi - lo) }} />}
      {positioned.map(({ label, x, lane, names, colors, rate }) => (
        <span key={rate} aria-hidden title={`${names.join(", ")} $${rate} per 1M tokens`} className="absolute bottom-3" style={{ left: left(x) }}>
          <span className="absolute top-0 left-0 size-[7px] -translate-1/2 rounded-full" style={{ background: dotColor(colors) }} />
          <span className="absolute -translate-x-1/2 whitespace-nowrap font-mono text-[11px] leading-none" style={{
            bottom: 9 + lane * 14,
            color: colors.length === 1 ? `color-mix(in srgb, ${colors[0]} 72%, var(--foreground))` : "var(--foreground)",
          }}>{label}</span>
        </span>
      ))}
      {zero && (
        <span aria-hidden title={`${zero.names.join(", ")} $0 per 1M tokens`} className="absolute right-full bottom-3 mr-4 grid justify-items-center gap-1">
          <span className="font-mono text-[11px] leading-none text-muted-foreground">$0</span>
          <span className="size-[7px] translate-y-1/2 rounded-full" style={{ background: dotColor(zero.colors) }} />
        </span>
      )}
      {grouped.size === 0 && <span aria-hidden className="absolute bottom-3 text-xs text-muted-foreground">—</span>}
    </div>
  );
});

export function PriceOverview({ rows, axis, log, first, end, onNavigate }: {
  rows: Rates[];
  axis: Axis;
  log: boolean;
  first: number;
  end: number;
  onNavigate: (row: number) => void;
}) {
  const height = 232;
  const span = end - first;
  const thumb = Math.max(6, height * span / rows.length);
  const top = Math.min(height - thumb, height * first / rows.length);
  const grab = useRef(0);
  const marks = useMemo(() => {
    const count = Math.min(rows.length, 48);
    return Array.from({ length: count }, (_, row) => {
      const rates = rows[Math.floor(row * rows.length / count)];
      return rates.map((rate, field) => {
        if (rate === null || (log && rate === 0)) return null;
        const x = 6 + 30 * axis.position(rate);
        const y = 4 + (row + 0.5) * height / count;
        return <circle key={`${row}:${field}`} cx={x} cy={y} r="1.2" fill={RATE_COLORS[field]} />;
      });
    });
  }, [rows, axis, log]);
  const position = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return ((event.clientY - box.top) / box.height * 240 - 4) / height * rows.length;
  };
  const move = (row: number) => onNavigate(Math.max(0, Math.min(rows.length - 1, Math.floor(row))));
  return (
    <svg viewBox="0 0 44 240" className="w-11 cursor-ns-resize touch-none rounded-md bg-card select-none focus-visible:ring-2 focus-visible:ring-ring"
      role="slider" tabIndex={0} aria-label="Scroll model rates" aria-orientation="vertical" aria-valuemin={1} aria-valuemax={rows.length}
      aria-valuenow={first + 1} aria-valuetext={`Models ${first + 1} to ${end} of ${rows.length}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const row = position(event);
        grab.current = row >= first && row < end ? row - first : span / 2;
        move(row - grab.current);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) move(position(event) - grab.current);
      }}
      onKeyDown={(event) => {
        const targets: Record<string, number> = {
          ArrowUp: first - 1, ArrowDown: first + 1, PageUp: first - span, PageDown: first + span,
          Home: 0, End: rows.length - 1,
        };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        move(targets[event.key]);
      }}>
      <title>Drag to scroll models</title>
      <rect x="1" y={top + 4} width="42" height={thumb} rx="2" fill="var(--secondary)" stroke="var(--muted-foreground)" />
      {marks}
    </svg>
  );
}
