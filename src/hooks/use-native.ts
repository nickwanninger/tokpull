import { useCallback, useEffect, useState } from "react";
import { native, type AppInfo, type LogEvent, type Status } from "@/lib/native";

/** App info and live sync status from the shell. */
export function useNative() {
  const [info, setInfo] = useState<AppInfo>();
  const [error, setError] = useState("");
  const refresh = useCallback(() => {
    native.appInfo().then(setInfo, (e) => setError(String(e)));
  }, []);
  useEffect(() => {
    refresh();
    const subscriptions = [
      native.onStatus((status: Status) => setInfo((i) => (i ? { ...i, status } : i))),
      native.onConfig((config) => setInfo((i) => (i ? { ...i, config } : i))),
      native.onDatabase(() => setInfo((i) => (i ? { ...i, has_database: true, legacy: null } : i))),
    ];
    return () => subscriptions.forEach((p) => p.then((off) => off()));
  }, [refresh]);
  return { info, error, refresh };
}

/** The recent log, then live events. */
export function useLog(detail: boolean, limit = 400) {
  const [events, setEvents] = useState<LogEvent[]>([]);
  useEffect(() => {
    let alive = true;
    native.logs(limit, detail).then((list) => alive && setEvents(list));
    const off = native.onLog((event) => {
      if (!detail && event.level === "detail") return;
      setEvents((list) => [...list.slice(-(limit - 1)), event]);
    });
    return () => {
      alive = false;
      off.then((f) => f());
    };
  }, [detail, limit]);
  return events;
}
