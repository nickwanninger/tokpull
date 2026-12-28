import {
  Activity,
  Boxes,
  Calculator,
  FolderGit2,
  Gauge,
  History,
  LayoutDashboard,
  Monitor,
  Moon,
  Receipt,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Trophy,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { View } from "@/lib/aggregate";
import { isNative } from "@/lib/native";
import type { ThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

export const VIEW_META: Record<View, { label: string; icon: LucideIcon }> = {
  overview: { label: "Overview", icon: LayoutDashboard },
  projects: { label: "Projects", icon: FolderGit2 },
  sessions: { label: "Sessions", icon: History },
  hosts: { label: "Hosts", icon: Server },
  models: { label: "Models", icon: Boxes },
  prices: { label: "API Prices", icon: Receipt },
  "what-if": { label: "What If", icon: Calculator },
  benchmarks: { label: "Benchmarks", icon: Trophy },
  activity: { label: "Activity", icon: Activity },
  tools: { label: "Tools", icon: Wrench },
  limits: { label: "Limits", icon: Gauge },
  data: { label: "Data status", icon: ShieldCheck },
  sync: { label: "Sync", icon: RefreshCw },
  settings: { label: "Settings", icon: Settings },
};

/** Views that do not read the usage database. */
export const APP_VIEWS: View[] = ["sync", "settings"];

const THEMES: { mode: ThemeMode; label: string; icon: LucideIcon }[] = [
  { mode: "light", label: "Light", icon: Sun },
  { mode: "dark", label: "Dark", icon: Moon },
  { mode: "system", label: "System", icon: Monitor },
];

const GROUPS: View[][] = [
  ["overview"],
  ["projects", "sessions", "hosts"],
  isNative ? ["models", "prices", "what-if", "benchmarks", "activity", "tools", "limits"] : ["models", "benchmarks", "activity", "tools", "limits"],
  ["data"],
  ...(isNative ? [APP_VIEWS] : []),
];

export function Sidebar({
  collapsed,
  view,
  onView,
  theme,
  onTheme,
  badges,
  status,
  onSyncNow,
  syncRunning,
}: {
  collapsed: boolean;
  view: View;
  onView: (v: View) => void;
  theme: ThemeMode;
  onTheme: (mode: ThemeMode) => void;
  badges: Partial<Record<View, number>>;
  status?: ReactNode;
  onSyncNow?: () => void;
  syncRunning?: boolean;
}) {
  const item = (icon: LucideIcon, label: string, onClick: () => void, active = false, badge?: number, trailing?: ReactNode) => {
    const Icon = icon;
    const button = (
      <button
        type="button"
        onClick={onClick}
        aria-label={collapsed ? label : undefined}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
          active ? "bg-foreground/10 font-medium text-foreground" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
          collapsed && "justify-center px-0",
          trailing && "flex-1",
        )}
      >
        <Icon className="size-4 shrink-0" />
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
    <aside id="dashboard-sidebar" className={cn("flex min-h-0 shrink-0 flex-col transition-[width] motion-reduce:transition-none", collapsed ? "w-13" : "w-52")}>
      <nav aria-label="Dashboard" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-none px-2.5 py-1">
        {GROUPS.map((group, i) => (
          <div key={i} className={cn("flex flex-col gap-0.5", i > 0 && "border-t pt-3")}>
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
                    <RefreshCw className={cn("size-3.5", syncRunning && "animate-spin")} />
                  </button>
                ) : undefined,
              ),
            )}
          </div>
        ))}
      </nav>
      {status && !collapsed && <div className="mx-2.5 border-t px-1 py-2 text-[11px] text-muted-foreground">{status}</div>}
      <div className="px-2.5 pb-1">
        {collapsed ? (
          item(THEMES.find((t) => t.mode === theme)!.icon, `Theme: ${THEMES.find((t) => t.mode === theme)!.label}`, () =>
            onTheme(THEMES[(THEMES.findIndex((t) => t.mode === theme) + 1) % THEMES.length].mode),
          )
        ) : (
          <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5">
            {THEMES.map(({ mode, label, icon: Icon }) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={theme === mode}
                onClick={() => onTheme(mode)}
                title={mode === "system" ? "Follow the system theme" : `${label} theme`}
                className={cn(
                  "flex h-7 items-center justify-center gap-1 rounded-[5px] text-[11px] text-muted-foreground hover:text-foreground",
                  theme === mode && "bg-background text-foreground shadow-sm",
                )}
              >
                <Icon className="size-3.5" />
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
