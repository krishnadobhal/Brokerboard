import type { Group } from "../lib/api";
import type { t } from "../lib/i18n";

// ponytail: in-memory only, ~60 samples per group (2 min at the default 2s poll); persist/downsample if longer history is needed
export const LAG_HISTORY_CAP = 60;

export type LagHistory = Record<string, number[]>;
export interface LagRow {
  id: string;
  total: number;
  inactive: boolean;
  topics: { topic: string; total: number; partitions: { partition: number; lag: number }[] }[];
}

/** A partition or group behind by more than this is flagged. */
export const HOT_LAG = 10000;

/** Total lag of a group: the per-topic sums. */
export const groupLag = (g: Group) => Object.values(g.lag).reduce((a, b) => a + b, 0);

const STATES: Record<string, { level: "ok" | "warn" | "off"; hint: Parameters<typeof t>[0] }> = {
  Stable: { level: "ok", hint: "consumers.hintStable" },
  Empty: { level: "off", hint: "consumers.hintEmpty" },
  PreparingRebalance: { level: "warn", hint: "consumers.hintRebalancing" },
  CompletingRebalance: { level: "warn", hint: "consumers.hintRebalancing" },
};
/** Health level and hint string key for a consumer group state; unknown states warn. */
export const groupState = (state: string) => STATES[state] ?? { level: "warn" as const, hint: "consumers.hintOther" as const };

/** Per-group lag by topic and partition, sorted by total lag descending. Totals come from `lag`, the per-topic sums. */
export const lagRows = (groups: Group[]): LagRow[] =>
  groups
    .map((g) => ({
      id: g.id,
      total: groupLag(g),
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

/** Append one lag sample per `topic:partition` of every group, keyed `group/topic:partition`; vanished partitions are dropped. */
export const appendPartLag = (h: LagHistory, groups: Group[]): LagHistory =>
  Object.fromEntries(
    groups.flatMap((g) => g.partitions.map((p) => {
      const k = partKey(g.id, p.topic, p.partition);
      return [k, [...(h[k] ?? []), p.lag].slice(-LAG_HISTORY_CAP)] as const;
    })),
  );
export const partKey = (group: string, topic: string, partition: number) => `${group}/${topic}:${partition}`;
