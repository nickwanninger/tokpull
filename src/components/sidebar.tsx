import {
  Activity,
  Boxes,
  Calculator,
  FolderGit2,
  Gauge,
  History,
  LayoutDashboard,
  Play,
  Receipt,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Trophy,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { View } from "@/lib/aggregate";
import { isNative } from "@/lib/native";
import { cn } from "@/lib/utils";

export const VIEW_META: Record<View, { label: string; icon: LucideIcon; color: string }> = {
  overview: { label: "Overview", icon: LayoutDashboard, color: "var(--palette-blue)" },
  projects: { label: "Projects", icon: FolderGit2, color: "var(--palette-amber)" },
  sessions: { label: "Sessions", icon: History, color: "var(--palette-indigo)" },
  hosts: { label: "Hosts", icon: Server, color: "var(--palette-teal)" },
  models: { label: "Models", icon: Boxes, color: "var(--palette-cobalt)" },
  prices: { label: "API Prices", icon: Receipt, color: "var(--palette-orange)" },
  "what-if": { label: "What If", icon: Calculator, color: "var(--palette-green)" },
  benchmarks: { label: "Benchmarks", icon: Trophy, color: "var(--palette-violet)" },
  activity: { label: "Activity", icon: Activity, color: "var(--palette-rose)" },
  tools: { label: "Tools", icon: Wrench, color: "var(--palette-steel)" },
  limits: { label: "Limits", icon: Gauge, color: "var(--palette-red)" },
  data: { label: "Data status", icon: ShieldCheck, color: "var(--palette-jade)" },
  sync: { label: "Sync", icon: RefreshCw, color: "var(--palette-azure)" },
  settings: { label: "Settings", icon: Settings, color: "var(--palette-slate)" },
};

/** Views that do not read the usage database. */
export const APP_VIEWS: View[] = ["sync", "settings"];

const GROUPS: View[][] = [
  ["overview", "projects", "sessions", "hosts"],
  isNative ? ["models", "prices", "what-if", "benchmarks"] : ["models", "benchmarks"],
  ["activity", "tools", "limits"],
  ["data", ...(isNative ? APP_VIEWS : [])],
];

export function Sidebar({
  collapsed,
  view,
  onView,
  badges,
  status,
  onSyncNow,
  syncRunning,
}: {
  collapsed: boolean;
  view: View;
  onView: (v: View) => void;
  badges: Partial<Record<View, number>>;
  status?: ReactNode;
  onSyncNow?: () => void;
  syncRunning?: boolean;
}) {
  const item = (Icon: LucideIcon, label: string, onClick: () => void, active = false, badge?: number, trailing?: ReactNode, color = "var(--palette-slate)") => {
    const button = (
      <button
        type="button"
        onClick={onClick}
        aria-label={collapsed ? label : undefined}
        aria-current={active ? "page" : undefined}
        style={active ? { backgroundColor: color } : undefined}
        className={cn(
          "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
          active ? "sidebar-color font-medium text-white" : "text-foreground/80 hover:bg-foreground/5 hover:text-foreground",
          collapsed && "justify-center px-0",
          trailing && "flex-1",
        )}
      >
        <span
          className={cn("grid size-[18px] shrink-0 place-items-center rounded-[5px] text-white", !active && "sidebar-color")}
          style={active ? undefined : { backgroundColor: color }}
        >
          <Icon className={active ? "size-3.5" : "size-3"} strokeWidth={2} />
        </span>
        {!collapsed && <span className="truncate">{label}</span>}
        {!collapsed && badge ? <span className="tabular ml-auto rounded-sm bg-warning-surface px-1 font-mono text-[10px] text-warning">{badge}</span> : null}
      </button>
    );
    const row = trailing ? (
      <div className="flex w-full items-center gap-0.5">{button}{trailing}</div>
    ) : button;
    return collapsed ? (
      <Tooltip key={label}>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    ) : (
      <div key={label}>{row}</div>
    );
  };
  return (
    <aside id="dashboard-sidebar" className={cn("flex min-h-0 shrink-0 flex-col border-r py-2 transition-[width] motion-reduce:transition-none", collapsed ? "w-13" : "w-52")}>
      <nav aria-label="Dashboard" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-none px-2.5 py-1">
        {GROUPS.map(group => (
          <div key={group[0]} className="flex flex-col gap-0.5">
            {group.map((v) =>
              item(
                VIEW_META[v].icon,
                VIEW_META[v].label,
                () => onView(v),
                view === v,
                badges[v],
                !collapsed && v === "sync" && onSyncNow ? (
                  <button
                    type="button"
                    aria-label="Sync now"
                    title={syncRunning ? "Sync is running" : "Sync now"}
                    disabled={syncRunning}
                    onClick={onSyncNow}
                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground disabled:opacity-50"
                  >
                    {syncRunning ? <RefreshCw className="size-3.5 animate-spin" /> : <Play className="size-3.5" strokeWidth={1.6} />}
                  </button>
                ) : undefined,
                VIEW_META[v].color,
              ),
            )}
          </div>
        ))}
      </nav>
      {status && !collapsed && <div className="mx-2.5 border-t px-1 py-2 text-[11px] text-muted-foreground">{status}</div>}
    </aside>
  );
}
