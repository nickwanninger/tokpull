import { useState, type ReactNode } from "react";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import { compact } from "@/lib/format";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";

/** Characters shown before "Show all". Tool output can be megabytes. */
const LIMIT = 20_000;
/** Longer text stays plain: Shiki runs on the main thread. */
const HIGHLIGHT_LIMIT = 50_000;

const EXTENSIONS: Record<string, string> = {
  ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
  py: "python", json: "json", yaml: "yaml", yml: "yaml", md: "markdown", css: "css", html: "html",
  sql: "sql", sh: "bash", bash: "bash", zsh: "bash", diff: "diff", patch: "diff",
};

/** A Shiki language for a file path, or "" for plain text. */
export const languageOf = (path: string) => EXTENSIONS[path.split(".").pop()?.toLowerCase() ?? ""] ?? "";

function useCut(text: string) {
  const [all, setAll] = useState(false);
  const cut = !all && text.length > LIMIT;
  const footer = cut ? (
    <CodeBlockFooter>
      <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setAll(true)}>
        Show all {compact(text.length)} characters
      </button>
    </CodeBlockFooter>
  ) : null;
  return { shown: cut ? text.slice(0, LIMIT) : text, footer };
}

function Frame({ title, copy, variant, footer, children }: { title?: ReactNode; copy: string; variant?: "default" | "destructive"; footer: ReactNode; children: ReactNode }) {
  return (
    <CodeBlock size="sm" variant={variant}>
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={copy} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {children}
      {footer}
    </CodeBlock>
  );
}

export function Code({ code, language = "", title, variant }: { code: string; language?: string; title?: ReactNode; variant?: "default" | "destructive" }) {
  const { shown, footer } = useCut(code);
  const lines = useHighlightedCode(shown, shown.length <= HIGHLIGHT_LIMIT ? language : "");
  return (
    <Frame title={title} copy={code} variant={variant} footer={footer}>
      <CodeBlockContent wrap className="max-h-80">
        {lines.map((line, i) => (
          <CodeBlockLine key={i}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </Frame>
  );
}

/** A unified diff. `+` and `-` lines use the added and removed line styles. */
export function Diff({ text, title }: { text: string; title?: ReactNode }) {
  const { shown, footer } = useCut(text);
  return (
    <Frame title={title} copy={text} footer={footer}>
      <CodeBlockContent wrap className="max-h-80">
        {shown.split("\n").map((line, i) => {
          const added = /^\+(?!\+\+)/.test(line);
          const removed = /^-(?!--)/.test(line);
          return (
            <CodeBlockLine key={i} variant={added ? "added" : removed ? "removed" : "default"} className={/^(@@|\*\*\*)/.test(line) ? "text-muted-foreground" : undefined}>
              {added || removed ? line.slice(1) : line}
            </CodeBlockLine>
          );
        })}
      </CodeBlockContent>
    </Frame>
  );
}
