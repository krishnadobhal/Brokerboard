// Pure helpers for the flow diagram, ported from the mockup's render.js (minimal theme).
import type { Snapshot } from "./api";

export type Level = "ok" | "warn" | "bad";
export interface Edge {
  topic: string;
  group: string;
  lag: number;
  level: Level;
  width: number;
}

export const MAX_WIDTH = 8;

export const level = (lag: number): Level => (lag < 100 ? "ok" : lag < 2000 ? "warn" : "bad");
export const strokeWidth = (rate: number) => Math.min(MAX_WIDTH, 1.5 + Math.max(0, rate) / 90);

export const curvePath = (x1: number, y1: number, x2: number, y2: number) => {
  const dx = (x2 - x1) * 0.5;
  return `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
};

/** One edge per (group, topic) where the group has lag info and the topic is in the snapshot. */
export const edges = (s: Snapshot): Edge[] => {
  const rate = new Map(s.topics.map((t) => [t.name, t.rate]));
  return s.groups.flatMap((g) =>
    Object.entries(g.lag)
      .filter(([topic]) => rate.has(topic))
      .map(([topic, lag]) => ({ topic, group: g.id, lag, level: level(lag), width: strokeWidth(rate.get(topic)!) })),
  );
};

export const fmt = (n: number) => n.toLocaleString("en-US");
export const fmtRate = (r: number) => fmt(Number(r.toFixed(r < 10 ? 1 : 0)));
export const barPct = (high: number, max: number) => (max > 0 ? (high / max) * 100 : 0).toFixed(1);
