import { useEffect, useId, useRef, useState } from "react";
import { pageZoom, type Option } from "./Dropdown";

export type CascadeRow = { key: string; label: string; value: string; options: Option[]; disabled?: boolean };

/** One pill that opens a menu of rows; a row opens a flyout with its choices (hover, click or →). Focus stays on the trigger, like Dropdown. */
export function CascadeMenu({ summary, rows, onPick, disabled }: {
  summary: string;
  rows: CascadeRow[];
  onPick: (row: string, value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [row, setRow] = useState(0);
  const [sub, setSub] = useState(false); // the flyout of `row` is open
  const [item, setItem] = useState(0);
  const [box, setBox] = useState({ right: 0, top: 0, flip: false });
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const id = useId();

  const show = () => {
    const r = btn.current!.getBoundingClientRect();
    const z = pageZoom();
    setBox({ right: (window.innerWidth - r.right) / z, top: (r.bottom + 4) / z, flip: r.left < window.innerWidth / 2 }); // flyout opens toward the roomier side
    setRow(0);
    setSub(false);
    setOpen(true);
  };
  const close = () => { setOpen(false); setSub(false); };
  const enter = (i: number) => {
    const r = rows[i];
    if (!r || r.disabled) return;
    setRow(i);
    setItem(Math.max(0, r.options.findIndex((o) => o.value === r.value)));
    setSub(true);
  };
  useEffect(() => { if (disabled) { setOpen(false); setSub(false); } }, [disabled]); // an open menu must not outlive the lock
  const pick = (r: CascadeRow, value: string) => {
    if (disabled) return;
    close();
    btn.current?.focus();
    if (value !== r.value) onPick(r.key, value);
  };

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!btn.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) close(); };
    const onScroll = (e: Event) => { if (!menu.current?.contains(e.target as Node)) close(); };
    document.addEventListener("mousedown", away);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) return e.preventDefault(), e.stopPropagation(), sub ? setSub(false) : setOpen(false);
    if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Enter", " "].includes(e.key)) return;
    e.preventDefault();
    if (!open) return e.key === "ArrowLeft" ? undefined : show();
    const cur = rows[row];
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (sub && cur) {
      if (e.key === "ArrowLeft") return setSub(false);
      if (step) return setItem((i) => Math.min(cur.options.length - 1, Math.max(0, i + step)));
      if (e.key === "Enter" || e.key === " ") return cur.options[item] && pick(cur, cur.options[item].value);
      return;
    }
    if (step) return setRow((i) => Math.min(rows.length - 1, Math.max(0, i + step)));
    if (e.key !== "ArrowLeft") enter(row);
  };

  const flyout = (r: CascadeRow) => (
    <ul role="menu" aria-label={r.label} className={`dd-pop absolute top-[-5px] m-0 p-[4px] list-none rounded-[10px] bg-panel [border:var(--card-border)] shadow-[0_8px_24px_rgba(0,0,0,0.18)] max-h-[260px] overflow-auto ${box.flip ? "left-full ml-[4px]" : "right-full mr-[4px]"}`}>
      {r.options.map((o, i) => (
        <li
          key={o.value}
          role="menuitemradio"
          aria-checked={o.value === r.value}
          onMouseEnter={() => setItem(i)}
          onClick={(e) => (e.stopPropagation(), pick(r, o.value))}
          className={`flex items-center justify-between gap-[12px] px-[10px] py-[6px] rounded-[6px] cursor-pointer whitespace-nowrap ${o.value === r.value ? "bg-sel font-semibold" : i === item ? "bg-track" : ""}`}
        >
          {o.label}
          {o.value === r.value && <span aria-hidden="true" className="text-accent">✓</span>}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKey}
        className="border-0 transition-colors duration-150 ease-out inline-flex items-center gap-[8px] max-w-[320px] px-[10px] py-[6px] rounded-[8px] bg-track text-text hover:bg-chip font-ui text-base font-normal cursor-pointer disabled:opacity-[0.6] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2"
      >
        <span className="truncate">{summary}</span>
        <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true" className={`flex-none text-muted transition-transform duration-200 ease-out ${open ? "rotate-180" : ""}`}>
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul
          ref={menu}
          id={id}
          role="menu"
          style={{ right: box.right, top: box.top }}
          className="dd-pop fixed z-[2000] m-0 p-[4px] min-w-[220px] list-none rounded-[10px] bg-panel [border:var(--card-border)] shadow-[0_8px_24px_rgba(0,0,0,0.18)] text-base font-ui font-normal text-text"
        >
          {rows.map((r, i) => (
            <li
              key={r.key}
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub && row === i}
              aria-disabled={r.disabled || undefined}
              onMouseEnter={() => enter(i)}
              onClick={() => enter(i)}
              className={`relative flex items-center justify-between gap-[16px] px-[10px] py-[6px] rounded-[6px] whitespace-nowrap ${r.disabled ? "opacity-[0.6]" : "cursor-pointer"} ${i === row ? "bg-track" : ""}`}
            >
              <span className="text-muted">{r.label}</span>
              <span className="flex items-center gap-[8px]">
                <b className="font-semibold">{r.options.find((o) => o.value === r.value)?.label ?? r.value}</b>
                <span aria-hidden="true" className="text-muted">›</span>
              </span>
              {sub && row === i && flyout(r)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
