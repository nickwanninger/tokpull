import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Dataset, Filters } from "@/lib/aggregate";
import { quantizer } from "@/lib/colors";
import { localDate, money } from "@/lib/format";
import { useFloatingTip } from "./floating-tip";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const TICKS = [0, 6, 12, 18, 24];
const spendNote = "Daily spend split by hourly request count";
const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

function shiftDay(date: string, days: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function useSpendClock(timeZone: string | undefined, enabled: boolean) {
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  const clock = useMemo(() => new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }), [timeZone]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 15_000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  const parts = Object.fromEntries(clock.formatToParts(minute * 60_000).map(({ type, value }) => [type, value]));
  return { today: `${parts.year}-${parts.month}-${parts.day}`, hour: parts.hour, minute: parts.minute };
}

export function HourlySpendStrip({ ds, filters, date, clock, onDayChange }: {
  ds: Dataset;
  filters: Filters;
  date: string;
  clock: ReturnType<typeof useSpendClock>;
  onDayChange: (date: string) => void;
}) {
  const tip = useFloatingTip();
  const { today, hour, minute } = clock;
  const isToday = date === today;
  const currentHour = Number(hour);
  const earliest = ds.first && ds.first < today ? ds.first : today;
  const latest = date > today ? ds.last : today;
  const { host, harness, model, cost } = filters;
  const hourly = useMemo(() => {
    const totals = HOURS.map(() => 0);
    for (const { hour, spend } of ds.usageDb.hourlySpend({ from: date, to: date, host, harness, model, cost, undated: false })) {
      if (hour in totals) totals[hour] += spend;
    }
    return totals;
  }, [ds.usageDb, date, host, harness, model, cost]);
  const shown = isToday ? hourly.slice(0, currentHour + 1) : hourly;
  const color = quantizer(shown.map(Math.abs));
  const total = shown.reduce((sum, value) => sum + value, 0);
  const nowPosition = ((currentHour * 60 + Number(minute)) / 1440) * 100;

  return (
    <div className="mt-3 border-t pt-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate font-medium">
              {isToday ? "Today" : localDate(date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
            </span>
            <span className="tabular font-mono" title={spendNote}>{money(total)}</span>
          </div>
          <div className="relative h-6">
            <div className="flex h-full divide-x divide-background/70 overflow-hidden rounded-md" role="list" aria-label={`Hourly spend. ${spendNote}.`}>
              {HOURS.map((hour) => {
                const value = shown[hour];
                const time = `${hourLabel(hour)}–${hourLabel(hour + 1)}`;
                const amount = value === undefined ? "Future hour" : money(value);
                return (
                  <div
                    key={hour}
                    role="listitem"
                    aria-label={`${time} · ${amount}`}
                    className="min-w-0 flex-1"
                    style={{ background: color(Math.abs(value ?? 0)) }}
                    onMouseMove={(event) => tip.show(event, { title: time, rows: [{ label: "Spend", value: amount }] })}
                    onMouseLeave={tip.hide}
                  />
                );
              })}
            </div>
            {isToday && (
              <div
                role="img"
                aria-label={`Current time ${hour}:${minute}`}
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-destructive"
                style={{ left: `min(${nowPosition}%, calc(100% - 2px))` }}
              />
            )}
          </div>
          <div className="tabular mt-1 flex justify-between font-mono text-[10px] text-muted-foreground" aria-hidden="true">
            {TICKS.map((hour) => <span key={hour}>{hourLabel(hour)}</span>)}
          </div>
        </div>
        <div role="group" aria-label="Hourly spend day" className="flex shrink-0 items-center rounded-md border">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Previous day" title="Previous day"
            disabled={date <= earliest} onClick={() => onDayChange(shiftDay(date, -1))}>
            <ChevronLeft />
          </Button>
          <Button type="button" variant="ghost" size="xs" className="rounded-none border-x" aria-label="Return to today"
            disabled={isToday} onClick={() => onDayChange(today)}>
            Today
          </Button>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Next day" title="Next day"
            disabled={date >= latest} onClick={() => onDayChange(shiftDay(date, 1))}>
            <ChevronRight />
          </Button>
        </div>
      </div>
      {tip.node}
    </div>
  );
}
