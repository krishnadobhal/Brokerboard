import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ClusterInfo } from "../lib/api";
import { useSettings } from "../lib/settings";
import { t, useLocale } from "../lib/i18n";
import { SettingsButton } from "../screens/Settings";
import ClusterSwitch, { type SwitchProps } from "./ClusterSwitch";

type Slots = { start: HTMLElement | null; end: HTMLElement | null };
const SlotCtx = createContext<Slots>({ start: null, end: null });

/** Sticky bar (60px tall: Table header and Messages detail pane stick below it, keep their offsets in sync) shared by every connected screen: cluster switch, live pill, Settings. Screens add controls with TopBarSlot. */
export function TopBar({ info, onSwitched, onAddCluster, children }: SwitchProps & { info: ClusterInfo; children?: ReactNode }) {
  useLocale();
  const { pollSec } = useSettings();
  const [start, setStart] = useState<HTMLElement | null>(null);
  const [end, setEnd] = useState<HTMLElement | null>(null);
  return (
    <SlotCtx.Provider value={{ start, end }}>
      <header className="top sticky top-[36px] z-[50] bg-bg flex items-center gap-[16px] h-[60px] px-[28px] [border-bottom:var(--bar-border)]">
        <ClusterSwitch info={info} onSwitched={onSwitched} onAddCluster={onAddCluster} />
        <div ref={setStart} className="contents" />
        <span className="pill live inline-flex items-center gap-[8px] px-[12px] py-[5px] rounded-pill [border:var(--pill-border)] bg-panel text-muted text-base !ml-auto">
          <i className="inline-block w-[8px] h-[8px] rounded-[50%] bg-ok animate-[pulse_2s_ease-out_infinite] motion-reduce:animate-none" />
          {t("msg.liveEvery", { sec: pollSec || t("msg.none") })}
        </span>
        <SettingsButton />
        <div ref={setEnd} className="contents" />
      </header>
      {children}
    </SlotCtx.Provider>
  );
}

/** Renders children inside the TopBar (`start` = after the cluster switch, `end` = after Settings). `active` is false for a screen that stays mounted but hidden. */
export function TopBarSlot({ at, active = true, children }: { at: keyof Slots; active?: boolean; children: ReactNode }) {
  const el = useContext(SlotCtx)[at];
  return active && el ? createPortal(children, el) : null;
}
