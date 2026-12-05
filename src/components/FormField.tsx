import type { ReactNode } from "react";

/** Label wrapping a control. `stacked` lays label text above the control (flex column). */
export function FormField({ label, children, stacked = false, className = "" }: { label: ReactNode; children: ReactNode; stacked?: boolean; className?: string }) {
  const base = stacked ? "flex flex-col gap-[4px] text-sm text-muted" : "block [font:var(--label-font)] text-muted";
  return (
    <label className={`${base} ${className}`.trim()}>
      {label}
      {children}
    </label>
  );
}
