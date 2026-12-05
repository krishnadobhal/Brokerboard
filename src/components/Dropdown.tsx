import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";

export type Option = { value: string; label: string };

/** Themed replacement for <select>: trigger button + fixed-position listbox (escapes clipped/scrolling parents). */
/** The root zoom set by applyAppearance (the text-size setting). */
export const pageZoom =() => parseFloat(document.documentElement.style.zoom) || 1;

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
  const [box, setBox] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number }>({ left: 0, top: 0, width: 0, maxH: 260 });
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const reveal = useRef(false); // scroll the active row into view only for keyboard/open, not mouse hover
  const id = useId();
  const sel = Math.max(0, options.findIndex((o) => o.value === value));
  const shown = options.find((o) => o.value === value)?.label ?? value;

  const show = () => {
    const r = btn.current!.getBoundingClientRect();
    const z = pageZoom();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    // Rects and the window are in screen px; the zoomed root multiplies CSS px, so divide by the zoom.
    // Open upward when the list would not fit below and there is more room above (large text sizes).
    setBox(below < 160 && above > below
      ? { left: r.left / z, bottom: (window.innerHeight - r.top + 4) / z, width: r.width / z, maxH: Math.min(260, above / z) }
      : { left: r.left / z, top: (r.bottom + 4) / z, width: r.width / z, maxH: Math.min(260, Math.max(below, 80) / z) });
    reveal.current = true;
    setActive(sel);
    setOpen(true);
  };
  const pick = (i: number) => {
    setOpen(false);
    btn.current?.focus();
    if (options[i] && options[i].value !== value) onChange(options[i].value);
  };

  useLayoutEffect(() => {
    const r = list.current?.getBoundingClientRect();
    if (open && r && r.right > window.innerWidth - 8) setBox((b) => ({ ...b, left: Math.max(8, window.innerWidth - 8 - r.width) / pageZoom() }));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!btn.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node)) setOpen(false);
    };
    const close = () => setOpen(false);
    // capture-phase scroll also fires for the list's own scrolling (long lists, scrollIntoView) — ignore that
    const onScroll = (e: Event) => { if (!list.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);
  useEffect(() => {
    if (open && reveal.current) list.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
    reveal.current = false;
  }, [open, active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) return e.preventDefault(), e.stopPropagation(), setOpen(false);
    if (!["ArrowDown", "ArrowUp", "Enter", " ", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (!open) return e.key === "Enter" || e.key === " " || e.key.startsWith("Arrow") ? show() : undefined;
    if (e.key === "Enter" || e.key === " ") return pick(active);
    reveal.current = true;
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
          onClick={(e) => e.preventDefault()} // inside a <label>, the click's default action re-clicks the trigger and reopens the list
          style={{ left: box.left, top: box.top, bottom: box.bottom, minWidth: box.width, maxHeight: box.maxH }}
          className="dd-pop fixed z-[2000] overflow-auto m-0 p-[4px] list-none rounded-[10px] bg-panel [border:var(--card-border)] shadow-[0_8px_24px_rgba(0,0,0,0.18)] text-base font-ui font-normal text-text"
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
