import { useEffect, useState } from "react";
import type { Group, Snapshot } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import { toast } from "../lib/toast";
import { useAllowWrites } from "../lib/writes";
import { useResizableWidth } from "../lib/useResizableWidth";
import type { LagHistories } from "../lib/useLagHistory";
import { fmt } from "../utils/flow";
import { groupLag, groupState, HOT_LAG, partKey } from "../utils/lag";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import ExpandableCard from "../components/ExpandableCard";
import DeleteGroupDialog from "../components/DeleteGroupDialog";
import ResetOffsetsDialog from "../components/ResetOffsetsDialog";
import { EmptyState } from "../components/EmptyState";
import { Search } from "../components/Search";
import { Spark } from "../components/Spark";
import { Table, Td, Th } from "../components/Table";

const DOT = { ok: "bg-ok", warn: "bg-warn", off: "bg-transparent [border:1.5px_solid_var(--muted)]" };
const PILL = { ok: "text-ok", warn: "text-warn", off: "text-muted" };
const BAD_TINT = "bg-[color-mix(in_srgb,var(--bad)_14%,transparent)] text-bad";
const CHIP = "rounded-pill bg-chip text-chip-text px-[8px] py-[2px] text-xs font-mono";

interface Props {
  snap: Snapshot;
  hist: LagHistories;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (topic: string, partition: number, committed: number | null) => void;
  /** Refetch the snapshot (after a delete, when no poll is running to do it). */
  onReload: () => void;
}

/** Sidebar "Consumers" view: a resizable group list on the left, the Group panel for the selected one on the right. */
export default function Consumers({ snap, hist, selected, onSelect, onOpen, onReload }: Props) {
  useLocale();
  const { width, separator } = useResizableWidth(t("consumers.resize"));
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const all = [...snap.groups].sort((a, b) => groupLag(b) - groupLag(a) || a.id.localeCompare(b.id));
  const list = all.filter((g) => g.id.toLowerCase().includes(needle));
  const group = all.find((g) => g.id === selected) ?? all[0] ?? null;
  // Pin the fallback so a later lag reorder keeps the same panel (and its open delete dialog).
  useEffect(() => { if (group && group.id !== selected) onSelect(group.id); }, [group?.id, selected]);
  return (
    <div className="flex items-start">
      <aside style={{ width }} className="shrink-0 sticky top-[96px] max-h-[calc(100vh-96px)] overflow-y-auto flex flex-col gap-[8px] p-[12px]">
        <Search onChange={setQ} placeholder={t("consumers.search")} />
        {all.length === 0 ? <EmptyState>{t("lag.none")}</EmptyState> : list.length === 0 ? <EmptyState>{t("flow.noMatch")}</EmptyState> : list.map((g) => {
          const lv = groupState(g.state).level, lag = groupLag(g);
          return (
            <button
              key={g.id}
              aria-current={g.id === group?.id ? "true" : undefined}
              onClick={() => onSelect(g.id)}
              className={`text-left rounded-card border-0 cursor-pointer px-[10px] py-[6px] font-[inherit] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent ${g.id === group?.id ? "bg-chip text-text" : "bg-transparent text-muted hover:text-text hover:bg-chip"}`}
            >
              <span className="flex items-center gap-[8px]">
                <span aria-hidden="true" className={`shrink-0 w-[8px] h-[8px] rounded-pill ${DOT[lv]}`} />
                <span className="min-w-0 flex-1 truncate" title={g.id}>{g.id}</span>
                <span className={`font-mono tabular-nums text-xs ${lag > HOT_LAG ? "text-bad" : ""}`}>{fmt(lag)}</span>
              </span>
              <span className="block text-xs text-muted pl-[16px] truncate">{g.state} · {t(g.members === 1 ? "flow.memberOne" : "flow.memberOther", { n: g.members })}</span>
            </button>
          );
        })}
      </aside>
      <div {...separator} />
      <div className="min-w-0 flex-1">
        {group
          ? <GroupPanel key={group.id} group={group} snap={snap} hist={hist} onOpen={onOpen} onReload={onReload} onDeleted={() => (onReload(), onSelect(all.find((g) => g.id !== group.id)?.id ?? null))} />
          : <EmptyState className="p-[28px]">{t("consumers.pick")}</EmptyState>}
      </div>
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Card>
      <div className="[font:var(--label-font)] text-muted">{label}</div>
      <div className="text-title font-mono tabular-nums !mt-[4px]">{children}</div>
    </Card>
  );
}

