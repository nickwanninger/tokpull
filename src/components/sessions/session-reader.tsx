import { ArrowLeft, FileWarning, Loader2, PanelRight, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useViewState } from "@/hooks/use-view-state";
import { usePriceCatalog } from "@/hooks/use-price-catalog";
import { HarnessIcon, ModelIcon } from "@/components/provider-icon";
import { Profiler } from "./session-profiler";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { COST_LABELS, spendOf, type CostMode } from "@/lib/aggregate";
import { profile } from "@/lib/transcript/profile";
import { compact, count, money } from "@/lib/format";
import { isNative, type Config } from "@/lib/native";
import { normalizePath } from "@/lib/projects";
import { hasTranscript, loadTranscript, type LoadedTranscript } from "@/lib/transcript";
import { hitRate } from "@/lib/transcript/parse";
import type { SessionRow } from "@/lib/types";
import { duration, formatDuration } from "./session-table";
import { hitLabel, TokenMix } from "./token-mix";
import { Turns, turnText, type ViewOptions } from "./transcript-view";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; transcript: LoadedTranscript };

function useTranscript(session: SessionRow): State {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    if (!hasTranscript(session.harness)) {
      setState({ status: "error", message: `The collected ${session.harness} files hold usage only, not the conversation.` });
      return;
    }
    if (!isNative) {
      setState({ status: "error", message: "Transcripts are available in the desktop app only." });
      return;
    }
    let live = true;
    setState({ status: "loading" });
    loadTranscript(session.harness, session.sources, session.id).then(
      (transcript) => live && setState({ status: "ready", transcript }),
      (e) => live && setState({ status: "error", message: String(e instanceof Error ? e.message : e) }),
    );
    return () => {
      live = false;
    };
  }, [session]);
  return state;
}

export function SessionReader({ session, mode, pricing, onBack }: {
  session: SessionRow;
  mode: CostMode;
  pricing?: Config["pricing"];
  onBack: () => void;
}) {
  const state = useTranscript(session);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useViewState<ViewOptions>("reader.options", { thinking: false, context: false, expand: false });
  const [jump, setJump] = useState<{ key: string }>();
  const [sidebar, setSidebar] = useViewState("reader.profile", true);
  const viewport = useRef<HTMLDivElement>(null);
  const transcript = state.status === "ready" ? state.transcript : undefined;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const turns = transcript?.turns ?? [];
    if (q) return turns.filter(t => turnText(t).toLowerCase().includes(q));
    return turns;
  }, [transcript, query]);
  const models = useMemo(() => {
    const names = new Set(session.models);
    for (const t of transcript?.turns ?? []) {
      if (t.kind !== "assistant") continue;
      if (t.model) names.add(t.model);
      for (const b of t.blocks) if (b.type === "tool") {
        for (const agent of b.agent ?? []) if (agent.kind === "assistant" && agent.model) names.add(agent.model);
      }
    }
    return [...names];
  }, [session, transcript]);
  const { catalog, error } = usePriceCatalog(models, transcript ? pricing : undefined);
  const points = useMemo(() => profile(shown, catalog), [shown, catalog]);
  const visibleOptions = useMemo(() => query.trim() ? { ...options, context: true, thinking: true } : options, [options, query]);
  const toggle = (key: keyof ViewOptions, label: string) => (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Switch size="sm" disabled={!!query.trim() && key !== "expand"} checked={visibleOptions[key]}
        onCheckedChange={(v) => setOptions((o) => ({ ...o, [key]: v }))} />
      {label}
    </label>
  );
  const t = session.tokens;
  return (
    <main aria-label="Session" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 text-sm">
        <button type="button" onClick={onBack} className="flex items-center gap-1 rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <ArrowLeft className="size-4" /> Back
        </button>
        <h2 className="min-w-24 flex-1 truncate font-medium" title={session.cwd ?? undefined}>
          {normalizePath(session.cwd)} <span className="text-muted-foreground">{session.branch}</span>
        </h2>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <HarnessIcon harness={session.harness} className="size-3.5" />
          {session.harness} · {session.host}
        </span>
        <span className="tabular font-medium" title={COST_LABELS[mode]}>{money(spendOf(mode)(session))}</span>
        <button type="button" onClick={() => setSidebar(!sidebar)} aria-expanded={sidebar} className="flex items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted">
          <PanelRight className="size-4" /> Profile
        </button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="relative min-w-36 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} type="search" onChange={e => { setJump(undefined); setQuery(e.target.value); viewport.current?.scrollTo(0, 0); }}
                aria-label="Find in session" placeholder="Find in session" className="h-8 max-w-64 border-0 bg-muted pl-8 text-xs shadow-none" />
            </div>
            {toggle("thinking", "Thinking")}
            {toggle("context", "Context")}
            {toggle("expand", "Expand tools")}
          </div>
          <div ref={viewport} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="mx-auto max-w-[48rem] px-6 pt-3 pb-20">
              {state.status === "loading" && <p className="flex items-center gap-2 text-sm"><Loader2 className="size-4" /> Reading session files</p>}
              {state.status === "error" && <p role="alert" className="flex items-center gap-2 text-sm"><FileWarning className="size-4" />{state.message}</p>}
              {transcript && (
                <>
                  {query.trim() && <p className="mb-4 text-xs text-muted-foreground" aria-live="polite">{shown.length} matching turns</p>}
                  <Turns key={String(options.expand)} turns={shown} options={visibleOptions} jump={jump} anchors />
                  {transcript.warnings.map((w, i) => <p key={i} className="mt-3 text-xs text-warning">{w}</p>)}
                </>
              )}
            </div>
          </div>
        </div>
        {sidebar && (
          <aside aria-label="Session profile" className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-l bg-muted/30 p-4 text-xs xl:w-64">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-medium">Session</h3>
                <span className="text-muted-foreground">{formatDuration(duration(session))}</span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="tabular text-xl font-medium">{compact(t.total)} tokens</span>
                <span className="text-muted-foreground">{hitLabel(hitRate(t))} hit</span>
              </div>
              <TokenMix tokens={t} />
              <div className="flex justify-between text-muted-foreground">
                <span>{count(session.requests)} requests</span><span>{count(session.tool_calls)} calls</span>
              </div>
            </div>
            {points.length > 0 && <Profiler key={query} points={points} viewport={viewport} onJump={key => setJump({ key })} />}
            {error && <p className="text-warning">API prices unavailable.</p>}
            <details className="border-t pt-3 text-muted-foreground">
              <summary className="cursor-pointer">Session details</summary>
              <div className="mt-2 space-y-2 break-words">
                <p>{session.start && new Date(session.start).toLocaleString()}</p>
                <p className="select-all">{session.id}</p>
                {session.models.length > 0 && (
                  <div className="flex flex-wrap gap-x-2 gap-y-1">
                    {session.models.map((m) => (
                      <span key={m} className="inline-flex items-center gap-1 font-mono text-[11px]">
                        <ModelIcon model={m} className="size-3" />
                        {m}
                      </span>
                    ))}
                  </div>
                )}
                <p>{COST_LABELS[mode]} · {count(t.input)} uncached input · {count(t.output)} output · {count(t.cache_read)} cache read · {count(t.cache_write)} cache write</p>
                <p>Session totals use the database. The profile uses the session files. Totals can differ.</p>
                <p>Estimates use current standard rates. Missing cache rates use the input rate.</p>
                {transcript?.files.map(f => <p key={f.source + f.path}>{f.source}/{f.path} · {compact(f.bytes)}B</p>)}
              </div>
            </details>
          </aside>
        )}
      </div>
    </main>
  );
}
