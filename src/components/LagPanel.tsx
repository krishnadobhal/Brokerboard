import { useState } from "react";
import type { Group, Snapshot } from"../lib/api";
import { fmt } from"../utils/flow";
import { t } from"../lib/i18n";

// ponytail: in-memory only, ~60 samples per group (2 min at the default 2s poll); persist/downsample if longer history is needed
export const LAG_HISTORY_CAP = 60;

export type LagHistory = Record<string, number[]>;
export interface LagRow {
  id: string;
  total: number;
  inactive: boolean;
  topics: { topic: string; total: number; partitions: { partition: number; lag: number }[] }[];
}

/** Per-group lag by topic and partition, sorted by total lag descending. Totals come from `lag`, the per-topic sums. */
export const lagRows = (groups: Group[]): LagRow[] =>
  groups
    .map((g) => ({
      id: g.id,
      total: Object.values(g.lag).reduce((a, b) => a + b, 0),
      inactive: g.state === "Empty" || g.members === 0,
      topics: Object.entries(g.lag).map(([topic, total]) => ({
        topic,
        total,
        partitions: g.partitions.filter((p) => p.topic === topic).map((p) => ({ partition: p.partition, lag: p.lag })),
      })),
    }))
    .sort((a, b) => b.total - a.total);

/** Append one total-lag sample per group; groups that vanished are dropped. */
export const appendLag = (h: LagHistory, groups: Group[]): LagHistory =>
  Object.fromEntries(
    lagRows(groups).map((r) => [r.id, [...(h[r.id] ?? []), r.total].slice(-LAG_HISTORY_CAP)]),
  );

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
export default function LagPanel({ snap }: { snap: Snapshot }) {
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
                <h3>{r.id}</h3>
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
