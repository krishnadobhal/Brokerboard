import { useState } from "react";
import type { Group, Snapshot } from"../lib/api";
import { appendLag, lagRows } from "../utils/lag";
import { fmt } from"../utils/flow";
import { t } from"../lib/i18n";
import { useAllowWrites } from "../lib/writes";
import { Button } from "./Button";
import DeleteGroupDialog from "./DeleteGroupDialog";

export { LAG_HISTORY_CAP, lagRows, appendLag, type LagHistory, type LagRow } from "../utils/lag";

const W = 80, H = 18;
function Spark({ samples }: { samples: number[] }) {
  const max = Math.max(...samples, 1);
  const pts = samples
    .map((v, i) => `${samples.length > 1 ? (i * W) / (samples.length - 1) : 0},${(H - 1 - (v / max) * (H - 2)).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="spark w-[80px] h-[18px] overflow-visible" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** Updates on every snapshot it is given (Flow's existing poll); keeps its own sample history. */
export default function LagPanel({ snap, onChanged }: { snap: Snapshot; onChanged?: () => void }) {
  const allowWrites = useAllowWrites();
  const [open, setOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [prev, setPrev] = useState(snap);
  const [hist, setHist] = useState(() => appendLag({}, snap.groups));
  if (prev !== snap) {
    setPrev(snap);
    setHist((h) => appendLag(h, snap.groups));
  }
  const rows = lagRows(snap.groups);
  return (
    <section className="lagpanel px-[28px] pb-[18px]" aria-label={t("lag.title")}>
      <h2 className="[font:var(--label-font)] text-muted !mb-[10px]">{t("lag.title")}</h2>
      {!rows.length ? (
        <p className="empty text-muted">{t("lag.none")}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-[14px]">
          {rows.map((r) => (
            <section key={r.id} role="region" aria-label={r.id} className="px-[16px] py-[12px] bg-panel [border:var(--card-border)] rounded-card text-sm">
              <header className="flex items-baseline justify-between gap-[10px]">
                <h3><button type="button" className="border-0 bg-transparent p-0 text-text font-[inherit] cursor-pointer" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{r.id}</button></h3>
                <b className="font-mono tabular-nums">{fmt(r.total)}</b>
              </header>
              <div className="flex items-center justify-between gap-[10px] text-muted text-xs !mt-[2px]">
                {r.inactive ? <span className="text-warn">{t("lag.noMembers")}</span> : <span />}
                <Spark samples={hist[r.id] ?? [r.total]} />
              </div>
              {r.topics.map((tp) => (
                <div key={tp.topic} className="!mt-[8px]">
                  <div className="flex justify-between text-muted"><span>{tp.topic}</span><span className="font-mono tabular-nums">{fmt(tp.total)}</span></div>
                  <ul className="list-none p-0 grid gap-[2px] text-xs">
                    {tp.partitions.map((p) => (
                      <li key={p.partition} className="flex justify-between">
                        <span className="font-mono text-muted">{t("flow.partitionShort", { id: p.partition })}</span>
                        <span className="font-mono tabular-nums">{fmt(p.lag)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {open === r.id && <GroupDetail g={snap.groups.find((g) => g.id === r.id)!} canDelete={allowWrites} onDelete={() => setDeleting(r.id)} />}
            </section>
          ))}
        </div>
      )}
      {deleting && <DeleteGroupDialog group={deleting} onClose={() => setDeleting(null)} onDeleted={() => (setDeleting(null), setOpen(null), onChanged?.())} />}
    </section>
  );
}

/** Members with their assigned partitions, plus committed offset and lag per partition. */
function GroupDetail({ g, canDelete, onDelete }: { g: Group; canDelete: boolean; onDelete: () => void }) {
  return (
    <div className="!mt-[10px] pt-[8px] [border-top:var(--bar-border)] text-xs grid gap-[8px]">
      <h4 className="text-muted">{t("lag.members")}</h4>
      {g.memberList.length ? (
        <ul className="list-none p-0 grid gap-[4px]">
          {g.memberList.map((m) => (
            <li key={m.id}>
              <span className="font-semibold">{m.clientId}</span> <span className="text-muted font-mono">{m.host}</span>
              <div className="font-mono text-muted">{m.assignment.map((a) => `${a.topic}:${a.partition}`).join(", ")}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">{t("lag.noMembers")}</p>
      )}
      <table className="w-full text-left">
        <thead className="text-muted"><tr><th>{t("lag.partition")}</th><th>{t("lag.committed")}</th><th>{t("lag.lag")}</th></tr></thead>
        <tbody className="font-mono tabular-nums">
          {g.partitions.map((p) => (
            <tr key={`${p.topic}:${p.partition}`}><td>{p.topic}:{p.partition}</td><td>{p.committed === null ? "-" : fmt(p.committed)}</td><td>{fmt(p.lag)}</td></tr>
          ))}
        </tbody>
      </table>
      {canDelete && <Button variant="danger" className="justify-self-start" onClick={onDelete}>{t("groupDelete.button")}</Button>}
    </div>
  );
}
