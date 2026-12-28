import { BarChart3 } from "lucide-react";
import { Empty, Panel } from "@/components/dashboard/panel";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { count, money } from "@/lib/format";
import type { SessionCostBin } from "@/lib/session-costs";
import { cn } from "@/lib/utils";

export function SessionCostChart({
  bins,
  selected,
  onSelect,
}: {
  bins: SessionCostBin[];
  selected?: SessionCostBin["id"];
  onSelect: (id: SessionCostBin["id"]) => void;
}) {
  const max = Math.max(0, ...bins.map((bin) => bin.sessions.length));
  return (
    <Panel
      title="Session cost distribution"
      icon={BarChart3}
      note="Session count by known cost"
      footer="Uses whole-session totals. Select a bar to filter the table."
      className="col-span-12"
    >
      {max ? (
        <div className="overflow-x-auto p-1">
          <div className="flex min-w-100 gap-1 pt-5">
            {bins.map((bin) => {
              const n = bin.sessions.length;
              const label = `${bin.label}: ${count(n)} ${n === 1 ? "session" : "sessions"}`;
              const detail = bin.id === "unknown" ? "No cost in this cost mode" : `${money(bin.spend)} known spend`;
              return (
                <Tooltip key={bin.id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={label}
                      aria-pressed={selected === bin.id}
                      disabled={!n}
                      onClick={() => onSelect(bin.id)}
                      className="group min-w-0 flex-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring enabled:cursor-pointer"
                    >
                      <span className="relative block h-28 border-b">
                        {n > 0 && (
                          <span
                            style={{ height: `max(1px, ${(n / max) * 100}%)` }}
                            className={cn(
                              "absolute inset-x-0 bottom-0 mx-auto w-4/5 max-w-24 rounded-t-sm",
                              bin.id === "unknown" ? "bg-muted-foreground" : "bg-primary",
                              selected && selected !== bin.id ? "opacity-35 group-hover:opacity-85" : "opacity-85 group-hover:opacity-100",
                            )}
                          >
                            <span className="absolute inset-x-0 bottom-full pb-0.5 font-mono text-[11px] tabular-nums">{count(n)}</span>
                          </span>
                        )}
                      </span>
                      <span className={cn("block h-9 pt-1.5 text-[11px] leading-tight text-muted-foreground", selected === bin.id && "font-semibold text-foreground")}>
                        {bin.label}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    <div>{label}</div>
                    <div>{detail}</div>
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>
      ) : (
        <Empty label="No sessions in this range" />
      )}
    </Panel>
  );
}
