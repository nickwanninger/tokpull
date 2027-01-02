import { ModelIcon } from "@/components/provider-icon";
import type { Update } from "@/lib/state";
import { ChartBarBig } from "lucide-react";
import type { Dataset, Filters, ModelRow } from "@/lib/aggregate";
import { compact, money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Empty, Panel } from "./panel";

/** Top models as bars: solid for recorded, faded for estimated. */
export function ModelSpend({
  ds,
  filters: f,
  models,
  update,
}: {
  ds: Dataset;
  filters: Filters;
  models: ModelRow[];
  update: Update;
}) {
  const top = [...models].sort((a, b) => Math.abs(b.spend) - Math.abs(a.spend)).slice(0, 10);
  const max = Math.max(...top.map((r) => Math.abs(r.spend)), 1e-10);
  return (
    <Panel
      title="Model spend"
      icon={ChartBarBig}
      note={`Top ${top.length} · click to filter`}
      className="col-span-12 lg:col-span-6"
      footer="Solid: recorded · Faded: estimated"
    >
      {top.length ? (
        <ul className="flex flex-col gap-1.5">
          {top.map((r) => {
            const rec = f.cost === "estimated" ? 0 : Math.abs(r.recorded);
            const est = f.cost === "recorded" ? 0 : Math.abs(r.estimated);
            const width = (Math.abs(r.spend) / max) * 100;
            const share = rec + est ? rec / (rec + est) : 0;
            const color = ds.modelColor(r.model);
            return (
              <li key={r.model}>
                <button
                  type="button"
                  onClick={() => update({ model: f.model === r.model ? "" : r.model })}
                  className={cn(
                    "group grid w-full grid-cols-[minmax(0,11rem)_1fr_5.5rem] items-center gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-muted/60",
                    f.model === r.model && "bg-muted",
                  )}
                  title={`${r.model}\nRecorded ${money(r.recorded)} · Estimated ${money(r.estimated)} · ${compact(r.tokens)} tokens`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ModelIcon model={r.model} color={color} className="size-3.5" />
                    <span className="truncate font-mono">{r.model}</span>
                  </span>
                  <span className="model-meter flex h-3.5 overflow-hidden rounded-[3px] bg-muted/50">
                    <span style={{ width: `${width * share}%`, background: color }} />
                    <span style={{ width: `${width * (1 - share)}%`, background: color, opacity: 0.4 }} />
                  </span>
                  <span className="tabular text-right font-mono">{money(r.spend)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty />
      )}
    </Panel>
  );
}
