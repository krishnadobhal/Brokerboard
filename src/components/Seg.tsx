import { useLayoutEffect, useRef, useState } from "react";

/** Segmented control: one pressed button among `opts`, with a sliding highlight. */
export function Seg<T extends string | number>({ label, value, opts, onChange }: { label: string; value: T; opts: [T, string][]; onChange: (v: T) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const b = box.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    setPos(b && b.offsetWidth ? { left: b.offsetLeft, width: b.offsetWidth } : null);
  }, [value, opts.length]);
  return (
    <div ref={box} className="s-seg relative inline-flex gap-[2px] p-[3px] rounded-[10px] bg-track" role="group" aria-label={label}>
      {pos && <span aria-hidden="true" className="absolute top-[3px] bottom-[3px] rounded-[7px] bg-accent transition-[left,width] duration-200 ease-out" style={pos} />}
      {opts.map(([v, l]) => (
        <button
          key={String(v)}
          className={`${v === value ? "on text-on-accent font-semibold" : "text-muted hover:text-text"} ${pos ? "" : v === value ? "bg-accent" : ""} relative border-0 bg-transparent px-[14px] py-[5px] rounded-[7px] font-ui text-base leading-[normal] cursor-pointer transition-colors duration-150`}
          aria-pressed={v === value}
          onClick={() => onChange(v)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
