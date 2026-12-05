import { forwardRef, type ReactNode } from "react";

/** Fixed-position floating panel; `at` is the top-left in page coordinates (already zoom-corrected). */
export const Popover = forwardRef<HTMLDivElement, { at: { left: number; top: number }; label: string; children: ReactNode }>(({ at, label, children }, ref) => (
  <div ref={ref} role="dialog" aria-label={label} style={{ left: at.left, top: at.top }} className="fixed z-[2000] w-[320px] max-h-[320px] overflow-auto p-[8px] rounded-[10px] bg-panel [border:var(--card-border)] shadow-[0_8px_24px_rgba(0,0,0,0.18)] text-base grid gap-[4px]">
    {children}
  </div>
));
