import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { isNative } from "@/lib/native";
import "./index.css";

// The menu bar popover loads only its own code, not the dashboard and sql.js.
const popover = isNative && getCurrentWindow().label === "today";
if (isNative && !popover) document.documentElement.classList.add("desktop-dashboard");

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
