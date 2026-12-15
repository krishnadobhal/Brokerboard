import { useEffect, useMemo, useRef, useState } from "react";
import { t, useLocale } from "../lib/i18n";
import { Button } from "./Button";
import { Input } from "./Input";

const clamp = (v: string, max: number) => Math.min(max, Math.max(0, Math.floor(Number(v)) || 0));

/** Month grid popover plus hour and minute fields, local time. `onApply` gets epoch ms. `at` is the top-left in page coordinates. */
export function Calendar({ at, value, onApply, onClose }: { at: { left: number; top: number }; value?: number; onApply: (ms: number) => void; onClose: () => void }) {
  const locale = useLocale();
  // Starting date and time
  const init = useMemo(() => new Date(value ?? Date.now()), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [cur, setCur] = useState(() => new Date(init.getFullYear(), init.getMonth(), init.getDate())); // selected and focused day
  const [hour, setHour] = useState(init.getHours());
  const [min, setMin] = useState(init.getMinutes());
  const panel = useRef<HTMLDivElement>(null);
  // Focus follows keyboard moves
  const moveFocus = useRef(true); // true on open too, so Escape lands in the dialog
  useEffect(() => {
    if (moveFocus.current) panel.current?.querySelector<HTMLElement>("[data-cur]")?.focus();
    moveFocus.current = false;
  }, [cur]);

  const y = cur.getFullYear(), m = cur.getMonth();
  // Move by days or months
  const shift = (days: number, months = 0) => {
    moveFocus.current = true;
    const next = new Date(y, m + months, months ? 1 : cur.getDate() + days);
    if (months) next.setDate(Math.min(cur.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()));
    setCur(next);
  };
  const keys: Record<string, () => void> = { ArrowLeft: () => shift(-1), ArrowRight: () => shift(1), ArrowUp: () => shift(-7), ArrowDown: () => shift(7), PageUp: () => shift(0, -1), PageDown: () => shift(0, 1) };

  // Locale-aware month and weekday names
  const title = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(cur);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const label = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  // ponytail: weeks start on Sunday whatever the locale; add Intl.Locale weekInfo if that matters.
  const heads = Array.from({ length: 7 }, (_, i) => weekday.format(new Date(2023, 0, 1 + i)));
  const lead = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t("cal.title")}
      style={{ left: at.left, top: at.top }}
      className="fixed z-[2000] w-[300px] p-[12px] rounded-[14px] bg-[color-mix(in_srgb,var(--panel),var(--text)_7%)] [border:1px_solid_var(--muted)] shadow-[0_12px_32px_rgba(0,0,0,0.35)] text-base grid gap-[10px]"
      onKeyDown={(e) => {
        if (e.key === "Escape") return (e.stopPropagation(), onClose());
        if ((e.target as HTMLElement).closest("[data-day]") && keys[e.key]) (e.preventDefault(), keys[e.key]!());
      }}
    >
      <div className="flex items-center justify-between">
        <Button variant="small" className="w-[28px] h-[28px] !p-0 text-base leading-none" aria-label={t("cal.prev")} onClick={() => shift(0, -1)}>‹</Button>
        <span className="font-medium">{title}</span>
        <Button variant="small" className="w-[28px] h-[28px] !p-0 text-base leading-none" aria-label={t("cal.next")} onClick={() => shift(0, 1)}>›</Button>
      </div>
      {/* Day grid */}
      <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] gap-[2px] text-center">
        {heads.map((h) => <span key={h} className="text-muted text-xs">{h}</span>)}
        {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const d = i + 1, on = d === cur.getDate(), today = new Date().toDateString() === new Date(y, m, d).toDateString();
          return (
            <button
              key={d}
              type="button"
              data-day
              data-cur={on ? "" : undefined}
              tabIndex={on ? 0 : -1}
              aria-label={label.format(new Date(y, m, d))}
              aria-pressed={on}
              onClick={() => setCur(new Date(y, m, d))}
              className={`border-0 h-[34px] rounded-full p-0 font-ui text-base cursor-pointer focus-visible:[outline:2px_solid_var(--accent)] ${on ? "bg-accent text-on-accent" : `bg-transparent text-text hover:bg-track ${today ? "[box-shadow:inset_0_0_0_1px_var(--accent)]" : ""}`}`}
            >
              {d}
            </button>
          );
        })}
      </div>
      {/* Time fields and actions */}
      <div className="grid gap-[10px]">
      <div className="flex items-center gap-[6px]">
        <Input type="number" min={0} max={23} aria-label={t("cal.hour")} value={hour} onChange={(e) => setHour(clamp(e.target.value, 23))} className="w-[64px]" />
        <span>:</span>
        <Input type="number" min={0} max={59} aria-label={t("cal.minute")} value={min} onChange={(e) => setMin(clamp(e.target.value, 59))} className="w-[64px]" />
      </div>
      <div className="flex justify-end gap-[6px]">
        <Button
          onClick={() => {
            const n = new Date();
            setCur(new Date(n.getFullYear(), n.getMonth(), n.getDate()));
            setHour(n.getHours());
            setMin(n.getMinutes());
          }}
        >
          {t("cal.now")}
        </Button>
        <Button variant="primary" onClick={() => onApply(new Date(y, m, cur.getDate(), hour, min).getTime())}>{t("cal.apply")}</Button>
      </div>
      </div>
    </div>
  );
}
