import { t } from "../lib/i18n";

/** Frames per second over the last second, and the longest gap between frames over the last 5 s. */
export function frameStats(times: number[], now: number): { fps: number; worstMs: number } {
  const recent = times.filter((t) => t > now - 5000);
  let worstMs = 0;
  for (let i = 1; i < recent.length; i++) worstMs = Math.max(worstMs, recent[i] - recent[i - 1]);
  return { fps: recent.filter((t) => t > now - 1000).length, worstMs };
}

let stop: (() => void) | null = null;

/** Show or hide the corner overlay with live fps / worst frame. */
export function showFps(on: boolean) {
  if (!on) return (stop?.(), (stop = null));
  if (stop) return;
  const el = Object.assign(document.createElement("div"), { id: "fps-meter" });
  el.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:99999;padding:4px 8px;border-radius:4px;background:#000c;color:#0f0;font:12px monospace;pointer-events:none";
  document.body.append(el);
  const times: number[] = [];
  let raf = 0;
  const tick = (t: number) => {
    times.push(t);
    if (times.length > 600) times.splice(0, times.length - 600);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const timer = setInterval(() => {
    const s = frameStats(times, performance.now());
    el.textContent = t("settings.fps.overlay", { fps: s.fps, ms: s.worstMs.toFixed(0) });
  }, 250);
  stop = () => (cancelAnimationFrame(raf), clearInterval(timer), el.remove());
}

/** Ctrl+Shift+F flips the fps overlay setting (kept in sync with Settings > Advanced). */
export function installFpsToggle(toggle: () => void) {
  addEventListener("keydown", (e) => e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "f" && toggle());
}
