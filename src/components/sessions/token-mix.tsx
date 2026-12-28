import { TOKEN_COLORS, TOKEN_LABELS } from "@/lib/colors";
import { compact } from "@/lib/format";
import { cn } from "@/lib/utils";

type Mix = { input: number; output: number; cache_read: number; cache_write: number };
const ORDER = ["cache_read", "cache_write", "input", "output"] as const;

export const hitLabel = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);

/** A thin bar of the four token kinds. */
export function TokenMix({ tokens, className }: { tokens: Mix; className?: string }) {
  const total = ORDER.reduce((sum, k) => sum + tokens[k], 0);
  return (
    <span
      className={cn("flex h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}
      title={ORDER.map((k) => `${TOKEN_LABELS[k]}: ${compact(tokens[k])}`).join("\n")}
    >
      {total > 0 && ORDER.map((k) => <i key={k} className="h-full" style={{ width: `${(tokens[k] / total) * 100}%`, background: TOKEN_COLORS[k] }} />)}
    </span>
  );
}
