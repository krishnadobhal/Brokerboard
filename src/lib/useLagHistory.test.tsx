import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Group, Snapshot } from "./api";
import { useLagHistory } from "./useLagHistory";

const g = (lag: number): Group => ({ id: "a", state: "Stable", members: 1, memberList: [], assignor: "", lag: { t: lag }, partitions: [{ topic: "t", partition: 0, committed: 0, lag }] });
const snap = (lag: number): Snapshot => ({ cluster: "c", brokers: 1, brokerList: [], topics: [], groups: [g(lag)] });

it("adds one group sample and one partition sample per new snapshot, and clears on null", () => {
  const { result, rerender } = renderHook(({ s }) => useLagHistory(s), { initialProps: { s: snap(1) as Snapshot | null } });
  expect(result.current.groups.a).toEqual([1]);
  rerender({ s: snap(9) });
  expect(result.current.groups.a).toEqual([1, 9]);
  expect(result.current.parts["a/t:0"]).toEqual([1, 9]);
  rerender({ s: null });
  expect(result.current).toEqual({ groups: {}, parts: {} });
});
