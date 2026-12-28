import { useLayoutEffect, useState } from "react";

const viewState = new Map<string, unknown>();

/** Restore view state on remount. Each control uses a unique, stable key. */
export function useViewState<T>(key: string, initial: T | (() => T)) {
  const [value, setValue] = useState<T>(() => {
    if (viewState.has(key)) return viewState.get(key) as T;
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });

  useLayoutEffect(() => {
    viewState.set(key, value);
  }, [key, value]);

  return [value, setValue] as const;
}
