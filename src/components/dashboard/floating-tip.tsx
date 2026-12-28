import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Swatch } from "./panel";

export interface TipContent {
  title: ReactNode;
  rows: { label: ReactNode; value: ReactNode; color?: string }[];
}

/** Tooltip that follows the pointer. */
export function useFloatingTip() {
  const [state, setState] = useState<{ x: number; y: number; content: TipContent } | null>(null);
  const show = (e: { clientX: number; clientY: number }, content: TipContent) =>
    setState({ x: e.clientX, y: e.clientY, content });
  const hide = () => setState(null);
  const node = state
    ? createPortal(
        <div
          className="pointer-events-none fixed z-50 min-w-40 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-lg"
          style={{
            left: Math.min(state.x + 14, innerWidth - 260),
            top: Math.min(state.y + 14, innerHeight - 40 - state.content.rows.length * 20),
          }}
        >
          <div className="mb-1 font-medium">{state.content.title}</div>
          <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-0.5">
            {state.content.rows.map((r, i) => (
              <div key={i} className="contents">
                {r.color ? <Swatch color={r.color} /> : <span />}
                <span className="text-muted-foreground">{r.label}</span>
                <span className="tabular text-right font-mono">{r.value}</span>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )
    : null;
  return { show, hide, node };
}
