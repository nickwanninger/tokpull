/**
 * The transcript, built from the shadcn AI Elements parts: Message and Bubble
 * for turns, Trace for thinking and tool calls, Code Block for input and output.
 *
 * A transcript is a record, not a live chat: no call is running. A call
 * without a result shows as "pending"; a failed call shows as "error".
 */
import { AlertTriangle, Bot, Brain, FilePen, FileText, Globe, Search, Sparkles, SquareTerminal, Wrench } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ModelIcon } from "@/components/provider-icon";
import { activityLabel, groupTurns, isActivity } from "@/lib/transcript/profile";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { compact, money } from "@/lib/format";
import type { Block, Turn, Usage } from "@/lib/transcript";
import { hitRate } from "@/lib/transcript/parse";
import { Code, Diff, languageOf } from "./code";
import { Markdown } from "./markdown";
import { hitLabel } from "./token-mix";

type Tool = Extract<Block, { type: "tool" }>;

export interface ViewOptions {
  thinking: boolean;
  context: boolean;
  /** Open tool calls on first render. */
  expand: boolean;
}

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";

function Images({ srcs }: { srcs: string[] }) {
  if (!srcs.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {srcs.map((src, i) => (
        <a key={i} href={src} target="_blank" rel="noreferrer">
          <img src={src} alt="" className="max-h-48 max-w-full rounded-md border object-contain" />
        </a>
      ))}
    </div>
  );
}

// ---------- Tool calls ----------

const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === "string" ? v : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(" ") : undefined);
const SUMMARY_KEYS = ["command", "cmd", "file_path", "path", "pattern", "query", "url", "description", "prompt", "skill", "name"];
const SHELL = /bash|shell|exec|command|terminal/i;

/** One line that says what the call does. */
function toolSummary(tool: Tool): string {
  if (typeof tool.input === "string") return firstLine(tool.input);
  const input = record(tool.input);
  for (const key of SUMMARY_KEYS) {
    const v = text(input[key]);
    if (v?.trim()) return firstLine(v);
  }
  const json = JSON.stringify(tool.input);
  return json && json !== "{}" ? json : "";
}

/** A unified diff for edit tools, from the harness diff or from the call input. */
function toolDiff(tool: Tool): string | undefined {
  if (tool.diff) return tool.diff;
  if (typeof tool.input === "string" && tool.input.includes("*** Begin Patch")) return tool.input;
  const input = record(tool.input);
  const edits = Array.isArray(input.edits) ? input.edits.map(record) : [input];
  const pairs = edits.filter((e) => typeof e.old_string === "string" && typeof e.new_string === "string");
  if (!pairs.length) return undefined;
  const lines = (prefix: string, s: unknown) => String(s).split("\n").map((l) => prefix + l);
  return pairs.map((e) => [...lines("-", e.old_string), ...lines("+", e.new_string)].join("\n")).join("\n@@\n");
}

function toolIcon(name: string) {
  const n = name.toLowerCase();
  if (SHELL.test(n)) return SquareTerminal;
  if (/edit|write|patch|replace/.test(n)) return FilePen;
  if (/read|view|cat/.test(n)) return FileText;
  if (/grep|glob|search|find/.test(n)) return Search;
  if (/web|fetch|url/.test(n)) return Globe;
  if (/agent|task/.test(n)) return Bot;
  return Wrench;
}

/** The call input: a diff, a shell command, file content, or JSON. */
function ToolInput({ tool }: { tool: Tool }) {
  const diff = toolDiff(tool);
  const input = record(tool.input);
  const path = text(input.file_path) ?? text(input.path);
  if (diff) return <Diff text={diff} title={path ?? "Patch"} />;
  if (typeof tool.input === "string") return <Code code={tool.input} title="Input" />;
  const command = text(input.command) ?? text(input.cmd);
  if (command && SHELL.test(tool.name)) return <Code code={command} language="bash" title="Command" />;
  if (typeof input.content === "string" && path) return <Code code={input.content} language={languageOf(path)} title={path} />;
  return <Code code={JSON.stringify(tool.input, null, 2) ?? ""} language="json" title="Input" />;
}

