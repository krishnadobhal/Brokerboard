import { useState } from "react";
import type { Snapshot } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import { useResizableWidth } from "../lib/useResizableWidth";
import { EmptyState } from "../components/EmptyState";
import { Search } from "../components/Search";
import Topic from "./Topic";

interface Props {
  snap: Snapshot;
  selected: string | null;
  onSelect: (topic: string) => void;
  onPartition: (partition: number) => void;
  onGroup: (id: string) => void;
}

/** Sidebar "Topics" view: a resizable topic list on the left, the Topic panel for the selected one on the right. */
export default function Topics({ snap, selected, onSelect, onPartition, onGroup }: Props) {
  useLocale();
  const { width, separator } = useResizableWidth(t("topics.resize"));
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const names = snap.topics.map((tp) => tp.name).filter((n) => n.toLowerCase().includes(needle)).sort((a, b) => a.localeCompare(b));
  const first = snap.topics.map((tp) => tp.name).sort((a, b) => a.localeCompare(b))[0] ?? null;
  selected ??= first;
  return (
    <div className="flex items-start">
      <aside style={{ width }} className="shrink-0 sticky top-[96px] max-h-[calc(100vh-96px)] overflow-y-auto flex flex-col gap-[8px] p-[12px]">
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
      <div {...separator} />
      <div className="min-w-0 flex-1">
        {selected ? <Topic key={selected} topic={selected} snap={snap} onPartition={onPartition} onGroup={onGroup} /> : <EmptyState className="p-[28px]">{t("topics.pick")}</EmptyState>}
      </div>
    </div>
  );
}
