import { forwardRef, type InputHTMLAttributes } from "react";

const BASE = "p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-ui text-base font-normal leading-[normal]";

/** Standard filled text/number field. Pass `className` to add or override (e.g. width). */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className = "", ...p }, ref) => (
  <input ref={ref} {...p} className={`${BASE} ${className}`} />
));
