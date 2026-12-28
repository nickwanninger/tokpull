/**
 * One message format for all harnesses. The adapters in this folder convert
 * the collected session files into it when the user opens a session. Nothing
 * here is stored: the source files stay the only copy.
 *
 * Spend totals come from usage.db. The token counts and costs here are what
 * the source file records for each request, for display only.
 */

/** Tokens of one request. `input` excludes cached tokens in every harness, as in usage.db. */
export interface Usage {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  /** Reasoning tokens, when the harness reports them apart from output. */
  reasoning?: number;
  /** Cost in dollars, when the source file records it (Pi). */
  cost?: number;
}

export interface ToolResult {
  text: string;
  /** Data URLs or image URLs. */
  images: string[];
  error: boolean;
}

export type Block =
  | { type: "text"; text: string }
  /** `text` is empty when the reasoning is encrypted or hidden. */
  | { type: "thinking"; text: string }
  | { type: "image"; src: string }
  | {
      type: "tool";
      id: string;
      name: string;
      input: unknown;
      result?: ToolResult;
      /** A unified diff, when the harness records one for an edit. */
      diff?: string;
      /** Turns of a subagent that this call started. */
      agent?: Turn[];
    };

export type Turn =
  | {
      kind: "user";
      key: string;
      time?: string;
      blocks: Block[];
      /** Set when the harness injected this message (context, instructions). The value is a short label. */
      meta?: string;
    }
  | {
      kind: "assistant";
      key: string;
      time?: string;
      model?: string;
      usage?: Usage;
      blocks: Block[];
      /** The request failed or the user stopped it. */
      error?: string;
    }
  | {
      kind: "event";
      key: string;
      time?: string;
      label: string;
      detail?: string;
    };

export interface Transcript {
  turns: Turn[];
  /** Notes about the files: unreadable lines, copies that differ, branches not shown. */
  warnings: string[];
}

export interface SourceText {
  path: string;
  text: string;
}

export type Json = Record<string, unknown>;
