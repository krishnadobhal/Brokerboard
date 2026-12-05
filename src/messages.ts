// Pure logic for the partition messages page.
import type { MessageRow, Row, Snapshot } from "./api";
import { fmt } from "./flow";

export interface GroupPos {
  group: string;
  committed: number | null;
}
export type Item = { kind: "row"; row: Row } | { kind: "divider"; group: string; committed: number | null };
export type Gap = Extract<Row, { type: "gap" }>;

/** Mirrors Rust `is_pending`: `committed` is the next offset the group will read, so offset >= committed (or nothing committed) is still to do. */
export const isPending = (offset: number, committed: number | null) => committed === null || offset >= committed;

/**
 * "N to go" for the detail pane: 0 when the group has consumed the message, otherwise how many messages
 * it must still read up to and including this one: offset - committed + 1, or offset - low + 1 with nothing committed.
 */
export const toGo = (offset: number, committed: number | null, low: number) =>
  isPending(offset, committed) ? offset - (committed ?? low) + 1 : 0;

/** Groups with a committed entry (even null) for this topic-partition, in snapshot order. */
export const groupsFor = (snap: Snapshot | null, topic: string, partition: number): GroupPos[] =>
  (snap?.groups ?? []).flatMap((g) =>
    g.partitions.filter((p) => p.topic === topic && p.partition === partition).map((p) => ({ group: g.id, committed: p.committed })),
  );

const start = (r: Row) => (r.type === "gap" ? r.from : r.offset);
const end = (r: Row) => (r.type === "gap" ? r.to : r.offset);

/** Rows plus, for each group, a divider before the first row that is still pending for it (none if all consumed, on top if all pending). A gap counts as pending when its last offset is. */
export const layout = (rows: Row[], groups: GroupPos[]): Item[] => {
  const items: Item[] = [];
  const placed = new Set<string>();
  for (const row of rows) {
    for (const g of groups) {
      if (!placed.has(g.group) && isPending(end(row), g.committed)) {
        placed.add(g.group);
        items.push({ kind: "divider", group: g.group, committed: g.committed });
      }
    }
    items.push({ kind: "row", row });
  }
  return items;
};

/** Case-insensitive substring match on key or value; gaps only show when there is no filter. */
export const matches = (row: Row, query: string) => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (row.type === "gap") return false;
  return (row.key ?? "").toLowerCase().includes(q) || row.value.toLowerCase().includes(q);
};

export const TAIL_CAP = 50;
export const MAX_ROWS = 1000;

/** Append only rows beyond what is shown (no duplicates), at most `cap` oldest-first per call, keep the last `max`. Returns `rows` itself when nothing is new. */
export const mergeTail = (rows: Row[], incoming: Row[], { max = MAX_ROWS, cap = TAIL_CAP } = {}): Row[] => {
  const last = rows.length ? end(rows[rows.length - 1]) : -Infinity;
  const fresh = incoming.filter((r) => start(r) > last).slice(0, cap);
  if (!fresh.length) return rows;
  return [...rows, ...fresh].slice(-max);
};

export const gapText = (g: Gap) => (g.from === g.to ? `offset ${fmt(g.from)} deleted` : `offsets ${fmt(g.from)}–${fmt(g.to)} deleted`);

export const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** Local time, HH:MM:SS.mmm; with `date` also the YYYY-MM-DD prefix. */
export const fmtTime = (ms: number | null, date = false) => {
  if (ms === null) return "–";
  const d = new Date(ms);
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  return date ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${t}` : t;
};

/** Pretty-printed JSON for json messages, the raw value otherwise. */
export const prettyValue = (m: MessageRow) => {
  if (m.kind !== "json") return m.value;
  try {
    return JSON.stringify(JSON.parse(m.value), null, 2);
  } catch {
    return m.value;
  }
};
