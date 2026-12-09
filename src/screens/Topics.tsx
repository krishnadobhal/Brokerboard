import { useEffect, useState } from "react";
import type { Snapshot } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import { EmptyState } from "../components/EmptyState";
import { Search } from "../components/Search";
import Topic from "./Topic";

const MIN = 160, MAX = 480, STEP = 16, KEY = "kv.topicsW";
const clamp = (w: number) => Math.min(MAX, Math.max(MIN, w));
const stored = () => { try { return clamp(Number(localStorage.getItem(KEY)) || 240); } catch { return 240; } };

interface Props {
  snap: Snapshot;
  selected: string | null;
  onSelect: (topic: string) => void;
  onPartition: (partition: number) => void;
}

/** Sidebar "Topics" view: a resizable topic list on the left, the Topic panel for the selected one on the right. */
export default function Topics({ snap, selected, onSelect, onPartition }: Props) {
  useLocale();
  const [w, setW] = useState(stored);
  const [q, setQ] = useState("");
  const [drag, setDrag] = useState<{ x: number; w: number } | null>(null);
  useEffect(() => { try { localStorage.setItem(KEY, String(w)); } catch { /* storage blocked */ } }, [w]);
  const needle = q.trim().toLowerCase();
  const names = snap.topics.map((tp) => tp.name).filter((n) => n.toLowerCase().includes(needle)).sort((a, b) => a.localeCompare(b));
  const first = snap.topics.map((tp) => tp.name).sort((a, b) => a.localeCompare(b))[0] ?? null;
  selected ??= first;
  return (
    <div className="flex items-start">
      <aside style={{ width: w }} className="shrink-0 sticky top-[96px] max-h-[calc(100vh-96px)] overflow-y-auto flex flex-col gap-[8px] p-[12px]">
        <Search onChange={setQ} placeholder={t("cluster.topic")} />
        {snap.topics.length === 0 ? <EmptyState>{t("flow.noTopics")}</EmptyState> : names.length === 0 ? <EmptyState>{t("flow.noMatch")}</EmptyState> : names.map((n) => (
          <button
            key={n}
            title={n}
            aria-current={n === selected ? "true" : undefined}
            onClick={() => onSelect(n)}
            className={`text-left truncate rounded-card border-0 cursor-pointer px-[10px] py-[6px] font-[inherit] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent ${n === selected ? "bg-chip text-text" : "bg-transparent text-muted hover:text-text hover:bg-chip"}`}
          >
            {n}
          </button>
        ))}
      </aside>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("topics.resize")}
        aria-valuenow={w}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        tabIndex={0}
        onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), setDrag({ x: e.clientX, w }))}
        onPointerMove={(e) => drag && setW(clamp(drag.w + e.clientX - drag.x))}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={(e) => (e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.preventDefault(), setW(clamp(w + (e.key === "ArrowRight" ? STEP : -STEP))))}
        className={`shrink-0 w-[6px] sticky top-[108px] h-[calc(100vh-120px)] mt-[12px] cursor-col-resize touch-none select-none [border-left:var(--bar-border)] hover:bg-chip focus-visible:bg-chip focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent ${drag ? "bg-chip" : ""}`}
      />
      <div className="min-w-0 flex-1">
        {selected ? <Topic key={selected} topic={selected} snap={snap} onPartition={onPartition} /> : <EmptyState className="p-[28px]">{t("topics.pick")}</EmptyState>}
      </div>
    </div>
  );
}
