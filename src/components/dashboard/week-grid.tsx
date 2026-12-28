import type { MouseEvent } from "react";
import { localDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { type TipContent, useFloatingTip } from "./floating-tip";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const GUIDE_HOURS = new Set([9, 12, 17]);
const OTHER_LABEL_HOURS = new Set([0, 6, 21]);

export function hourLabel(hour: number) {
  return `${hour % 12 || 12} ${hour % 24 < 12 ? "AM" : "PM"}`;
}

export function weekdayIndex(date: string) {
  return (localDate(date).getDay() + 6) % 7;
}

export function weekRows<T>(makeCell: () => T) {
  return Array.from({ length: 24 }, () => WEEKDAYS.map(makeCell));
}

export function WeekGrid<T>({ label, rows, cell }: {
  label: string;
  rows: T[][];
  cell: (value: T) => { fill: string; details: TipContent["rows"] };
}) {
  const tip = useFloatingTip();
  return (
    <div className="overflow-x-auto rounded-md border bg-card">
      <table aria-label={label} className="w-full table-fixed border-collapse text-xs">
        <thead>
          <tr>
            <th scope="col" className="w-12">
              <span className="sr-only">Time</span>
            </th>
            {WEEKDAYS.map((day, index) => (
              <th key={day} scope="col" className={cn("border-l py-1 text-[11px] font-medium", index >= 5 && "bg-muted/60")}>
                <span className="sr-only">{day}</span>
                <span aria-hidden="true">{day.slice(0, 3)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((days, hour) => {
            const guide = GUIDE_HOURS.has(hour);
            const time = hourLabel(hour);
            return (
              <tr key={hour} className={cn("border-t", guide && "border-ring")}>
                <th scope="row" className={cn("relative font-normal text-muted-foreground", guide && "font-semibold text-foreground")}>
                  <span className={guide || OTHER_LABEL_HOURS.has(hour) ? "absolute top-0 right-1.5 text-[9px] leading-none" : "sr-only"}>{time}</span>
                </th>
                {days.map((value, day) => {
                  const { fill, details } = cell(value);
                  const showTip = (event: MouseEvent) => tip.show(event, {
                    title: `${WEEKDAYS[day]} ${time}–${hourLabel(hour + 1)}`,
                    rows: details,
                  });
                  return (
                    <td
                      key={WEEKDAYS[day]}
                      className="h-2.5 border-l p-0"
                      style={{ backgroundColor: fill }}
                      onMouseEnter={showTip}
                      onMouseMove={showTip}
                      onMouseLeave={tip.hide}
                    >
                      <span className="sr-only">
                        {details.map(({ label, value }, index) => <span key={index}>{label} {value} </span>)}
                      </span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {tip.node}
    </div>
  );
}
