import type { ReactNode } from "react";
import { Card } from "./Card";

/** Card whose header toggles an animated body (shared `extra` grid-rows keyframes). Controlled: the caller owns `open`. */
export default function ExpandableCard({ open, onToggle, head, children }: { open: boolean; onToggle: () => void; head: (open: boolean) => ReactNode; children: ReactNode }) {
  return (
    <Card className="!p-0 overflow-hidden">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-[10px] px-[16px] py-[10px] cursor-pointer [background:none] border-0 [font:inherit] text-left">{head(open)}</button>
      <div inert={!open} className={open ? "extra grid grid-rows-[1fr] animate-[extra-open_220ms_ease-out]" : "extra closing grid grid-rows-[0fr] animate-[extra-close_220ms_ease-in]"}>
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </Card>
  );
}
