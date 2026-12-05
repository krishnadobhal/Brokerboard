import type { HTMLAttributes } from "react";

export const CARD = "px-[16px] py-[14px] bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)]";

export function Card({ className = "", ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div {...p} className={`${CARD} ${className}`.trim()} />;
}
