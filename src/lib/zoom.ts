const KEY = "tokpull-zoom";
const MIN = 50;
const MAX = 200;

export function savedZoom(value: string | null) {
  const percent = Number(value);
  return Number.isInteger(percent) && percent >= MIN && percent <= MAX ? percent : 100;
}

type Shortcut = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "isComposing">;

export function nextZoom(percent: number, event: Shortcut) {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  switch (event.key) {
    case "+":
    case "=":
      return Math.min(MAX, percent + 10);
    case "-":
      return Math.max(MIN, percent - 10);
    case "0":
      return 100;
  }
}

export function installZoom(setZoom: (factor: number) => Promise<void>) {
  let percent = 100;
  function apply(value: number) {
    percent = value;
    void setZoom(value / 100).catch((error) => console.error("Cannot set zoom", error));
  }

  try {
    apply(savedZoom(localStorage.getItem(KEY)));
  } catch {
    // The shortcuts still work if storage is unavailable.
  }

  window.addEventListener("keydown", (event) => {
    const next = nextZoom(percent, event);
    if (next === undefined) return;
    event.preventDefault();
    apply(next);
    try {
      localStorage.setItem(KEY, String(next));
    } catch {
      // Keep the zoom level in this window.
    }
  }, true);
}
