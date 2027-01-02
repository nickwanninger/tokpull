import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useMemo } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CreatorIcon } from "@/components/provider-icon";
import { labColor } from "@/lib/colors";
import { money } from "@/lib/format";
import type { BenchmarkModel } from "@/lib/types";

const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}]+|\p{N}+/gu) ?? [];

function matchWord(term: string, word: string) {
  if (word.includes(term)) return true;
  if (term.length < 4 || Math.abs(term.length - word.length) > 1) return false;
  let i = 0;
  while (i < term.length && i < word.length && term[i] === word[i]) i++;
  if (term.length > word.length) return term.slice(i + 1) === word.slice(i);
  if (term.length < word.length) return term.slice(i) === word.slice(i + 1);
  return term.slice(i + 1) === word.slice(i + 1)
    || (term[i] === word[i + 1] && term[i + 1] === word[i] && term.slice(i + 2) === word.slice(i + 2));
}

export function modelSearch(query: string) {
  const terms = words(query);
  return terms.length ? (name: string) => {
    const names = words(name);
    return terms.every((term) => names.some((word) => matchWord(term, word)));
  } : null;
}

function groupBy<T>(items: T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export const BenchmarkModelPicker = memo(function BenchmarkModelPicker({
  models,
  index,
  selected,
  onSelect,
  usedOnly,
  onSelectUsed,
  frontierFamilies,
  frontierLabel,
  unreleased,
}: {
  models: BenchmarkModel[];
  index: string;
  selected: ReadonlySet<string> | null;
  onSelect: (selection: ReadonlySet<string> | null) => void;
  usedOnly: boolean;
  onSelectUsed: () => void;
  frontierFamilies: ReadonlySet<string>;
  frontierLabel: string;
  unreleased: ReadonlySet<string>;
}) {
  const [query, setQuery] = useViewState("benchmarks.models.query", "");
  const [sort, setSort] = useViewState("benchmarks.models.sort", "name");
  const [onlySelected, setOnlySelected] = useViewState("benchmarks.models.onlySelected", false);
  const [collapsed, setCollapsed] = useViewState<ReadonlySet<string>>("benchmarks.models.collapsed", new Set());
  const families = useMemo(() => {
    const grouped = groupBy(models, (m) => m.family);
    return [...grouped].map(([id, variants]) => ({
      id,
      name: variants[0].family_name,
      provider: variants[0].creator,
      variants,
      score: Math.max(...variants.map((m) => m.scores[index] ?? -Infinity)),
      cost: Math.min(...variants.map((m) => m.cost_per_task ?? Infinity)),
    }));
  }, [models, index]);
  const active = selected ?? new Set(families.map((f) => f.id));
  const matches = modelSearch(query);
  const results = families
    .filter((f) => (!onlySelected || active.has(f.id))
      && (!matches || f.variants.some((m) => matches(`${f.provider} ${f.name} ${m.name}`))))
    .sort((a, b) => (sort === "score" ? b.score - a.score : sort === "cost" ? a.cost - b.cost : 0) || a.name.localeCompare(b.name));
  const providers = [...groupBy(results, (f) => f.provider)].sort(([a], [b]) => a.localeCompare(b));
  const selectTop = () => {
    const ranked = families.toSorted((a, b) => b.score - a.score || a.cost - b.cost || a.name.localeCompare(b.name));
    const counts = new Map<string, number>();
    const next = new Set<string>();
    for (const family of ranked) {
      if (next.size === 12) break;
      const count = counts.get(family.provider) ?? 0;
      if (count >= 2) continue;
      counts.set(family.provider, count + 1);
      next.add(family.id);
    }
    for (const family of ranked) {
      if (next.size === 12) break;
      next.add(family.id);
    }
    onSelect(next);
  };
  const setFamilies = (ids: string[], include: boolean) => {
    const next = new Set(active);
    for (const id of ids) {
      if (include) next.add(id);
      else next.delete(id);
    }
    onSelect(next);
  };

  return (
    <aside aria-label="Model search and selection" className="flex h-full min-h-0 min-w-0 flex-col gap-2 rounded-md border bg-card p-3">
      <div className="flex shrink-0 items-center justify-between gap-2 text-xs">
        <h3 className="font-semibold">Models by provider</h3>
        <span aria-live="polite" className="text-muted-foreground">{families.filter((f) => active.has(f.id)).length} selected</span>
      </div>
      <Input type="search" aria-label="Search models or providers" placeholder="Search models or providers" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 shrink-0 text-xs" />
      <div className="flex flex-wrap items-center gap-2">
        <Select value={onlySelected ? "selected" : "all"} onValueChange={(v) => setOnlySelected(v === "selected")}>
          <SelectTrigger size="sm" aria-label="Model filter" className="text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All models</SelectItem>
            <SelectItem value="selected">Selected only</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger size="sm" aria-label="Sort models" className="text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="name">Name A–Z</SelectItem>
            <SelectItem value="score">Highest score</SelectItem>
            <SelectItem value="cost">Lowest cost</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1">
        <Button size="xs" variant="outline" disabled={!matches || !results.length} onClick={() => setFamilies(results.map((f) => f.id), true)}>Select results</Button>
        <Button size="xs" variant="outline" onClick={() => onSelect(null)}>All</Button>
        <Button size="xs" variant={usedOnly ? "secondary" : "outline"} aria-pressed={usedOnly} onClick={onSelectUsed}>Used</Button>
        <Button size="xs" variant="outline" disabled={!frontierFamilies.size} onClick={() => onSelect(frontierFamilies)}>{frontierLabel}</Button>
        <Button size="xs" variant="outline" onClick={selectTop}>Top 12</Button>
        <Button size="xs" variant="outline" onClick={() => onSelect(new Set())}>Clear</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {!results.length && <p className="py-2 text-xs text-muted-foreground">No matching models</p>}
        {providers.map(([provider, items]) => {
          const n = items.filter((f) => active.has(f.id)).length;
          const open = !!matches || !collapsed.has(provider);
          const Chevron = open ? ChevronDown : ChevronRight;
          return (
            <div key={provider} className="border-t py-1.5">
              <div className="flex items-center gap-2 text-xs font-medium">
                <Checkbox aria-label={`Select ${provider} models`} checked={n === items.length || (n > 0 && "indeterminate")} onCheckedChange={(checked) => setFamilies(items.map((f) => f.id), checked === true)} />
                <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left" aria-expanded={open} disabled={!!matches} onClick={() => {
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (open) next.add(provider);
                    else next.delete(provider);
                    return next;
                  });
                }}>
                  <Chevron className="size-3 shrink-0 text-muted-foreground" />
                  <CreatorIcon creator={provider} color={labColor(provider)} className="size-3.5" />
                  <span className="truncate">{provider}</span>
                </button>
              </div>
              {open && items.map((f) => (
                <label key={f.id} className="flex cursor-pointer items-center gap-2 py-0.5 pl-4 text-xs" title={`Best score: ${Number.isFinite(f.score) ? f.score.toFixed(1) : "—"} · Lowest cost: ${Number.isFinite(f.cost) ? money(f.cost) : "—"}`}>
                  <Checkbox checked={active.has(f.id)} onCheckedChange={(checked) => setFamilies([f.id], checked === true)} />
                  <span className={f.variants.every((model) => unreleased.has(model.id)) ? "text-muted-foreground" : undefined}>{f.name}</span>
                </label>
              ))}
            </div>
          );
        })}
      </div>
    </aside>
  );
});
