import { Children, isValidElement, memo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { Code } from "./code";

/**
 * Agent text as Markdown (CommonMark and GFM: tables, task lists, strikethrough).
 *
 * Session text is not trusted: raw HTML stays text (react-markdown does not
 * render it), links do not load in the app window, and images show as links
 * (the CSP blocks remote images).
 */
const components: Components = {
  // Fenced code: highlighted Code Block with the language as its title.
  pre: ({ children }) => {
    const child = Children.toArray(children)[0];
    const props = isValidElement<{ className?: string; children?: ReactNode }>(child) ? child.props : {};
    const language = /language-(\S+)/.exec(props.className ?? "")?.[1] ?? "";
    return <Code code={String(props.children ?? "")} language={language} title={language || undefined} />;
  },
  a: ({ href, children }) => (
    <a href={href} title={href} onClick={(e) => e.preventDefault()} className="cursor-default text-primary underline decoration-primary/40 underline-offset-2">
      {children}
    </a>
  ),
  img: ({ src, alt }) => (
    <span className="font-mono text-xs text-muted-foreground" title={typeof src === "string" ? src : undefined}>
      [image{alt ? `: ${alt}` : ""}]
    </span>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-max min-w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  input: ({ checked }) => <input type="checkbox" checked={!!checked} readOnly disabled className="mr-1.5 align-middle" />,
};

const styles = cn(
  "min-w-0 text-[13px] leading-relaxed break-words",
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
  "[&_p]:my-2",
  "[&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold",
  "[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-[15px] [&_h2]:font-semibold",
  "[&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:text-sm [&_h3]:font-semibold",
  "[&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:text-[13px] [&_h4]:font-semibold",
  "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_li>ul]:my-0.5 [&_li>ol]:my-0.5",
  "[&_li:has(>input)]:list-none [&_ul:has(>li>input)]:pl-1",
  "[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_hr]:my-3 [&_hr]:border-border",
  "[&_strong]:font-semibold [&_del]:text-muted-foreground",
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-px [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12px]",
  "[&_[data-slot=code-block]]:my-2",
  "[&_th]:border [&_th]:bg-muted/50 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_td]:align-top",
);

const plugins = [remarkGfm];

/** Memoized: a long session has thousands of blocks, and the view options re-render all turns. */
export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn(styles, className)}>
      <ReactMarkdown remarkPlugins={plugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
