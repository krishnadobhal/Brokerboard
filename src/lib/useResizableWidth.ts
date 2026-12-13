import { useEffect, useState } from "react";

const MIN = 160, MAX = 480, STEP = 16, KEY = "kv.topicsW"; // one key: Topics and Consumers side lists share a width
const clamp = (w: number) => Math.min(MAX, Math.max(MIN, w));
const stored = () => { try { return clamp(Number(localStorage.getItem(KEY)) || 240); } catch { return 240; } };
const BAR = "shrink-0 w-[6px] sticky top-[108px] h-[calc(100vh-120px)] mt-[12px] cursor-col-resize touch-none select-none [border-left:var(--bar-border)] hover:bg-chip focus-visible:bg-chip focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent";

/** Width of a resizable side list, kept in localStorage. Spread `separator` onto the drag handle div. */
export function useResizableWidth(label: string, dir: 1 | -1 = 1) { // dir -1: a right-hand panel, dragging left grows it
  const [width, setW] = useState(stored);
  const [drag, setDrag] = useState<{ x: number; w: number } | null>(null);
  useEffect(() => { try { localStorage.setItem(KEY, String(width)); } catch { /* storage blocked */ } }, [width]);
  const separator = {
    role: "separator",
    "aria-orientation": "vertical" as const,
    "aria-label": label,
    "aria-valuenow": width,
    "aria-valuemin": MIN,
    "aria-valuemax": MAX,
    tabIndex: 0,
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => (e.currentTarget.setPointerCapture(e.pointerId), setDrag({ x: e.clientX, w: width })),
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => drag && setW(clamp(drag.w + dir * (e.clientX - drag.x))),
    onPointerUp: () => setDrag(null),
    onPointerCancel: () => setDrag(null),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => (e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.preventDefault(), setW(clamp(width + dir * (e.key === "ArrowRight" ? STEP : -STEP)))),
    className: `${BAR} ${drag ? "bg-chip" : ""}`,
  };
  return { width, separator };
}
