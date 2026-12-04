import { describe, expect, it } from "vitest";
import type { Snapshot } from "./api";
import { MAX_WIDTH, curvePath, edges, level, strokeWidth } from "./flow";

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  cluster: "c",
  brokers: 1,
  topics: [
    { name: "orders", internal: false, rate: 90, partitions: [] },
    { name: "payments", internal: false, rate: 0, partitions: [] },
  ],
  groups: [
    { id: "a", state: "Stable", members: 1, lag: { orders: 5, payments: 2500 }, partitions: [] },
    { id: "b", state: "Empty", members: 0, lag: {}, partitions: [] },
  ],
  ...over,
});

describe("level", () => {
  it("ok below 100, warn below 2000, bad from 2000", () => {
    expect(level(0)).toBe("ok");
    expect(level(99)).toBe("ok");
    expect(level(100)).toBe("warn");
    expect(level(1999)).toBe("warn");
    expect(level(2000)).toBe("bad");
  });
});

describe("strokeWidth", () => {
  it("is 1.5 at rate 0, grows with rate, and is clamped", () => {
    expect(strokeWidth(0)).toBe(1.5);
    expect(strokeWidth(90)).toBeCloseTo(2.5);
    expect(strokeWidth(200)).toBeGreaterThan(strokeWidth(100));
    expect(strokeWidth(1e6)).toBe(MAX_WIDTH);
  });
});

describe("edges", () => {
  it("makes one edge per (topic, group) pair that has lag info", () => {
    const e = edges(snap());
    expect(e.map((x) => [x.topic, x.group, x.lag, x.level])).toEqual([
      ["orders", "a", 5, "ok"],
      ["payments", "a", 2500, "bad"],
    ]);
    expect(e[0].width).toBeCloseTo(2.5);
    expect(e[1].width).toBe(1.5);
  });
  it("skips topics that are not in the snapshot (hidden internal)", () => {
    const s = snap();
    s.groups[0].lag.__consumer_offsets = 7;
    expect(edges(s).map((x) => x.topic)).toEqual(["orders", "payments"]);
  });
  it("has none when no group has lag info", () => {
    expect(edges(snap({ groups: [] }))).toEqual([]);
  });
});

describe("curvePath", () => {
  it("starts at (x1,y1) and ends at (x2,y2)", () => {
    const n = curvePath(10, 20, 110, 220).match(/-?\d+(\.\d+)?/g)!.map(Number);
    expect(n.slice(0, 2)).toEqual([10, 20]);
    expect(n.slice(-2)).toEqual([110, 220]);
  });
});
