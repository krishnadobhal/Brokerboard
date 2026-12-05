import { forwardRef, type InputHTMLAttributes } from "react";

const BASE = "field [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] block w-full [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2";

/** Class string for outlined controls (also used for <textarea>). */
export const fieldClass = (pill = false, mono = false) => `${BASE} ${pill ? "!mt-[6px] text-lg p-[7px_12px] rounded-pill" : "px-[12px] py-[6px] rounded-[8px]"} ${mono ? "mono font-mono" : ""}`;

/** Outlined field. `pill` is the rounded form look; otherwise a compact rounded-rect (dialogs). `mono` sets monospace. */
export const TextField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { pill?: boolean; mono?: boolean }>(({ pill = false, mono = false, className = "", ...p }, ref) => (
  <input ref={ref} {...p} className={`${fieldClass(pill, mono)} ${className}`.trim()} />
));
