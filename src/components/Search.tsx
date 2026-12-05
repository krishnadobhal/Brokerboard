import { forwardRef, useEffect, useRef, useState } from "react";
import { Input } from "./Input";

type Props = {
  onChange: (q: string) => void;
  placeholder: string;
  /** Delay `onChange` until typing pauses for `duration` ms. Off by default. */
  debounce?: boolean;
  duration?: number;
  /** Key hint shown while empty, e.g. "/". */
  hint?: string;
};

export const Search = forwardRef<HTMLInputElement, Props>(({ onChange, placeholder, debounce = false, duration = 200, hint }, ref) => {
  const [text, setText] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const update = (v: string, now = false) => {
    setText(v);
    clearTimeout(timer.current);
    if (debounce && !now) timer.current = setTimeout(() => onChange(v), duration);
    else onChange(v);
  };
  return (
    <div className="relative">
      <svg className="absolute left-[10px] top-1/2 -translate-y-1/2 text-muted pointer-events-none" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><circle cx="7" cy="7" r="5" /><path d="m11 11 3.5 3.5" /></svg>
      <Input ref={ref} type="search" value={text} onChange={(e) => update(e.target.value)} onKeyDown={(e) => e.key === "Escape" && text && (e.stopPropagation(), update("", true))} placeholder={placeholder} aria-label={placeholder} className="w-full pl-[32px] pr-[30px] font-medium [outline:0] placeholder:text-muted [&::-webkit-search-cancel-button]:hidden" />
      {hint && !text && <kbd className="absolute right-[8px] top-1/2 -translate-y-1/2 font-mono text-sm px-[6px] rounded-[4px] bg-bg text-muted pointer-events-none">{hint}</kbd>}
    </div>
  );
});
