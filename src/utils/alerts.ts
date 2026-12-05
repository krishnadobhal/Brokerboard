import { useSyncExternalStore } from "react";
import type { Snapshot } from "../lib/api";
import { t } from "../lib/i18n";
import { lagRows } from "../components/LagPanel";

type Base = { id: string; enabled: boolean; name: string; cooldownMin: number };
export type Rule = Base & ({ kind: "lag"; group: string; over: number } | { kind: "idle"; topic: string; minutes: number });
/** In-memory only: when each rule last fired, and each watched topic's high watermark and since when it has been unchanged. */
export type AlertState = { fired: Record<string, number>; hw: Record<string, { high: number; since: number }> };
export type Hit = { rule: Rule; value: number };

const MIN = 60_000;
const str = (v: unknown): v is string => typeof v === "string" && v !== "";
const nat = (v: unknown, min = 0): v is number => Number.isInteger(v) && (v as number) >= min;

const valid = (v: unknown): v is Rule => {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  if (!str(r.id) || typeof r.enabled !== "boolean" || typeof r.name !== "string" || !nat(r.cooldownMin)) return false;
  return r.kind === "lag" ? str(r.group) && nat(r.over) : r.kind === "idle" ? str(r.topic) && nat(r.minutes, 1) : false;
};

const KEY = "kv.alerts";
const load = (): Rule[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return Array.isArray(raw) ? raw.filter(valid) : [];
  } catch {
    return [];
  }
};
let list = load();
const subs = new Set<() => void>();
const commit = (next: Rule[]) => {
  list = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {} // storage unavailable: still works for this session
  subs.forEach((f) => f());
};
const get = () => list;

/** Persisted alert rules (localStorage kv.alerts); junk entries are dropped on load, like the other kv.* stores. */
export const alerts = {
  get,
  use: () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), get),
  add: (r: Rule extends infer R ? (R extends Rule ? Omit<R, "id"> : never) : never) => {
    const id = crypto.randomUUID();
    commit([...list, { ...r, id } as Rule]);
    return id;
  },
  update: (id: string, patch: Partial<Rule>) => commit(list.map((r) => (r.id === id ? ({ ...r, ...patch } as Rule) : r))),
  remove: (id: string) => commit(list.filter((r) => r.id !== id)),
  reload: () => ((list = load()), subs.forEach((f) => f())),
};
export const resetAlerts = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {}
  list = [];
  subs.forEach((f) => f());
};

/** Pure: which enabled rules trigger on this snapshot, and the next state. Missing group/topic never triggers. */
export function evaluate(rules: Rule[], snap: Snapshot, state: AlertState, now: number): { hits: Hit[]; state: AlertState } {
  const lag = new Map(lagRows(snap.groups).map((r) => [r.id, r.total]));
  const high = new Map(snap.topics.map((x) => [x.name, x.partitions.reduce((a, p) => a + p.high, 0)]));
  const next: AlertState = { fired: { ...state.fired }, hw: {} };
  const hits: Hit[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let value: number | null = null;
    if (rule.kind === "lag") {
      const total = lag.get(rule.group);
      if (total !== undefined && total > rule.over) value = total;
    } else {
      const h = high.get(rule.topic);
      if (h !== undefined) {
        const prev = state.hw[rule.topic];
        const cur = (next.hw[rule.topic] = prev && prev.high === h ? prev : { high: h, since: now });
        if (now - cur.since >= rule.minutes * MIN) value = Math.floor((now - cur.since) / MIN);
      }
    }
    if (value === null || now - (state.fired[rule.id] ?? -Infinity) < rule.cooldownMin * MIN) continue;
    next.fired[rule.id] = now;
    hits.push({ rule, value });
  }
  return { hits, state: next };
}

/** Desktop notification; asks for permission once if needed. Never throws, so a failure cannot break the poll. */
export async function notify({ rule, value }: Hit) {
  try {
    const { isPermissionGranted, requestPermission, sendNotification } = await import("@tauri-apps/plugin-notification"); // lazy: keeps the plugin out of module load (and mockable per test)
    if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") return;
    const lag = rule.kind === "lag";
    const name = rule.name || (lag ? rule.group : rule.topic);
    sendNotification(
      lag
        ? { title: t("alerts.lagTitle", { name }), body: t("alerts.lagBody", { group: rule.group, lag: value, over: rule.over }) }
        : { title: t("alerts.idleTitle", { name }), body: t("alerts.idleBody", { topic: rule.topic, min: value }) },
    );
  } catch {}
}

let latest: Snapshot | null = null;
/** The newest polled snapshot, so Settings can offer group/topic pickers without extra wiring or Kafka calls. */
export const lastSnapshot = () => latest;

/** Called from Flow's poll with each snapshot: evaluates the rules, notifies hits, returns the next state. */
export function runAlerts(snap: Snapshot, state: AlertState, now = Date.now()): AlertState {
  latest = snap;
  const r = evaluate(list, snap, state, now);
  r.hits.forEach((h) => void notify(h));
  return r.state;
}
