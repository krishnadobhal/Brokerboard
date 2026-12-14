// Pure logic for the partition messages page.
import type { MessageRow, Row, Snapshot } from "../lib/api";
import type { Settings } from "../lib/settings";
import { fmt } from "./flow";
import { t } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";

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

/** Case-insensitive substring match on key, value, header name, header value or "name=value"; `h:name=value`, `h:name`, `h:=value` match headers only; gaps only show when there is no filter. */
export const matches = (row: Row, query: string) => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (row.type === "gap") return false;
  if (q.startsWith("h:")) {
    const [name, ...rest] = q.slice(2).split("=");
    const value = rest.join("=");
    return row.headers.some((h) => h.key.toLowerCase().includes(name) && h.value.toLowerCase().includes(value));
  }
  return (
    (row.key ?? "").toLowerCase().includes(q) ||
    row.value.toLowerCase().includes(q) ||
    row.headers.some((h) => `${h.key}=${h.value}`.toLowerCase().includes(q))
  );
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

export const gapText = (g: Gap) => (g.from === g.to ? t("msg.gapOne", { from: fmt(g.from) }) : t("msg.gapOther", { from: fmt(g.from), to: fmt(g.to) }));

export const fmtSize = (n: number) =>
  n < 1024 ? t("msg.sizeB", { n }) : n < 1048576 ? t("msg.sizeKB", { n: (n / 1024).toFixed(1) }) : t("msg.sizeMB", { n: (n / 1048576).toFixed(1) });

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
export const fmtRelative = (ms: number, now = Date.now()) => {
  const d = Math.max(0, now - ms);
  if (d < 1000) return t("msg.justNow");
  const [n, key]: [number, LocaleKey] = d < 60_000 ? [d / 1000, "msg.agoS"] : d < 3_600_000 ? [d / 60_000, "msg.agoM"] : d < 86_400_000 ? [d / 3_600_000, "msg.agoH"] : [d / 86_400_000, "msg.agoD"];
  return t(key, { n: Math.floor(n) });
};

/** HH:MM:SS.mmm; with `date` also the YYYY-MM-DD prefix. `local` and `utc` pick the zone, `relative` ignores `date`. */
export const fmtTime = (ms: number | null, date = false, mode: Settings["timeFormat"] = "local", now = Date.now()) => {
  if (ms === null) return t("msg.none");
  if (mode === "relative") return fmtRelative(ms, now);
  const d = new Date(ms);
  const u = mode === "utc";
  const [y, mo, da, h, mi, se, msec] = u
    ? [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()]
    : [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()];
  const clock = `${pad(h)}:${pad(mi)}:${pad(se)}.${pad(msec, 3)}`;
  return date ? `${y}-${pad(mo + 1)}-${pad(da)} ${clock}` : clock;
};

const b64 = (v: string) => Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
const hexOf = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ");
const utf8 = (b: Uint8Array) => new TextDecoder().decode(b);
const bytesOf = (m: MessageRow) => {
  try {
    return m.kind === "bytes" ? b64(m.value) : new TextEncoder().encode(m.value);
  } catch {
    return new TextEncoder().encode(m.value);
  }
};

/** The value as the chosen view shows it; `json` says whether it is pretty-printed JSON (for styling). */
export const valueText = (m: MessageRow, view: Settings["valueView"], binaryAs: Settings["binaryAs"]): { text: string; json: boolean } => {
  if (view === "hex") return { text: hexOf(bytesOf(m)), json: false };
  const plain = m.kind === "bytes" ? (binaryAs === "utf8" ? utf8(bytesOf(m)) : m.value) : m.value;
  if (view === "raw" || (view === "auto" && m.kind !== "json")) return { text: plain, json: false };
  try {
    return { text: JSON.stringify(JSON.parse(plain), null, 2), json: true };
  } catch {
    return { text: plain, json: false };
  }
};

export const keyText = (key: string | null, view: Settings["valueView"]) =>
  key === null ? t("msg.none") : view === "hex" ? hexOf(new TextEncoder().encode(key)) : key;

/** First offset to read when a partition opens. */
export const startFrom = (p: { low: number; high: number }, at: Settings["startAt"], n: number, pageSize: number) =>
  at === "earliest" ? p.low : Math.max(p.low, p.high - (at === "last" ? n : pageSize));
export const startOffsetLabel = (at: Settings["startAt"], n: number) => (at === "last" ? t("msg.startLast", { n }) : at);

const csvCell = (v: string | number) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
/** Messages (not gaps) as JSON or CSV text. */
export const exportRows = (rows: Row[], format: Settings["exportFormat"]) => {
  const ms = rows.filter((r): r is MessageRow => r.type === "message");
  if (format === "json") return JSON.stringify(ms.map(({ offset, timestampMs, key, value, size, headers }) => ({ offset, timestampMs, key, value, size, headers })), null, 2);
  return ["offset,timestampMs,key,value,size", ...ms.map((m) => [m.offset, m.timestampMs ?? "", m.key ?? "", m.value, m.size].map(csvCell).join(","))].join("\r\n");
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
