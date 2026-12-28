import { useEffect, useState } from "react";

/** Tracks the `dark` class on <html>, so canvas code can re-read CSS colors. */
export function useDarkClass() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** Resolve `var(--x)` to a concrete color for canvas drawing. */
export function cssColor(value: string): string {
  const m = /^var\((--[^)]+)\)$/.exec(value);
  return m ? getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || "#888" : value;
}
