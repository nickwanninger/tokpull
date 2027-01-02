import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Grid cell with a compact header. `className` sets the column span. */
export function Panel({
  title,
  icon: Icon,
  note,
  actions,
  footer,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  icon?: LucideIcon;
  note?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("dashboard-card card-gradient flex min-w-0 flex-col bg-card", className)}>
      <header className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3">
        <h2 className="flex items-center gap-1.5 text-sm font-medium tracking-tight">
          {Icon && <Icon className="size-3.5 text-muted-foreground" />}
          {title}
        </h2>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
        {actions && <div className="ml-auto flex items-center gap-1.5">{actions}</div>}
      </header>
      <div className={cn("flex min-h-0 flex-1 flex-col px-4 pt-2 pb-4", bodyClassName)}>{children}</div>
      {footer && <footer className="px-4 pb-3 text-[11px] text-muted-foreground">{footer}</footer>}
    </section>
  );
}

export function Empty({ label = "No data in this range" }: { label?: string }) {
  return (
    <div className="flex h-full min-h-32 items-center justify-center text-xs text-muted-foreground">{label}</div>
  );
}

export function Swatch({ color, className }: { color: string; className?: string }) {
  return <i aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: color }} />;
}

/** Legend row. Labels use text color; the swatch or icon carries identity. */
export function Legend({
  items,
  onSelect,
}: {
  items: { key: string; label: string; color: string; dashed?: boolean; icon?: ReactNode }[];
  onSelect?: (key: string) => void;
}) {
  return (
    <div className="mt-2 flex max-h-24 shrink-0 flex-wrap overflow-y-auto gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {items.map((i) => {
        const mark = i.dashed ? (
          <span className="inline-flex items-center gap-1">
            <i aria-hidden className="inline-block w-3 border-t-2 border-dashed" style={{ borderColor: i.color }} />
            {i.icon}
          </span>
        ) : (
          i.icon ?? <Swatch color={i.color} />
        );
        return onSelect ? (
          <button
            key={i.key}
            type="button"
            onClick={() => onSelect(i.key)}
            className="flex max-w-56 items-center gap-1.5 truncate rounded px-0.5 hover:text-foreground"
            title={`Filter to ${i.label}`}
          >
            {mark}
            <span className="truncate">{i.label}</span>
          </button>
        ) : (
          <span key={i.key} className="flex items-center gap-1.5">
            {mark}
            {i.label}
          </span>
        );
      })}
    </div>
  );
}
