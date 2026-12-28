import { useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "system";
const KEY = "tokpull-theme";
const media = () => matchMedia("(prefers-color-scheme: dark)");

function readMode(): ThemeMode {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

/** Apply a mode to <html>. index.html runs the same rules before first paint. */
function apply(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === "system") delete root.dataset.theme;
  else root.dataset.theme = mode;
  root.classList.toggle("dark", mode === "dark" || (mode === "system" && media().matches));
}

/** Light, dark, or system. System follows OS changes while the page is open. */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readMode);
  useEffect(() => {
    apply(mode);
    try {
      if (mode === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, mode);
    } catch {
      /* Storage can be unavailable on file:// pages. */
    }
    if (mode !== "system") return;
    const query = media();
    const onChange = () => apply("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [mode]);
  return [mode, setMode] as const;
}