function ToolCall({ tool, options }: { tool: Tool; options: ViewOptions }) {
  const Icon = toolIcon(tool.name);
  const status = !tool.result ? "pending" : tool.result.error ? "error" : undefined;
  const result = tool.result;
  return (
    <TraceCollapsible defaultOpen={options.expand}>
      <TraceCollapsibleTrigger>
        <TraceLine status={status} className="text-xs">
          <TraceIcon>
            <Icon />
          </TraceIcon>
          <TraceTitle>
            <span className="font-medium">{tool.name}</span> <span className="font-mono opacity-80">{toolSummary(tool)}</span>
          </TraceTitle>
          {tool.agent && <TraceDescription>{tool.agent.length} turns</TraceDescription>}
          {status === "error" && <TraceDescription className="text-destructive">error</TraceDescription>}
          {status === "pending" && <TraceDescription>no result</TraceDescription>}
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">
        <ToolInput tool={tool} />
        {tool.agent && <Turns turns={tool.agent} options={options} />}
        {result?.text && <Code code={result.text} title={result.error ? "Error" : "Result"} variant={result.error ? "destructive" : "default"} />}
        {result && <Images srcs={result.images} />}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function Thinking({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine className="text-xs">
          <TraceIcon>
            <Brain />
          </TraceIcon>
          <TraceTitle className="italic">{firstLine(text)}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Markdown text={text} className="text-xs" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

// ---------- Turns ----------

/** Text runs show as Markdown; each run of thinking and tool calls shows as one Trace. */
function AgentBlocks({ blocks, options }: { blocks: Block[]; options: ViewOptions }) {
  const groups: (Block | Block[])[] = [];
  for (const b of blocks) {
    if (b.type === "thinking" && (!options.thinking || !b.text.trim())) continue;
    if (b.type === "tool" || b.type === "thinking") {
      const last = groups[groups.length - 1];
      if (Array.isArray(last)) last.push(b);
      else groups.push([b]);
    } else groups.push(b);
  }
  return groups.map((g, i) =>
    Array.isArray(g) ? (
      <Activity key={i} blocks={g} options={options} />
    ) : g.type === "text" ? (
      <Markdown key={i} text={g.text} className="text-sm leading-6 [overflow-wrap:anywhere]" />
    ) : g.type === "image" ? (
      <Images key={i} srcs={[g.src]} />
    ) : null,
  );
}

const clock = (time?: string) =>
  time ? new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

function usageText(usage: Usage) {
  const parts = [
    `in ${compact(usage.input)}`,
    `out ${compact(usage.output)}${usage.reasoning ? ` (${compact(usage.reasoning)} reasoning)` : ""}`,
    `cache ${compact(usage.cache_read)} read · ${compact(usage.cache_write)} write`,
    `hit ${hitLabel(hitRate(usage))}`,
  ];
  if (usage.cost !== undefined) parts.push(money(usage.cost));
  return parts.join("  ·  ");
}

function UserTurn({ turn, options }: { turn: Extract<Turn, { kind: "user" }>; options: ViewOptions }) {
  const tools = turn.blocks.filter((b): b is Tool => b.type === "tool");
  return (
    <Message align="end">
      <MessageContent>
        {turn.blocks.some((b) => b.type === "text" || b.type === "image") && (
          <Bubble variant="muted" align="end" title={clock(turn.time)}>
            <BubbleContent className="flex flex-col gap-2">
              {turn.blocks.map((b, i) =>
                b.type === "text" ? (
                  <p key={i} className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">
                    {b.text}
                  </p>
                ) : b.type === "image" ? (
                  <Images key={i} srcs={[b.src]} />
                ) : null,
              )}
            </BubbleContent>
          </Bubble>
        )}
        {tools.length > 0 && (
          <Trace className="items-end">
            {tools.map((t, i) => (
              <ToolCall key={i} tool={t} options={options} />
            ))}
          </Trace>
        )}
      </MessageContent>
    </Message>
  );
}

/** Text that the harness injected: instructions, context, system prompt. */
function ContextTurn({ turn }: { turn: Extract<Turn, { kind: "user" }> }) {
  const body = turn.blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n\n");
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine className="text-xs">
            <TraceIcon>
              <Sparkles />
            </TraceIcon>
            <TraceTitle>
              <span className="font-medium">{turn.meta}</span> <span className="opacity-80">{firstLine(body)}</span>
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Code code={body} title={turn.meta} />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function EventTurn({ turn }: { turn: Extract<Turn, { kind: "event" }> }) {
  const label: ReactNode = (
    <>
      {turn.label}
      {turn.time && <span className="opacity-70"> · {clock(turn.time)}</span>}
    </>
  );
  const rule = <span className="h-px flex-1 bg-border" />;
  if (!turn.detail) {
    return (
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        {rule}
        {label}
        {rule}
      </div>
    );
  }
  return (
    <TraceCollapsible>
      <div className="flex items-center gap-3">
        {rule}
        <TraceCollapsibleTrigger className="text-[11px]">{label}</TraceCollapsibleTrigger>
        {rule}
      </div>
      <TraceCollapsibleContent>
        <Code code={turn.detail} title={turn.label} />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function Summary({ blocks }: { blocks: Block[] }) {
  const { label, failures } = activityLabel(blocks);
  return (
    <span className="text-xs text-muted-foreground">
      {label}{failures > 0 && <span className="ml-2 text-destructive">{failures} failed</span>}
    </span>
  );
}

function Activity({ blocks, options }: { blocks: Block[]; options: ViewOptions }) {
  const [open, setOpen] = useState(options.expand);
  const hasTools = blocks.some(b => b.type === "tool");
  return (
    <div>
      {hasTools && !options.expand && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="group flex items-center gap-2">
          <Summary blocks={blocks} /><span className="text-xs text-muted-foreground">{open ? "−" : "+"}</span>
        </button>
      )}
      {(open || !hasTools) && (
        <Trace>
          {blocks.map((b, j) => b.type === "tool" ? <ToolCall key={j} tool={b} options={options} /> : b.type === "thinking" ? <Thinking key={j} text={b.text} /> : null)}
        </Trace>
      )}
    </div>
  );
}

function TurnView({ turn, options }: { turn: Turn; options: ViewOptions }) {
  if (turn.kind === "event") return <EventTurn turn={turn} />;
  if (turn.kind === "user") return turn.meta ? <ContextTurn turn={turn} /> : <UserTurn turn={turn} options={options} />;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {turn.error && <span className="flex items-center gap-1 text-xs text-destructive"><AlertTriangle className="size-3" />{turn.error}</span>}
      <AgentBlocks blocks={turn.blocks} options={options} />
      <MessageFooter className="flex-wrap items-center gap-1.5 px-0 text-[11px] font-normal text-muted-foreground" title={turn.usage && usageText(turn.usage)}>
        {turn.model && <ModelIcon model={turn.model} className="size-3" fallback={false} />}
        <span>{turn.model ?? "Assistant"} · {clock(turn.time)}</span>
        {turn.usage && options.context && <span>{usageText(turn.usage)}</span>}
      </MessageFooter>
    </div>
  );
}

type Jump = { key: string };

const TurnGroup = memo(function TurnGroup({ turns, options, anchors, jump }: {
  turns: Turn[]; options: ViewOptions; anchors: boolean; jump?: Jump;
}) {
  const first = turns[0];
  const activity = isActivity(first);
  const [open, setOpen] = useState(options.expand);
  const target = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!jump) return;
    setOpen(true);
    const frame = requestAnimationFrame(() => target.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [jump]);
  const blocks = activity ? turns.flatMap(t => t.kind === "assistant" ? t.blocks : []) : [];
  return (
    <div className="min-w-0" data-turn={anchors && activity && !open ? first.key : undefined}>
      {activity && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
          <Summary blocks={blocks} />{open ? "−" : "+"}
        </button>
      )}
      {(!activity || open) && turns.map(turn => (
        <div key={turn.key} ref={turn.key === jump?.key ? target : undefined}
          data-selected={turn.key === jump?.key ? "" : undefined}
          data-turn={anchors && turn.kind === "assistant" ? turn.key : undefined}
          className="scroll-mt-6 rounded-lg [contain-intrinsic-size:auto_84px] [content-visibility:auto] data-[selected]:bg-muted/60 data-[selected]:ring-4 data-[selected]:ring-muted/60">
          {activity ? turn.kind === "assistant" && (
            <div className="my-3 border-l pl-3">
              <Trace>
                {turn.blocks.map((b, i) => b.type === "tool" ? <ToolCall key={i} tool={b} options={options} /> :
                  b.type === "thinking" && options.thinking ? <Thinking key={i} text={b.text} /> : null)}
              </Trace>
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                {turn.model && <ModelIcon model={turn.model} className="size-3" fallback={false} />}
                <span>{turn.model} · {clock(turn.time)} {turn.usage && usageText(turn.usage)}</span>
              </div>
            </div>
          ) : <TurnView turn={turn} options={options} />}
        </div>
      ))}
    </div>
  );
});

export const Turns = memo(function Turns({ turns, options, anchors = false, jump }: {
  turns: Turn[]; options: ViewOptions; anchors?: boolean; jump?: Jump;
}) {
  const groups = useMemo(() => groupTurns(turns, options.context), [turns, options.context]);
  return (
    <div className="flex flex-col gap-6">
      {groups.map(group => (
        <TurnGroup key={group[0].key} turns={group} options={options} anchors={anchors}
          jump={jump && group.some(t => t.key === jump.key) ? jump : undefined} />
      ))}
    </div>
  );
});

/** Text that the session search looks in. */
export function turnText(turn: Turn): string {
  if (turn.kind === "event") return `${turn.label}\n${turn.detail ?? ""}`;
  const parts: string[] = [];
  for (const b of turn.blocks) {
    if (b.type === "text" || b.type === "thinking") parts.push(b.text);
    else if (b.type === "tool") {
      parts.push(b.name, typeof b.input === "string" ? b.input : (JSON.stringify(b.input) ?? ""), b.result?.text ?? "");
      for (const t of b.agent ?? []) parts.push(turnText(t));
    }
  }
  return parts.join("\n");
}

