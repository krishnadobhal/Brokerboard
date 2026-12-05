import { useEffect, useId, useRef, useState } from "react";

export type Option = { value: string; label: string };

/** Themed replacement for <select>: trigger button + fixed-position listbox (escapes clipped/scrolling parents). */
export function Dropdown({ label, value, options, onChange, disabled, className = "", bare }: {
  label: string;
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  disabled?: boolean;
  className?: string;
  /** borderless inline look (top bar) instead of the bordered field look */
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const sel = Math.max(0, options.findIndex((o) => o.value === value));
  const shown = options.find((o) => o.value === value)?.label ?? value;

  const show = () => {
    const r = btn.current!.getBoundingClientRect();
    setBox({ left: r.left, top: r.bottom + 4, width: r.width });
    setActive(sel);
    setOpen(true);
  };
  const pick = (i: number) => {
    setOpen(false);
    btn.current?.focus();
    if (options[i] && options[i].value !== value) onChange(options[i].value);
  };

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!btn.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("mousedown", away);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);
  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) return e.preventDefault(), e.stopPropagation(), setOpen(false);
    if (!["ArrowDown", "ArrowUp", "Enter", " ", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (!open) return e.key === "Enter" || e.key === " " || e.key.startsWith("Arrow") ? show() : undefined;
    if (e.key === "Enter" || e.key === " ") return pick(active);
    setActive((a) => (e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : Math.min(options.length - 1, Math.max(0, a + (e.key === "ArrowDown" ? 1 : -1)))));
  };

  const look = bare
    ? "font-semibold text-text bg-transparent rounded-[4px] px-[4px] hover:bg-track"
    : "px-[10px] py-[6px] rounded-[8px] bg-track text-text hover:bg-chip font-ui text-base font-normal leading-[normal]";
  return (
    <>
      <button
        ref={btn}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
        className={`border-0 transition-colors duration-150 ease-out inline-flex items-center justify-between gap-[8px] text-left cursor-pointer disabled:opacity-[0.6] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 ${look} ${className}`}
      >
        <span className="truncate">{shown}</span>
        <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true" className={`flex-none text-muted transition-transform duration-200 ease-out ${open ? "rotate-180" : ""}`}>
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul
          ref={list}
          id={id}
          role="listbox"
          aria-label={label}
          style={{ left: box.left, top: box.top, minWidth: box.width }}
          className="dd-pop fixed z-[2000] max-h-[260px] overflow-auto m-0 p-[4px] list-none rounded-[10px] bg-panel [border:var(--card-border)] shadow-[0_8px_24px_rgba(0,0,0,0.18)] text-base font-ui font-normal text-text"
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(i)}
              className={`flex items-center justify-between gap-[12px] px-[10px] py-[6px] rounded-[6px] cursor-pointer transition-colors duration-150 whitespace-nowrap ${o.value === value ? "bg-sel font-semibold" : i === active ? "bg-track" : ""}`}
            >
              {o.label}
              {o.value === value && <span aria-hidden="true" className="text-accent">✓</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
