import { useState } from "react";
import type { Snapshot } from"../lib/api";
import { appendLag, lagRows } from "../utils/lag";
import { fmt } from"../utils/flow";
import { t } from"../lib/i18n";
import { Spark } from "./Spark";

export { LAG_HISTORY_CAP, lagRows, appendLag, type LagHistory, type LagRow } from "../utils/lag";

/** Updates on every snapshot it is given (Flow's existing poll); keeps its own sample history. */
export default function LagPanel({ snap, onOpenGroup }: { snap: Snapshot; onOpenGroup: (id: string) => void }) {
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
                <h3><button type="button" className="border-0 bg-transparent p-0 text-text font-[inherit] cursor-pointer" onClick={() => onOpenGroup(r.id)}>{r.id}</button></h3>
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
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
