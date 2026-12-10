import { getCurrentWindow } from "@tauri-apps/api/window";
import { Mark } from"../screens/Flow";
import { t } from"../lib/i18n";

const btn = "border-0 bg-transparent text-muted hover:text-text hover:bg-chip w-[46px] h-full grid place-items-center cursor-pointer p-0";
const ico = { width: 12, height: 12, viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", strokeWidth: 1.2 } as const;

/** Custom window chrome (native decorations are off in tauri.conf.json). */
export default function TitleBar({ onAssistant }: { onAssistant?: () => void }) {
  const w = () => getCurrentWindow();
  return (
    <div data-tauri-drag-region className="titlebar fixed top-0 inset-x-0 h-[36px] z-[3000] flex items-center justify-between pl-[14px] bg-bg select-none">
      <span className="pointer-events-none flex items-center gap-[8px] whitespace-nowrap text-sm text-muted [&_svg]:w-[16px] [&_svg]:h-[16px]"><Mark />Brokerboard</span>
      <div className="flex h-full">
        {onAssistant && <button className={btn} aria-label={t("titlebar.assistant")} onClick={onAssistant}><svg {...ico}><path d="M2 2.5h8v6H6.5L4 10.5v-2H2z" /></svg></button>}
        <button className={btn} aria-label={t("titlebar.minimize")} onClick={() => w().minimize()}><svg {...ico}><path d="M2 6h8" /></svg></button>
        <button className={btn} aria-label={t("titlebar.maximize")} onClick={() => w().toggleMaximize()}><svg {...ico}><rect x="2.5" y="2.5" width="7" height="7" rx="1" /></svg></button>
        <button className={btn + " hover:!bg-bad hover:!text-white"} aria-label={t("titlebar.close")} onClick={() => w().close()}><svg {...ico}><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg></button>
      </div>
    </div>
  );
}
