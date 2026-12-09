import { expect, it } from "vitest";
import type { Group } from "../lib/api";
import { groupLag, groupState, HOT_LAG } from "./lag";

const g = (lag: Record<string, number>): Group => ({ id: "a", state: "Stable", members: 1, memberList: [], assignor: "", lag, partitions: [] });

it("groupLag sums the per-topic lag", () => {
  expect(groupLag(g({ a: 3, b: 4 }))).toBe(7);
  expect(groupLag(g({}))).toBe(0);
});

it("groupState maps each state to one level and hint, unknown states warn", () => {
  expect(groupState("Stable")).toEqual({ level: "ok", hint: "consumers.hintStable" });
  expect(groupState("Empty")).toEqual({ level: "off", hint: "consumers.hintEmpty" });
  expect(groupState("PreparingRebalance")).toEqual({ level: "warn", hint: "consumers.hintRebalancing" });
  expect(groupState("CompletingRebalance").hint).toBe("consumers.hintRebalancing");
  expect(groupState("Dead")).toEqual({ level: "warn", hint: "consumers.hintOther" });
  expect(HOT_LAG).toBe(10000);
});
