import { CalendarClock, Clock, Database, FileCode2, KeyRound, Laptop, Monitor, Moon, Plus, Receipt, Save, Server, Sun, Tag, Trash2, Undo2, Wrench } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { Panel } from "@/components/dashboard/panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AGENTS, native, type AppInfo, type Config, type CustomSource, type Machine, type ModelRates, type SubscriptionPeriod } from "@/lib/native";
import type { ThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** Drop empty strings and empty optional lists so the TOML file stays clean. */
function clean(config: Config): Config {
  const text = (v?: string) => (v && v.trim() ? v.trim() : undefined);
  const port = (v?: number) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const list = (v?: string[]) => (v && v.some((s) => s.trim()) ? v.map((s) => s.trim()).filter(Boolean) : undefined);
  return {
    ...config,
    timezone: text(config.timezone),
    include: list(config.include),
    tools: { rsync: text(config.tools.rsync), ssh: text(config.tools.ssh), extra_path: list(config.tools.extra_path) ?? [] },
    machines: config.machines.map((m) => ({ ...m, host: text(m.host), user: text(m.user), identity_file: text(m.identity_file), port: port(m.port) })),
    sources: config.sources.map((s) => ({ ...s, host: text(s.host), user: text(s.user), identity_file: text(s.identity_file), port: port(s.port), include: list(s.include) })),
    subscriptions: Object.fromEntries(
      Object.entries(config.subscriptions)
        .filter(([, periods]) => periods.length)
        .map(([h, periods]) => [h, periods.map((p) => ({ ...p, start: text(p.start), end: text(p.end) }))]),
    ),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex flex-col gap-1", className)}>
      <span className="text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4 py-1.5">
      <span className="flex flex-col">
        <span className="text-sm">{label}</span>
        {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </label>
  );
}

const small = "h-8 text-xs md:text-xs";
const tabBody = "flex flex-col divide-y border-t data-[state=inactive]:hidden";

const TABS = [
  { value: "general", label: "General", icon: Clock },
  { value: "sources", label: "Sources", icon: Server },
  { value: "pricing", label: "Pricing", icon: Receipt },
  { value: "advanced", label: "Advanced", icon: Wrench },
] as const;
const numberOrUndefined = (v: string) => (v.trim() === "" ? undefined : Number(v));

const THEMES: { mode: ThemeMode; label: string; icon: typeof Sun }[] = [
  { mode: "light", label: "Light", icon: Sun },
  { mode: "dark", label: "Dark", icon: Moon },
  { mode: "system", label: "System", icon: Monitor },
];

export function SettingsView({ info, onChanged, theme, onTheme }: { info: AppInfo; onChanged: () => void; theme: ThemeMode; onTheme: (mode: ThemeMode) => void }) {
  const [tab, setTab] = useViewState("settings.tab", "general");
  const [draft, setDraft] = useState<Config>(info.config);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const dirty = !same(clean(draft), clean(info.config));
  useEffect(() => {
    if (!dirty) setDraft(info.config);
  }, [info.config]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const id = setTimeout(() => native.validateConfig(clean(draft)).then(setProblem, (e) => setProblem(String(e))), 250);
    return () => clearTimeout(id);
  }, [draft]);
  const patch = (p: Partial<Config>) => setDraft((d) => ({ ...d, ...p }));
  const save = async () => {
    setSaving(true);
    setMessage("");
    try {
      setDraft(await native.saveConfig(clean(draft)));
      setMessage("Saved");
      onChanged();
    } catch (e) {
      setProblem(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="col-span-12 bg-background">
      <Tabs value={tab} onValueChange={setTab} className="mx-auto w-full max-w-2xl gap-0">
        <div className="sticky top-0 z-10 flex flex-col gap-2 bg-background/90 px-4 pt-3 pb-2 backdrop-blur">
          <TabsList className="w-full">
            {TABS.map(({ value, label, icon: Icon }) => (
              <TabsTrigger key={value} value={value}>
                <Icon /> {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="flex flex-wrap items-center gap-3">
            <span className={cn("text-xs", problem ? "text-destructive" : "text-muted-foreground")}>
              {problem ?? (dirty ? "Unsaved changes" : message || "Settings are saved in config.toml")}
            </span>
            <div className="ml-auto flex gap-2">
              <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setDraft(info.config)}>
                <Undo2 /> Revert
              </Button>
              <Button size="sm" disabled={!dirty || !!problem || saving} onClick={save}>
                <Save /> Save
              </Button>
            </div>
          </div>
        </div>
        {/* forceMount keeps unsaved text in local state (API key, raw file) when the tab changes. */}
        <TabsContent value="general" forceMount className={tabBody}>
          <GeneralPanel draft={draft} patch={patch} info={info} />
          <AppearancePanel theme={theme} onTheme={onTheme} />
          <ApiKeyPanel info={info} onChanged={onChanged} />
        </TabsContent>
        <TabsContent value="sources" forceMount className={tabBody}>
          <MachinesPanel machines={draft.machines} onChange={(machines) => patch({ machines })} />
          <SourcesPanel sources={draft.sources} onChange={(sources) => patch({ sources })} />
        </TabsContent>
        <TabsContent value="pricing" forceMount className={tabBody}>
          <SubscriptionsPanel value={draft.subscriptions} onChange={(subscriptions) => patch({ subscriptions })} />
          <PricingPanel value={draft.pricing} onChange={(pricing) => patch({ pricing })} />
        </TabsContent>
        <TabsContent value="advanced" forceMount className={tabBody}>
          <ToolsPanel draft={draft} patch={patch} />
          <DataPanel info={info} onChanged={onChanged} />
          <RawPanel info={info} onChanged={onChanged} dirty={dirty} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function GeneralPanel({ draft, patch, info }: { draft: Config; patch: (p: Partial<Config>) => void; info: AppInfo }) {
  const sync = draft.sync;
  const setSync = (p: Partial<Config["sync"]>) => patch({ sync: { ...sync, ...p } });
  const [login, setLogin] = useState(info.launch_at_login);
  const zone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  return (
    <Panel title="Sync" icon={Clock}>
      <div className="flex flex-col divide-y">
        <Toggle label="Scheduled sync" hint="Pull and rebuild in the background while the app runs." checked={sync.enabled} onChange={(enabled) => setSync({ enabled })} />
        <div className="flex items-center justify-between gap-4 py-2">
          <span className="text-sm">Interval</span>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <Input
              type="number"
              min={1}
              max={1440}
              className={cn(small, "w-20 text-right")}
              value={sync.interval_minutes}
              disabled={!sync.enabled}
              onChange={(e) => setSync({ interval_minutes: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
            />
            minutes
          </span>
        </div>
        <Toggle label="Sync when the app starts" checked={sync.on_launch} onChange={(on_launch) => setSync({ on_launch })} />
        <Toggle
          label="Open at login"
          hint="Starts in the menu bar without a window. This applies at once."
          checked={login}
          onChange={(v) => native.setLaunchAtLogin(v).then(setLogin)}
        />
        <Toggle label="Offline prices and scores" hint="Use cached LiteLLM prices and benchmark scores; do not fetch." checked={sync.offline} onChange={(offline) => setSync({ offline })} />
        <Toggle label="Export summaries.json" hint="Also write the full JSON summary for external tools." checked={sync.export_json} onChange={(export_json) => setSync({ export_json })} />
        <div className="pt-2">
          <Field label="Time zone" hint={`IANA name for calendar days. Empty uses the system zone (${zone}).`}>
            <Input className={small} placeholder={zone} value={draft.timezone ?? ""} onChange={(e) => patch({ timezone: e.target.value })} />
          </Field>
        </div>
      </div>
    </Panel>
  );
}

function AppearancePanel({ theme, onTheme }: { theme: ThemeMode; onTheme: (mode: ThemeMode) => void }) {
  return (
    <Panel title="Appearance" icon={Sun}>
      <div role="radiogroup" aria-label="Theme" className="grid w-fit grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5">
        {THEMES.map(({ mode, label, icon: Icon }) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={theme === mode}
            onClick={() => onTheme(mode)}
            title={mode === "system" ? "Follow the system theme" : `${label} theme`}
            className={cn(
              "flex h-7 items-center justify-center gap-1.5 rounded-[5px] px-3 text-xs text-muted-foreground hover:text-foreground",
              theme === mode && "bg-background text-foreground shadow-sm",
            )}
          >
            <Icon className="size-3.5" />
            {label}
          </button>
        ))}
      </div>
    </Panel>
  );
}

function ApiKeyPanel({ info, onChanged }: { info: AppInfo; onChanged: () => void }) {
  const [key, setKey] = useState("");
  const [has, setHas] = useState(info.has_api_key);
  const [error, setError] = useState("");
  const store = (value: string | null) =>
    native.setApiKey(value).then(
      (stored) => {
        setHas(stored);
        setKey("");
        setError("");
        onChanged();
      },
      (e) => setError(String(e)),
    );
  return (
    <Panel title="Benchmark scores" icon={KeyRound}>
      <p className="text-xs text-muted-foreground">
        The Benchmarks view uses the Artificial Analysis Free API. The key stays in the macOS Keychain; it does not enter config.toml, the cache, or the
        database. Scores refresh at most once a day.
      </p>
      <div className="mt-3 flex gap-2">
        <Input
          type="password"
          autoComplete="off"
          className={small}
          placeholder={has ? "A key is stored. Enter a new key to replace it." : "Artificial Analysis API key"}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <Button size="sm" disabled={!key.trim()} onClick={() => store(key)}>
          Store
        </Button>
        {has && (
          <Button size="sm" variant="outline" onClick={() => store(null)}>
            Remove
          </Button>
        )}
      </div>
      <p className={cn("mt-2 text-xs", error ? "text-destructive" : "text-muted-foreground")}>{error || (has ? "Key stored." : "No key stored.")}</p>
    </Panel>
  );
}

function SshFields<T extends { host?: string; user?: string; port?: number; identity_file?: string }>({ row, set }: { row: T; set: (p: Partial<T>) => void }) {
  return (
    <>
      <Field label="SSH host" hint="Empty means this Mac." className="col-span-2">
        <Input className={small} placeholder="host or SSH alias" value={row.host ?? ""} onChange={(e) => set({ host: e.target.value } as Partial<T>)} />
      </Field>
      <Field label="User">
        <Input className={small} disabled={!row.host} value={row.user ?? ""} onChange={(e) => set({ user: e.target.value } as Partial<T>)} />
      </Field>
      <Field label="Port">
        <Input
          className={small}
          type="number"
          disabled={!row.host}
          placeholder="22"
          value={row.port ?? ""}
          onChange={(e) => set({ port: numberOrUndefined(e.target.value) } as Partial<T>)}
        />
      </Field>
      <Field label="Identity file" className="col-span-4">
        <Input className={small} disabled={!row.host} placeholder="~/.ssh/id_ed25519 (optional)" value={row.identity_file ?? ""} onChange={(e) => set({ identity_file: e.target.value } as Partial<T>)} />
      </Field>
    </>
  );
}

function RowCard({ enabled, onEnabled, onRemove, children }: { enabled: boolean; onEnabled: (v: boolean) => void; onRemove: () => void; children: ReactNode }) {
  return (
    <div className={cn("rounded-md border p-3", !enabled && "opacity-60")}>
      <div className="grid grid-cols-4 gap-x-3 gap-y-2">{children}</div>
      <div className="mt-2 flex items-center gap-3 border-t pt-2">
        <label className="flex items-center gap-2 text-xs">
          <Switch size="sm" checked={enabled} onCheckedChange={onEnabled} /> Pull
        </label>
        <Button size="xs" variant="ghost" className="ml-auto text-destructive" onClick={onRemove}>
          <Trash2 /> Remove
        </Button>
      </div>
    </div>
  );
}

function MachinesPanel({ machines, onChange }: { machines: Machine[]; onChange: (m: Machine[]) => void }) {
  const set = (index: number, p: Partial<Machine>) => onChange(machines.map((m, i) => (i === index ? { ...m, ...p } : m)));
  return (
    <Panel
      title="Machines"
      icon={Laptop}
      note="Each machine collects the default folders of the selected agents."
      actions={
        <Button size="xs" variant="outline" onClick={() => onChange([...machines, { name: `machine${machines.length + 1}`, agents: ["claude", "codex", "pi"] }])}>
          <Plus /> Add machine
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {machines.length === 0 && <p className="text-xs text-muted-foreground">No machines. Add this Mac with an empty host.</p>}
        {machines.map((m, index) => (
          <RowCard key={index} enabled={m.enabled !== false} onEnabled={(enabled) => set(index, { enabled })} onRemove={() => onChange(machines.filter((_, i) => i !== index))}>
            <Field label="Name" hint="Source folders are named <name>-<agent>." className="col-span-4">
              <Input className={small} value={m.name} onChange={(e) => set(index, { name: e.target.value })} />
            </Field>
            <SshFields row={m} set={(p) => set(index, p)} />
            <div className="col-span-4 flex flex-wrap gap-x-4 gap-y-1">
              {AGENTS.map((agent) => (
                <label key={agent} className="flex items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={m.agents.includes(agent)}
                    onCheckedChange={(on) => set(index, { agents: on ? AGENTS.filter((a) => a === agent || m.agents.includes(a)) : m.agents.filter((a) => a !== agent) })}
                  />
                  {agent}
                </label>
              ))}
            </div>
          </RowCard>
        ))}
      </div>
    </Panel>
  );
}

function SourcesPanel({ sources, onChange }: { sources: CustomSource[]; onChange: (s: CustomSource[]) => void }) {
  const set = (index: number, p: Partial<CustomSource>) => onChange(sources.map((s, i) => (i === index ? { ...s, ...p } : s)));
  return (
    <Panel
      title="Custom sources"
      icon={Server}
      note="Other agents or folders in nonstandard places."
      actions={
        <Button size="xs" variant="outline" onClick={() => onChange([...sources, { name: `source${sources.length + 1}`, path: "", format: "files" }])}>
          <Plus /> Add source
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {sources.length === 0 && <p className="text-xs text-muted-foreground">No custom sources.</p>}
        {sources.map((s, index) => (
          <RowCard key={index} enabled={s.enabled !== false} onEnabled={(enabled) => set(index, { enabled })} onRemove={() => onChange(sources.filter((_, i) => i !== index))}>
            <Field label="Name" className="col-span-2">
              <Input className={small} value={s.name} onChange={(e) => set(index, { name: e.target.value })} />
            </Field>
            <Field label="Format" className="col-span-2">
              <select
                className="h-8 rounded-md border border-input bg-transparent px-2 text-xs dark:bg-input/30"
                value={s.format}
                onChange={(e) => set(index, { format: e.target.value as CustomSource["format"] })}
              >
                <option value="files">Session files (rsync)</option>
                <option value="opencode">OpenCode database</option>
                <option value="hermes">Hermes database</option>
              </select>
            </Field>
            <Field label="Path" hint={s.host ? "Absolute, or starts with ~/ on the host." : undefined} className="col-span-4">
              <Input className={small} value={s.path} onChange={(e) => set(index, { path: e.target.value })} />
            </Field>
            <SshFields row={s} set={(p) => set(index, p)} />
            {s.format === "files" && (
              <Field label="Include patterns" hint="Comma-separated rsync patterns. Empty uses *.json, *.jsonl, *.jsonc, *.ndjson." className="col-span-4">
                <Input className={small} value={(s.include ?? []).join(", ")} onChange={(e) => set(index, { include: e.target.value.split(",") })} />
              </Field>
            )}
          </RowCard>
        ))}
      </div>
    </Panel>
  );
}

function SubscriptionsPanel({ value, onChange }: { value: Record<string, SubscriptionPeriod[]>; onChange: (v: Record<string, SubscriptionPeriod[]>) => void }) {
  const rows = Object.entries(value).flatMap(([harness, periods]) => periods.map((p, i) => ({ harness, i, p })));
  const set = (harness: string, i: number, p: Partial<SubscriptionPeriod>) =>
    onChange({ ...value, [harness]: value[harness].map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const remove = (harness: string, i: number) => onChange({ ...value, [harness]: value[harness].filter((_, j) => j !== i) });
  const add = (harness: string) => onChange({ ...value, [harness]: [...(value[harness] ?? []), { payer: "self", monthly_usd: 20 }] });
  return (
    <Panel
      title="Subscriptions"
      icon={Receipt}
      note="Monthly fees per harness. End dates are inclusive; periods cannot overlap."
      actions={
        <select className="h-6 rounded-md border bg-transparent px-1 text-xs" value="" onChange={(e) => e.target.value && add(e.target.value)}>
          <option value="">Add period…</option>
          {AGENTS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      }
    >
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No subscriptions.</p>
      ) : (
        <table className="inset-table w-full text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="text-left font-medium">Harness</th>
              <th className="text-left font-medium">Start</th>
              <th className="text-left font-medium">End</th>
              <th className="text-left font-medium">USD / month</th>
              <th className="text-left font-medium">Payer</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ harness, i, p }) => (
              <tr key={`${harness}-${i}`} className="border-t">
                <td className="py-1.5 pr-2 font-mono">{harness}</td>
                <td className="py-1.5 pr-2">
                  <Input type="date" className={small} value={p.start ?? ""} onChange={(e) => set(harness, i, { start: e.target.value })} />
                </td>
                <td className="py-1.5 pr-2">
                  <Input type="date" className={small} value={p.end ?? ""} onChange={(e) => set(harness, i, { end: e.target.value })} />
                </td>
                <td className="py-1.5 pr-2">
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    className={cn(small, "w-24")}
                    placeholder={p.payer === "work" ? "unknown" : ""}
                    value={p.monthly_usd ?? ""}
                    onChange={(e) => set(harness, i, { monthly_usd: numberOrUndefined(e.target.value) })}
                  />
                </td>
                <td className="py-1.5 pr-2">
                  <select className="h-8 rounded-md border bg-transparent px-1 text-xs" value={p.payer} onChange={(e) => set(harness, i, { payer: e.target.value as "self" | "work" })}>
                    <option value="self">Self</option>
                    <option value="work">Work</option>
                  </select>
                </td>
                <td className="py-1.5 text-right">
                  <Button size="icon-xs" variant="ghost" onClick={() => remove(harness, i)} aria-label="Remove period">
                    <Trash2 />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-[11px] text-muted-foreground">An empty start uses the harness's first dated usage. An empty end means ongoing.</p>
    </Panel>
  );
}

const RATE_FIELDS: (keyof ModelRates)[] = ["input", "output", "cache_read", "cache_write"];

function PricingPanel({ value, onChange }: { value: Config["pricing"]; onChange: (v: Config["pricing"]) => void }) {
  const models = Object.entries(value.models ?? {});
  const aliases = Object.entries(value.aliases ?? {});
  const setModels = (rows: [string, ModelRates][]) => onChange({ ...value, models: Object.fromEntries(rows) });
  const setAliases = (rows: [string, string][]) => onChange({ ...value, aliases: Object.fromEntries(rows) });
  return (
    <Panel title="Price overrides" icon={Tag} note="Dollars per million tokens. An override replaces the whole LiteLLM rate table for that model.">
      <div className="flex flex-col gap-2">
        {models.map(([name, rates], index) => (
          <div key={index} className="grid grid-cols-[1.4fr_repeat(4,1fr)_auto] items-end gap-2">
            <Field label={index === 0 ? "Model" : ""}>
              <Input className={small} value={name} onChange={(e) => setModels(models.map((m, i) => (i === index ? [e.target.value, m[1]] : m)))} />
            </Field>
            {RATE_FIELDS.map((field) => (
              <Field key={field} label={index === 0 ? field.replace("_", " ") : ""}>
                <Input
                  type="number"
                  min={0}
                  step="any"
                  className={small}
                  value={rates[field] ?? ""}
                  onChange={(e) => setModels(models.map((m, i) => (i === index ? [m[0], { ...m[1], [field]: numberOrUndefined(e.target.value) }] : m)))}
                />
              </Field>
            ))}
            <Button size="icon-sm" variant="ghost" onClick={() => setModels(models.filter((_, i) => i !== index))} aria-label="Remove override">
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button size="xs" variant="outline" className="self-start" onClick={() => setModels([...models, [`model-${models.length + 1}`, { input: 0, output: 0 }]])}>
          <Plus /> Add override
        </Button>
        <div className="mt-3 border-t pt-3 text-xs font-medium">Aliases</div>
        <p className="text-[11px] text-muted-foreground">Map a model name to the price model it uses. Add an alias only after you identify the actual model.</p>
        {aliases.map(([name, target], index) => (
          <div key={index} className="flex items-center gap-2">
            <Input className={small} placeholder="model name" value={name} onChange={(e) => setAliases(aliases.map((a, i) => (i === index ? [e.target.value, a[1]] : a)))} />
            <span className="text-muted-foreground">→</span>
            <Input className={small} placeholder="price model" value={target} onChange={(e) => setAliases(aliases.map((a, i) => (i === index ? [a[0], e.target.value] : a)))} />
            <Button size="icon-sm" variant="ghost" onClick={() => setAliases(aliases.filter((_, i) => i !== index))} aria-label="Remove alias">
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button size="xs" variant="outline" className="self-start" onClick={() => setAliases([...aliases, ["", ""]])}>
          <Plus /> Add alias
        </Button>
      </div>
    </Panel>
  );
}

function ToolsPanel({ draft, patch }: { draft: Config; patch: (p: Partial<Config>) => void }) {
  const tools = draft.tools;
  return (
    <Panel title="Programs" icon={Wrench} note="Empty paths search Homebrew, ~/.local/bin, and the system folders.">
      <div className="grid grid-cols-2 gap-3">
        <Field label="rsync" hint="rsync 3 from Homebrew is best for remote hosts.">
          <Input className={small} placeholder="/opt/homebrew/bin/rsync" value={tools.rsync ?? ""} onChange={(e) => patch({ tools: { ...tools, rsync: e.target.value } })} />
        </Field>
        <Field label="ssh">
          <Input className={small} placeholder="/usr/bin/ssh" value={tools.ssh ?? ""} onChange={(e) => patch({ tools: { ...tools, ssh: e.target.value } })} />
        </Field>
        <Field label="Extra PATH folders" hint="Comma-separated. Added in front of the search path for child processes." className="col-span-2">
          <Input
            className={small}
            value={(tools.extra_path ?? []).join(", ")}
            onChange={(e) => patch({ tools: { ...tools, extra_path: e.target.value.split(",") } })}
          />
        </Field>
        <Field label="Default include patterns" hint="Comma-separated rsync patterns for every file source." className="col-span-2">
          <Input className={small} placeholder="*.json, *.jsonl, *.jsonc, *.ndjson" value={(draft.include ?? []).join(", ")} onChange={(e) => patch({ include: e.target.value.split(",") })} />
        </Field>
      </div>
    </Panel>
  );
}

function bytes(n: number) {
  return n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

function DataPanel({ info, onChanged }: { info: AppInfo; onChanged: () => void }) {
  const [path, setPath] = useState(info.legacy?.config ?? "");
  const [legacy, setLegacy] = useState(info.legacy);
  const [copy, setCopy] = useState(true);
  const [state, setState] = useState<{ busy: boolean; message: string; error: boolean }>({ busy: false, message: "", error: false });
  const inspect = () => native.inspectLegacy(path).then(setLegacy, (e) => setState({ busy: false, message: String(e), error: true }));
  const run = async () => {
    setState({ busy: true, message: copy && legacy?.sessions ? "Copying sessions. This can take a minute." : "Importing settings…", error: false });
    try {
      await native.importLegacy(path, copy);
      setState({ busy: false, message: "Imported. A summary rebuild started.", error: false });
      onChanged();
    } catch (e) {
      setState({ busy: false, message: String(e), error: true });
    }
  };
  return (
    <Panel
      title="Data"
      icon={Database}
      actions={
        <Button size="xs" variant="outline" onClick={() => native.revealDataDir()}>
          Show in Finder
        </Button>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {[
          ["Folder", info.paths.data_dir],
          ["Settings", info.paths.config],
          ["Sessions", info.paths.sessions],
          ["Database", info.paths.database],
          ["Logs", info.paths.logs],
        ].map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="truncate font-mono" title={v}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-[11px] text-muted-foreground">Session files can contain credentials and private code. Protect this folder.</p>
      <div className="mt-4 border-t pt-3">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <CalendarClock className="size-3.5" /> Import from a tokpull.yaml setup
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          Converts the YAML settings, moves the API key from .env to the Keychain, and copies the collected sessions folder. The old setup is not changed.
          Remove its cron job after the import.
        </p>
        <div className="mt-2 flex gap-2">
          <Input className={small} placeholder="/path/to/tokpull.yaml" value={path} onChange={(e) => setPath(e.target.value)} onBlur={() => path && inspect()} />
          <Button size="sm" variant="outline" disabled={!path || state.busy} onClick={run}>
            Import
          </Button>
        </div>
        {legacy?.sessions && (
          <label className="mt-2 flex items-center gap-2 text-xs">
            <Checkbox checked={copy} onCheckedChange={(v) => setCopy(v === true)} />
            Copy {legacy.sessions} ({bytes(legacy.sessions_bytes)})
          </label>
        )}
        {state.message && <p className={cn("mt-2 text-xs", state.error ? "text-destructive" : "text-muted-foreground")}>{state.message}</p>}
      </div>
    </Panel>
  );
}

function RawPanel({ info, onChanged, dirty }: { info: AppInfo; onChanged: () => void; dirty: boolean }) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  const open = () => native.configText().then(setText, (e) => setError(String(e)));
  return (
    <Panel
      title="config.toml"
      icon={FileCode2}
      note="Edit the file directly. The app checks it before it saves."
      actions={
        text === undefined ? (
          <Button size="xs" variant="outline" onClick={open} disabled={dirty} title={dirty ? "Save or revert the form first" : undefined}>
            Edit file
          </Button>
        ) : (
          <>
            <Button size="xs" variant="ghost" onClick={() => setText(undefined)}>
              Close
            </Button>
            <Button
              size="xs"
              onClick={() =>
                native.saveConfigText(text).then(
                  () => {
                    setText(undefined);
                    setError("");
                    onChanged();
                  },
                  (e) => setError(String(e)),
                )
              }
            >
              Save file
            </Button>
          </>
        )
      }
    >
      {text !== undefined && (
        <textarea
          spellCheck={false}
          className="min-h-96 w-full rounded-md border bg-muted/40 p-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {error && <p className="mt-2 font-mono text-xs whitespace-pre-wrap text-destructive">{error}</p>}
      {text === undefined && <p className="text-xs text-muted-foreground">{info.paths.config}</p>}
    </Panel>
  );
}