function GroupPanel({ group: g, snap, hist, onOpen, onReload, onDeleted }: { group: Group; snap: Snapshot; hist: LagHistories; onOpen: Props["onOpen"]; onReload: () => void; onDeleted: () => void }) {
  const allowWrites = useAllowWrites();
  const [deleting, setDeleting] = useState(false);
  const [resetting, setResetting] = useState<string | null>(null); // topic whose reset dialog is open
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({}); // false = collapsed; absent = open
  const { level: lv, hint } = groupState(g.state);
  const lag = groupLag(g);
  const byTopic = [...new Set(g.partitions.map((p) => p.topic))].sort((a, b) => a.localeCompare(b));
  return (
    <div className="px-[28px] pb-[28px] flex flex-col gap-[18px]">
      <header>
        <h1 className="!font-ui !font-semibold !leading-[1.2] !text-5xl ![letter-spacing:var(--h3-track)] break-all">{g.id}</h1>
        <p className="flex flex-wrap items-center gap-[10px] !mt-[8px]">
          <span className={`rounded-pill bg-chip px-[10px] py-[2px] text-sm font-medium ${PILL[lv]}`}>{g.state}</span>
          <span className="text-muted">{t(hint)}</span>
        </p>
        {g.assignor && <p className="text-muted text-sm !mt-[6px]">{t("consumers.assignor")}: <span className="font-mono text-text">{g.assignor}</span></p>}
      </header>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-[14px]">
        <Stat label={t("consumers.totalLag")}>
          <span className={lag > HOT_LAG ? "text-bad" : ""}>{fmt(lag)}</span>
          <Spark className="block !mt-[4px] text-muted" samples={hist.groups[g.id] ?? [lag]} />
        </Stat>
        <Stat label={t("lag.members")}>{g.members}</Stat>
        <Stat label={t("consumers.topics")}>{byTopic.length}</Stat>
        <Stat label={t("consumers.partitions")}>{g.partitions.length}</Stat>
      </div>
      <section aria-label={t("consumers.byTopic")} className="flex flex-col gap-[12px]">
        <h2 className="[font:var(--label-font)] text-muted">{t("consumers.byTopic")}</h2>
        {byTopic.length === 0 && <EmptyState>{t("consumers.noOffsets")}</EmptyState>}
        {byTopic.map((topic) => {
          const rows = g.partitions.filter((p) => p.topic === topic).sort((a, b) => b.lag - a.lag || a.partition - b.partition);
          const behind = rows.filter((p) => p.lag > HOT_LAG).length;
          return (
            <ExpandableCard key={topic} open={openMap[topic] !== false} onToggle={() => setOpenMap((m) => ({ ...m, [topic]: m[topic] === false }))}
              head={(open) => (<>
                  <span aria-hidden="true" className={`inline-block text-muted [transition:transform_0.2s] ${open ? "rotate-90" : ""}`}>▸</span>
                  <span className="font-mono">{topic}</span>
                  <span className="text-muted text-sm">{t(rows.length === 1 ? "consumers.partitionOne" : "consumers.partitionOther", { n: rows.length })}</span>
                  {behind > 0 && <span className={`rounded-pill px-[8px] py-[2px] text-xs ${BAD_TINT}`}>{t("consumers.behind", { n: behind })}</span>}
                  <span className="ml-auto font-mono tabular-nums">{fmt(g.lag[topic] ?? 0)}</span>
                </>)}>
                <Table flat head={<><Th>{t("lag.partition")}</Th><Th>{t("lag.lag")}</Th><Th>{t("consumers.trend")}</Th><Th>{t("lag.committed")}</Th><Th>{t("consumers.logEnd")}</Th><Th><span className="sr-only">{t("consumers.open")}</span></Th></>}>
                  {rows.map((p) => (
                    <tr
                      key={p.partition}
                      tabIndex={0}
                      aria-label={t("consumers.open")}
                      onClick={() => onOpen(topic, p.partition, p.committed)}
                      onKeyDown={(e) => e.key === "Enter" && onOpen(topic, p.partition, p.committed)}
                      className="cursor-pointer hover:bg-track focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent"
                    >
                      <Td className={p.lag > HOT_LAG ? "[box-shadow:inset_3px_0_0_var(--bad)]" : ""}>{t("flow.partitionShort", { id: p.partition })}</Td>
                      <Td className={p.lag > HOT_LAG ? "text-bad" : ""}>{fmt(p.lag)}</Td>
                      <Td><Spark className="text-muted" samples={hist.parts[partKey(g.id, topic, p.partition)] ?? [p.lag]} /></Td>
                      <Td>{p.committed ?? "-"}</Td>
                      <Td>{snap.topics.find((x) => x.name === topic)?.partitions.find((x) => x.id === p.partition)?.high ?? "-"}</Td>
                      <Td className="text-muted">↗</Td>
                    </tr>
                  ))}
                </Table>
                {allowWrites && <div className="p-[10px_16px] [border-top:var(--bar-border)]"><Button aria-label={t("groupReset.buttonFor", { topic })} onClick={() => setResetting(topic)}>{t("groupReset.button")}</Button></div>}
              </ExpandableCard>
          );
        })}
      </section>
      <section aria-label={t("lag.members")} className="flex flex-col gap-[12px]">
        <h2 className="[font:var(--label-font)] text-muted">{t("lag.members")}</h2>
        {g.memberList.length === 0 ? <EmptyState>{t("lag.noMembers")}</EmptyState> : (
          <Card className="!p-0 overflow-hidden">
            <Table flat head={<><Th>{t("consumers.client")}</Th><Th>{t("consumers.host")}</Th><Th>{t("consumers.assigned")}</Th></>}>
              {g.memberList.map((m) => (
                <tr key={m.id}>
                  <Td>{m.clientId}</Td>
                  <Td>{m.host}</Td>
                  <Td className="!font-ui">
                    <span className="flex flex-wrap gap-[6px]">
                      {m.assignment.length === 0 ? <span className="text-muted">-</span> : m.assignment.map((a) => <span key={`${a.topic}:${a.partition}`} className={CHIP}>{a.topic} {t("flow.partitionShort", { id: a.partition })}</span>)}
                    </span>
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </section>
      {allowWrites && resetting !== null && (() => {
        const ps = snap.topics.find((x) => x.name === resetting)?.partitions.map((x) => x.id) ?? g.partitions.filter((p) => p.topic === resetting).map((p) => p.partition);
        return <ResetOffsetsDialog cluster={snap.cluster} group={g.id} topic={resetting} partitions={[...ps].sort((a, b) => a - b)} onClose={() => setResetting(null)} onDone={() => (setResetting(null), onReload())} />;
      })()}
      {allowWrites && (
        <section className="flex flex-col gap-[8px] items-start">
          <h2 className="[font:var(--label-font)] text-bad">{t("groupDelete.title")}</h2>
          <p className="text-muted">{t("consumers.deleteBody")}</p>
          <Button variant="danger" onClick={() => setDeleting(true)}>{t("groupDelete.button")}</Button>
          {deleting && <DeleteGroupDialog cluster={snap.cluster} group={g.id} onClose={() => setDeleting(false)} onDeleted={() => (setDeleting(false), toast.success({ title: t("toast.groupDeleted", { group: g.id }) }), onDeleted())} />}
        </section>
      )}
    </div>
  );
}
