import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { installZoom } from "@/lib/zoom";
import { isNative, native, setPageZoom } from "@/lib/native";
import "./index.css";

if (isNative) {
  window.addEventListener("keydown", (event) => {
    if (event.key !== "," || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) void native.showDashboard(true);
  }, true);
}

// The menu bar popover loads only its own code, not the dashboard and sql.js.
const popover = isNative && getCurrentWindow().label === "today";
if (isNative && !popover) {
  document.documentElement.classList.add("desktop-dashboard");
  installZoom(setPageZoom);
}

const load: Promise<ComponentType> = popover
  ? import("@/components/today/today-app").then((m) => m.TodayApp)
  : import("./App").then((m) => m.App);

load.then((Root) =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  ),
);
