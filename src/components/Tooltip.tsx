import { createContext, useContext, useId, type CSSProperties, type ReactNode } from "react";

export type TooltipSide = "top" | "right" | "bottom" | "left";
export type TooltipAlign = "start" | "center" | "end";

const Id = createContext("");

/** Mirrors shadcn's Tooltip (root / Trigger / Content). Pure CSS hover + focus, no JS positioning, no flip. */
export function Tooltip({ children }: { children: ReactNode }) {
  const id = useId();
  return (
    <Id.Provider value={id}>
      <span aria-describedby={id} className="group relative inline-flex">{children}</span>
    </Id.Provider>
  );
}

export const TooltipTrigger = ({ children }: { children: ReactNode }) => <>{children}</>;

const OPP = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;

export function TooltipContent({ side = "top", align = "center", sideOffset = 4, alignOffset = 0, children }: {
  side?: TooltipSide; align?: TooltipAlign; sideOffset?: number; alignOffset?: number; children: ReactNode;
}) {
  const id = useContext(Id);
  const vertical = side === "top" || side === "bottom";
  // Distance from the trigger along the side axis; alignment along the cross axis.
  const [start, end, mid] = vertical ? ["left", "right", "50%"] : ["top", "bottom", "50%"];
  const cross: CSSProperties =
    align === "start" ? { [start]: alignOffset } : align === "end" ? { [end]: -alignOffset } : { [start]: `calc(50% + ${alignOffset}px)`, transform: vertical ? "translateX(-50%)" : "translateY(-50%)" };
  const arrowCross: CSSProperties = align === "start" ? { [start]: 10 } : align === "end" ? { [end]: 10 } : { [start]: mid, marginLeft: vertical ? -5 : 0, marginTop: vertical ? 0 : -5 };
  return (
    <span
      id={id}
      role="tooltip"
      data-side={side}
      data-align={align}
      style={{ [OPP[side]]: `calc(100% + ${sideOffset}px)`, ...cross }}
      className="pointer-events-none absolute z-[3000] w-fit max-w-xs scale-95 rounded-md bg-text px-3 py-1.5 text-xs text-balance text-bg opacity-0 transition duration-100 group-hover:scale-100 group-hover:opacity-100 group-has-[:focus-visible]:scale-100 group-has-[:focus-visible]:opacity-100"
    >
      {children}
      <span aria-hidden style={{ [OPP[side]]: -4, ...arrowCross } as CSSProperties} className="absolute size-2.5 rotate-45 rounded-[2px] bg-text" />
    </span>
  );
}
