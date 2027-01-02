import { ListFilter, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COST_LABELS, type CostMode, type Dataset, type Filters } from "@/lib/aggregate";
import { DEFAULT_FILTERS, type Update } from "@/lib/state";
import { RangeSlider } from "./range-slider";

const ALL = "__all";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

export function FilterBar({
  ds,
  filters,
  update,
  reset,
}: {
  ds: Dataset;
  filters: Filters;
  update: Update;
  reset: () => void;
}) {
  const options = [
    { key: "host", label: "Host", all: "All hosts", values: ds.hosts },
    { key: "harness", label: "Harness", all: "All harnesses", values: ds.harnesses },
    { key: "model", label: "Model", all: "All models", values: ds.models },
  ] as const;
  const active = options.filter(({ key }) => filters[key] !== DEFAULT_FILTERS[key]).length
    + Number(filters.cost !== DEFAULT_FILTERS.cost)
    + Number(filters.undated !== DEFAULT_FILTERS.undated);

  return (
    <div className="flex items-center gap-1">
      <RangeSlider ds={ds} filters={filters} update={update} />
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 text-xs" aria-label={active ? `Filters, ${active} active` : "Filters"}>
            <ListFilter className="size-3.5 text-muted-foreground" />
            <span className="max-sm:sr-only">Filters</span>
            {active > 0 && <span className="rounded-sm bg-muted px-1 tabular-nums" aria-hidden="true">{active}</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" aria-label="Filters" className="flex w-64 max-w-[calc(100vw-1.5rem)] flex-col gap-3 p-3">
          {options.map(({ key, label, all, values }) => (
            <Field key={key} label={label}>
              <Select value={filters[key] || ALL} onValueChange={(value) => update({ [key]: value === ALL ? "" : value })}>
                <SelectTrigger size="sm" className="w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value={ALL}>{all}</SelectItem>
                  {values.map((value) => (
                    <SelectItem key={value} value={value} className={key === "model" ? "font-mono text-xs" : undefined}>
                      <span className="flex items-center gap-1.5">
                        {key === "model" && <ModelIcon model={value} color={ds.modelColor(value)} className="size-3.5" />}
                        {key === "harness" && <HarnessIcon harness={value} color={ds.harnessColor(value)} className="size-3.5" />}
                        <span className="truncate">{value}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ))}
          <Field label="Spend">
            <Select value={filters.cost} onValueChange={(value) => update({ cost: value as CostMode })}>
              <SelectTrigger size="sm" className="w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {(Object.keys(COST_LABELS) as CostMode[]).map((cost) => (
                  <SelectItem key={cost} value={cost}>{COST_LABELS[cost]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={filters.undated} onCheckedChange={(value) => update({ undated: value === true })} />
            Include undated
          </label>
          <div className="flex justify-end border-t pt-2">
            <Button variant="ghost" size="xs" onClick={reset}>
              <RotateCcw /> Reset all filters
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
