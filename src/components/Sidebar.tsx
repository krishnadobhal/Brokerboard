import { t } from "../lib/i18n";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";

export type View = "flow" | "cluster" | "topics" | "consumers" | "chat";
// Inner SVG paths (24x24, outline) designed by subagents.
const ICONS: Record<View, React.ReactNode> = {
  chat: <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />,
  flow: (
    <>
      <circle cx="5" cy="6" r="2" />
      <circle cx="5" cy="18" r="2" />
      <circle cx="19" cy="12" r="2" />
      <path d="M7 6c4 0 4 6 10 6" />
      <path d="M7 18c4 0 4-6 10-6" />
    </>
  ),
  cluster: (
    <>
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="5" cy="5" r="1.6" />
      <circle cx="19" cy="5" r="1.6" />
      <circle cx="5" cy="19" r="1.6" />
      <circle cx="19" cy="19" r="1.6" />
      <path d="M6.2 6.2l3.8 3.8M17.8 6.2L14 10M6.2 17.8L10 14M17.8 17.8L14 14" />
    </>
  ),
  topics: <path d="M5 7h14M5 12h14M5 17h9" />,
  consumers: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
      <circle cx="17" cy="9" r="2.3" />
      <path d="M16.5 14c2.7 0 4.5 1.6 4.5 4" />
    </>
  ),
};

/** Icon-only nav; the label is the hover tooltip and the accessible name. */
export default function Sidebar({ view, onView, chat }: { view: View; onView: (v: View) => void; chat?: boolean }) {
  return (
    <nav className="sidebar fixed left-0 top-[36px] bottom-0 w-[48px] z-[100] flex flex-col items-center gap-[6px] pt-[12px] [border-right:var(--bar-border)] bg-bg" aria-label={t("nav.label")}>
      {(Object.keys(ICONS) as View[]).filter((v) => v !== "chat" || chat).map((v) => (
        <Tooltip key={v}>
        <TooltipTrigger>
        <button
          aria-label={(v === "chat" ? t("chat.title") : t(`nav.${v}`))}
          aria-current={v === view ? "page" : undefined}
          onClick={() => onView(v)}
          className={`w-[36px] h-[36px] grid place-items-center rounded-card border-0 cursor-pointer p-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent ${v === view ? "bg-chip text-text" : "bg-transparent text-muted hover:text-text hover:bg-chip"}`}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{ICONS[v]}</svg>
        </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>{(v === "chat" ? t("chat.title") : t(`nav.${v}`))}</TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}
