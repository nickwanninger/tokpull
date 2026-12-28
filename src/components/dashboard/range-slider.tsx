import { RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { rangeOf, type Dataset, type Filters } from "@/lib/aggregate";
import { quantizer, SEQ } from "@/lib/colors";
import { fmtDate, localDate, money } from "@/lib/format";
import type { Update } from "@/lib/state";

// The track is a map from day boundaries to x. Boundary k is the left edge of
// day k; boundary D is the right edge of the last day. A focus span gets FOCUS
// of the width and the days outside it share the rest, so the selection is
// easy to adjust by the day while the full history stays visible.
const FOCUS = 0.65;
/** Smallest context share for a nonempty side, so it stays a usable target. */
const MIN_SIDE = 0.06;
/** A day narrower than this (fraction of width) shows and snaps as part of its week. */
const MIN_DAY = 1 / 110;
/** Quick ranges that end on the last day, marked with red ticks. */
const PRESETS = [7, 30, 90];

/** Inclusive day indexes of the selection. */
type Sel = [number, number];
/** Day boundaries [start, end) of the focus span. */
type Span = [number, number];
type Drag = { mode: "start" } | { mode: "end" } | { mode: "move"; grab: number; from: Sel };

interface Days {
  dates: string[];
  spend: number[];
  /** Week index of each day. */
  week: number[];
  weekSpend: number[];
  /** Day indexes that start a Monday-start week. */
  monday: boolean[];
}

const short = (d: string) => localDate(d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const long = (d: string) => localDate(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const weekday = (d: string) => localDate(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function dateSelection(ds: Dataset, f: Filters, count: number): Sel {
  if (!count) return [0, 0];
  const { start, end } = rangeOf(f, ds);
  const index = (date: string) => clamp(Math.round((+localDate(date) - +localDate(ds.first)) / 86400000), 0, count - 1);
  const first = index(start);
  return [first, Math.max(first, index(end))];
}

/** Every day of the dataset, with spend under the non-date filters. */
function useDays(ds: Dataset, f: Filters): Days {
  const { host, harness, model, cost } = f;
  return useMemo(() => {
    const out: Days = { dates: [], spend: [], week: [], weekSpend: [], monday: [] };
    if (!ds.first || !ds.last) return out;
    const totals = new Map(ds.usageDb.dailySpend({ host, harness, model, cost, undated: false, from: "", to: "" })
      .map(({ date, spend }) => [date, spend]));
    for (const d = localDate(ds.first); fmtDate(d) <= ds.last; d.setDate(d.getDate() + 1)) {
      const date = fmtDate(d);
      const monday = d.getDay() === 1;
      if (monday || !out.dates.length) out.weekSpend.push(0);
      const v = totals.get(date) ?? 0;
      out.dates.push(date);
      out.spend.push(v);
      out.monday.push(monday);
      out.week.push(out.weekSpend.length - 1);
      out.weekSpend[out.weekSpend.length - 1] += v;
    }
    return out;
    // The date range does not change the totals, so it is not a dependency.
  }, [ds, host, harness, model, cost]);
}

/** Boundary x positions (0–1) for a linear track, or one with a focus span. */
function layout(D: number, focus: Span | null): number[] {
  if (!focus) return Array.from({ length: D + 1 }, (_, k) => k / D);
  const [fa, fe] = focus;
  const left = fa;
  const right = D - fe;
  const rest = 1 - FOCUS;
  let lw = left && right ? (rest * left) / (left + right) : left ? rest : 0;
  if (left && right) lw = clamp(lw, MIN_SIDE, rest - MIN_SIDE);
  const xa = lw;
  const xe = xa + FOCUS + (right ? 0 : rest - lw);
  return Array.from({ length: D + 1 }, (_, k) =>
    k <= fa ? (fa ? (k / fa) * xa : 0) : k <= fe ? xa + ((k - fa) / (fe - fa)) * (xe - xa) : xe + ((k - fe) / right) * (1 - xe),
  );
}

/** Focus span for a selection: padded, on week edges, or null when zoom adds nothing. */
function focusFor([a, b]: Sel, days: Days): Span | null {
  const D = days.dates.length;
  const pad = Math.max(7, Math.ceil((b - a + 1) * 0.35));
  let fa = clamp(a - pad, 0, D);
  let fe = clamp(b + 1 + pad, 0, D);
  while (fa > 0 && !days.monday[fa]) fa--;
  while (fe < D && !days.monday[fe]) fe++;
  return (fe - fa) / D > FOCUS * 0.85 ? null : [fa, fe];
}

/**
 * One hard-stop gradient over day boundaries X, so cells have no seams.
 * Runs of one color merge into one stop.
 */
function stripes(X: number[], colorOf: (day: number) => string): string {
  const D = X.length - 1;
  const stops: string[] = [];
  let run = "";
  let runStart = 0;
  for (let k = 0; k <= D; k++) {
    const c = k < D ? colorOf(k) : "";
    if (c === run) continue;
    if (run) stops.push(`${run} ${(X[runStart] * 100).toFixed(3)}% ${(X[k] * 100).toFixed(3)}%`);
    run = c;
    runStart = k;
  }
  return stops.length > 1 ? `linear-gradient(to right, ${stops.join(", ")})` : (stops[0]?.split(" ")[0] ?? SEQ[0]);
}

/** Animate between boundary layouts so a re-zoom keeps its bearings. */
function useTween(target: number[], paused: boolean): number[] {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    if (paused) return;
    const from = current.current;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (from === target || from.length !== target.length || still) {
      current.current = target;
      setShown(target);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 280);
      const e = 1 - (1 - t) ** 3;
      current.current = t === 1 ? target : target.map((x, i) => from[i] + (x - from[i]) * e);
      setShown(current.current);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, paused]);
  return shown.length === target.length ? shown : target;
}

export function RangeSlider({ ds, filters: f, update }: { ds: Dataset; filters: Filters; update: Update }) {
  const [zoom, setZoom] = useState(true);
  const [open, setOpen] = useState(false);
  const closing = useRef(0);
  const byHover = useRef(false);
  const days = useDays(ds, f);
  const count = days.dates.length;
  const [first, last] = dateSelection(ds, f, count);
  const left = count ? (first / count) * 100 : 0;
  const right = count ? ((last + 1) / count) * 100 : 100;
  const label = !count ? "Date range" : !f.from && !f.to
    ? "Date range, all dates"
    : `Date range, ${days.dates[first]} to ${days.dates[last]}`;
  const background = useMemo(() => {
    if (!count) return SEQ[0];
    const color = quantizer(days.weekSpend);
    return stripes(layout(count, null), (day) => color(days.weekSpend[days.week[day]]));
  }, [days, count]);

  const enter = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(closing.current);
    if (open || !count) return;
    byHover.current = true;
    setOpen(true);
  };
  const leave = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons || !byHover.current) return;
    clearTimeout(closing.current);
    closing.current = window.setTimeout(() => setOpen(false), 200);
  };
  useEffect(() => () => clearTimeout(closing.current), []);

  return (
    <Popover open={open} onOpenChange={(next) => {
      clearTimeout(closing.current);
      if (next) byHover.current = false;
      setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-7 w-44 overflow-hidden p-0 max-sm:w-24"
          aria-label={label}
          disabled={!count}
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClick={(event) => {
            if (!open || !byHover.current) return;
            event.preventDefault();
            clearTimeout(closing.current);
            byHover.current = false;
          }}
        >
          <span aria-hidden="true" className="relative size-full" style={{ background }}>
            <span className="absolute inset-y-0 left-0 bg-background/75" style={{ width: `${left}%` }} />
            <span className="absolute inset-y-0 right-0 bg-background/75" style={{ width: `${100 - right}%` }} />
            <span
              className="absolute inset-y-0 rounded-sm ring-2 ring-foreground ring-inset"
              style={{ left: `${left}%`, width: `${right - left}%` }}
            />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Date range"
        className="w-[min(40rem,calc(100vw-2rem))] p-3"
        onPointerEnter={enter}
        onPointerLeave={leave}
        onOpenAutoFocus={(event) => byHover.current && event.preventDefault()}
        onCloseAutoFocus={(event) => byHover.current && event.preventDefault()}
      >
        <RangeTrack key={`${ds.first}:${ds.last}`} days={days} selection={[first, last]} update={update} zoom={zoom} />
        <div className="mt-2 flex items-center justify-between gap-3 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-3">
            <label className="flex items-center gap-1.5">
              <Checkbox checked={zoom} onCheckedChange={(v) => setZoom(v === true)} className="size-3.5" />
              Zoom to selection
            </label>
            <Button
              variant="ghost"
              size="xs"
              className="h-5 px-1.5 text-[10px]"
              disabled={!f.from && !f.to}
              onClick={() => update({ from: "", to: "" })}
            >
              <RotateCcw /> Reset
            </Button>
          </span>
          <span className="flex items-center gap-1">
            Less
            {SEQ.map((c) => (
              <i key={c} className="inline-block size-2.5 rounded-[2px]" style={{ background: c }} />
            ))}
            More
          </span>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function RangeTrack({
  days,
  selection: [ca, cb],
  update,
  zoom,
}: {
  days: Days;
  selection: Sel;
  update: Update;
  zoom: boolean;
}) {
  const D = days.dates.length;
  const drag = useRef<{ pointerId: number; action: Drag; selection: Sel } | null>(null);
  // Preview the range here so pointer moves do not run dashboard queries.
  const [live, setLive] = useState<Sel | null>(null);
  const dragging = live !== null;
  const [hover, setHover] = useState<number | null>(null);

  // Keep the scale fixed during a drag and for small changes after release.
  const focusRef = useRef<Span | null>(null);
  const focus = useMemo(() => {
    if (!zoom || !D) return null;
    const prev = focusRef.current;
    if (dragging) return prev;
    const keep = prev && ca >= prev[0] && cb < prev[1] && (cb - ca + 1) / (prev[1] - prev[0]) >= 0.25;
    return keep ? prev : focusFor([ca, cb], days);
  }, [zoom, D, ca, cb, days, dragging]);
  useEffect(() => {
    focusRef.current = focus;
  }, [focus]);
  const target = useMemo(() => layout(D, focus), [D, focus]);
  const X = useTween(target, dragging);

  const sel: Sel = live ?? [ca, cb];
  const [a, b] = sel;
  const fine = (k: number) => X[k + 1] - X[k] >= MIN_DAY;
  // Snap targets: week edges everywhere, every day where days are wide enough.
  const presets = PRESETS.map((n) => ({ n, k: D - n })).filter((p) => p.k > 0);
  const snaps = useMemo(() => {
    const out: number[] = [];
    for (let k = 0; k <= D; k++) {
      if (k === 0 || k === D || days.monday[k] || (X[k] - X[k - 1] >= MIN_DAY && X[k + 1] - X[k] >= MIN_DAY) || PRESETS.includes(D - k)) out.push(k);
    }
    return out;
  }, [X, D, days]);

  if (!D) return <p className="text-xs text-muted-foreground">No dated usage.</p>;

  const commit = ([lo, hi]: Sel) => {
    if (lo === ca && hi === cb) return;
    const from = days.dates[lo];
    const to = days.dates[hi];
    if (!from || !to || from > to) return;
    update(lo === 0 && hi === D - 1 ? { from: "", to: "" } : { from, to });
  };

  /** Pointer x as a fraction of the track, 0–1. */
  const frac = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    return r.width > 0 && Number.isFinite(x) ? clamp(x, 0, 1) : null;
  };
  const dayAt = (x: number) => {
    let lo = 0;
    let hi = D - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (X[mid] <= x) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const snapAt = (x: number) => snaps.reduce((best, k) => (Math.abs(X[k] - x) < Math.abs(X[best] - x) ? k : best), 0);

  const move = (x: number, d: Drag, [lo, hi]: Sel): Sel => {
    if (d.mode === "start") return [clamp(snapAt(x), 0, hi), hi];
    if (d.mode === "end") return [lo, clamp(snapAt(x) - 1, lo, D - 1)];
    const span = d.from[1] - d.from[0];
    const s = clamp(d.from[0] + dayAt(x) - d.grab, 0, D - 1 - span);
    return [s, s + span];
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    const x = frac(e);
    if (x === null) return;
    const handle = (e.target as HTMLElement).dataset.handle;
    const day = dayAt(x);
    let d: Drag;
    if (handle) d = handle === "start" ? { mode: "start" } : { mode: "end" };
    else if (day >= a && day <= b && !(a === 0 && b === D - 1)) d = { mode: "move", grab: day, from: sel };
    // Outside the selection (or full range): the nearer handle jumps to the pointer.
    else d = Math.abs(x - X[a]) <= Math.abs(x - X[b + 1]) ? { mode: "start" } : { mode: "end" };
    const next = d.mode === "move" ? sel : move(x, d, sel);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return;
      throw error;
    }
    drag.current = { pointerId: e.pointerId, action: d, selection: next };
    setLive(next);
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active && e.pointerId !== active.pointerId) return;
    const x = frac(e);
    if (x === null) return;
    setHover(dayAt(x));
    if (!active) return;
    const next = move(x, active.action, active.selection);
    if (next[0] === active.selection[0] && next[1] === active.selection[1]) return;
    active.selection = next;
    setLive(next);
  };
  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || e.pointerId !== active.pointerId) return;
    drag.current = null;
    setLive(null);
    setHover(null);
    if (e.type === "pointerup") commit(active.selection);
  };
  // Arrows move a focused handle one day; Shift moves one week.
  const onKey = (side: "start" | "end") => (e: React.KeyboardEvent) => {
    const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    const step = dir * (e.shiftKey ? 7 : 1);
    commit(side === "start" ? [clamp(a + step, 0, b), b] : [a, clamp(b + step, a, D - 1)]);
  };

  // Wide days get their own color; narrow days take their week's color.
  const dayColor = quantizer(days.spend);
  const weekColor = quantizer(days.weekSpend);
  const background = stripes(X, (k) => (fine(k) ? dayColor(days.spend[k]) : weekColor(days.weekSpend[days.week[k]])));

  // Labels above the track: months first, then Mondays where days are wide.
  const ticks: { x: number; label: string; strong: boolean }[] = [];
  // Preset labels take their place first; other labels keep clear of them.
  const free = (x: number, gap: number) =>
    ticks.every((t) => Math.abs(t.x - x) >= gap) && presets.every((p) => Math.abs(X[p.k] - x) >= 0.035);
  for (let k = 0; k < D; k++) {
    const date = days.dates[k];
    if ((k === 0 || date.endsWith("-01")) && free(X[k], 0.07)) {
      const jan = date.slice(5, 7) === "01";
      ticks.push({ x: X[k], label: localDate(date).toLocaleDateString("en-US", { month: "short", year: k === 0 || jan ? "2-digit" : undefined }), strong: true });
    }
  }
  for (let k = 0; k < D; k++) {
    if (days.monday[k] && fine(k) && free(X[k], 0.04)) ticks.push({ x: X[k], label: String(Number(days.dates[k].slice(8))), strong: false });
  }

  const left = X[a] * 100;
  const right = X[b + 1] * 100;
  const total = days.spend.slice(a, b + 1).reduce((s, v) => s + v, 0);
  const merged = right - left < 16;
  const pin = (pct: number) => ({ left: `clamp(2.5rem, ${pct}%, calc(100% - 2.5rem))` });
  const hovered = hover !== null && !live ? hover : null;
  const edges = focus ? [X[focus[0]], X[focus[1]]].filter((x) => x > 0 && x < 1) : [];

  return (
    <>
      <div className="mb-2 flex items-baseline justify-between gap-3 text-xs">
        <span className="font-medium">
          {long(days.dates[a])} – {long(days.dates[b])}
        </span>
        <span className="tabular font-mono text-muted-foreground">
          {hovered === null ? (
            <>
              {b - a + 1} d · <span className="text-foreground">{money(total)}</span>
            </>
          ) : fine(hovered) ? (
            <>
              {weekday(days.dates[hovered])} · <span className="text-foreground">{money(days.spend[hovered])}</span>
            </>
          ) : (
            <>
              Week of {short(days.dates[Math.max(0, days.week.indexOf(days.week[hovered]))])} ·{" "}
              <span className="text-foreground">{money(days.weekSpend[days.week[hovered]])}</span>
            </>
          )}
        </span>
      </div>
      <div className="relative h-4 text-[10px] text-muted-foreground">
        {presets.map((p) => (
          <button
            key={p.n}
            type="button"
            title={`Last ${p.n} days`}
            onClick={() => commit([p.k, D - 1])}
            className={`absolute top-0 -translate-x-1/2 rounded-sm px-0.5 leading-none text-destructive hover:bg-destructive hover:text-white ${a === p.k && b === D - 1 ? "font-semibold" : ""}`}
            style={{ left: `${X[p.k] * 100}%` }}
          >
            {p.n}d
          </button>
        ))}
        {ticks.map((t) => (
          <span key={t.x} className={`absolute top-0 ${t.strong ? "" : "opacity-60"}`} style={{ left: `${t.x * 100}%` }}>
            {t.label}
          </span>
        ))}
      </div>
      <div
        className="relative h-10 cursor-pointer touch-none select-none"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onPointerLeave={() => setHover(null)}
      >
        <div className="absolute inset-0 overflow-hidden rounded-md" style={{ background }}>
          <div className="absolute inset-y-0 left-0 bg-popover/70" style={{ width: `${left}%` }} />
          <div className="absolute inset-y-0 right-0 bg-popover/70" style={{ width: `${100 - right}%` }} />
          {presets.map((p) => (
            <div key={p.n} className="absolute top-0 h-2 w-0.5 -translate-x-1/2 bg-destructive" style={{ left: `${X[p.k] * 100}%` }} />
          ))}
          {/* Dashed lines mark where the scale changes. */}
          {edges.map((x) => (
            <div key={x} className="absolute inset-y-0 border-l border-dashed border-foreground/30" style={{ left: `${x * 100}%` }} />
          ))}
        </div>
        <div
          className="pointer-events-none absolute inset-y-0 rounded-sm ring-2 ring-foreground"
          style={{ left: `${left}%`, width: `${right - left}%` }}
        />
        {(["start", "end"] as const).map((side) => (
          <div
            key={side}
            data-handle={side}
            role="slider"
            tabIndex={0}
            aria-label={side === "start" ? "Start date" : "End date"}
            aria-valuemin={0}
            aria-valuemax={D - 1}
            aria-valuenow={side === "start" ? a : b}
            aria-valuetext={days.dates[side === "start" ? a : b]}
            onKeyDown={onKey(side)}
            className="absolute -inset-y-1 z-10 w-3 -translate-x-1/2 cursor-ew-resize rounded-sm border border-background bg-foreground shadow outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{ left: `${side === "start" ? left : right}%` }}
          />
        ))}
      </div>
      <div className="relative mt-1.5 h-4 font-mono text-[11px] tabular">
        {merged ? (
          <span className="absolute -translate-x-1/2 whitespace-nowrap" style={pin((left + right) / 2)}>
            {a === b ? short(days.dates[a]) : `${short(days.dates[a])} – ${short(days.dates[b])}`}
          </span>
        ) : (
          <>
            <span className="absolute -translate-x-1/2 whitespace-nowrap" style={pin(left)}>
              {short(days.dates[a])}
            </span>
            <span className="absolute -translate-x-1/2 whitespace-nowrap" style={pin(right)}>
              {short(days.dates[b])}
            </span>
          </>
        )}
      </div>
      <p className="mt-1 text-[10px] text-muted-foreground">
        Release the slider to apply the date range. Arrow keys move a focused handle one day. Hold Shift to move one week.
      </p>
    </>
  );
}
