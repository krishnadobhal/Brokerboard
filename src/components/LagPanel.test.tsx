import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Group, Snapshot } from"../lib/api";
import LagPanel, { appendLag, LAG_HISTORY_CAP, lagRows } from "./LagPanel";

const noop = () => {};
const g = (id: string, members: number, parts: [string, number, number][], state = "Stable"): Group => ({
  id,
  state,
  members,
  memberList: [],
  assignor: "",
  lag: parts.reduce<Record<string, number>>((m, [t, , l]) => ({ ...m, [t]: (m[t] ?? 0) + l }), {}),
  partitions: parts.map(([topic, partition, lag]) => ({ topic, partition, committed: 0, lag })),
});
const groups = [
  g("small", 1, [["orders", 0, 5]]),
  g("big", 2, [["orders", 0, 100], ["orders", 1, 50], ["pay", 0, 7]]),
  g("idle", 0, [["orders", 0, 9]], "Empty"),
  g("none", 0, [], "Empty"),
];
const snap = (gs: Group[]): Snapshot => ({ cluster: "c", brokers: 1, brokerList: [], topics: [], groups: gs });

it("lagRows sorts by total lag descending and flags groups without members", () => {
  const rows = lagRows(groups);
  expect(rows.map((r) => [r.id, r.total, r.inactive])).toEqual([
    ["big", 157, false],
    ["idle", 9, true],
    ["small", 5, false],
    ["none", 0, true],
  ]);
  expect(rows[0].topics).toEqual([
    { topic: "orders", total: 150, partitions: [{ partition: 0, lag: 100 }, { partition: 1, lag: 50 }] },
    { topic: "pay", total: 7, partitions: [{ partition: 0, lag: 7 }] },
  ]);
});

it("appendLag adds one sample per group and caps history", () => {
  let h = {};
  for (let i = 0; i < LAG_HISTORY_CAP + 5; i++) h = appendLag(h, [g("a", 1, [["t", 0, i]])]);
  const a = (h as Record<string, number[]>).a;
  expect(a).toHaveLength(LAG_HISTORY_CAP);
  expect(a.at(-1)).toBe(LAG_HISTORY_CAP + 4);
});

it("renders per-partition lag, totals, inactive flag and a sparkline", () => {
  const { container } = render(<LagPanel snap={snap(groups)} hist={{}} onOpenGroup={noop} />);
  const big = screen.getByRole("region", { name: "big" });
  expect(within(big).getByText("157")).toBeTruthy();
  expect(within(big).getByText("P1")).toBeTruthy();
  expect(within(big).getByText("50")).toBeTruthy();
  expect(within(big).queryByText("No active members")).toBeNull();
  expect(within(screen.getByRole("region", { name: "idle" })).getByText("No active members")).toBeTruthy();
  const order = screen.getAllByRole("region").slice(1).map((r) => r.getAttribute("aria-label"));
  expect(order).toEqual(["big", "idle", "small", "none"]);
  expect(container.querySelectorAll("svg.spark")).toHaveLength(4);
});

it("draws the sparkline from the history it is given", () => {
  const pts = (hist: Record<string, number[]>) => {
    const { container, unmount } = render(<LagPanel snap={snap([g("a", 1, [["t", 0, 9]])])} hist={hist} onOpenGroup={noop} />);
    const n = container.querySelector("svg.spark polyline")?.getAttribute("points")?.split(" ").length ?? 0;
    unmount();
    return n;
  };
  expect(pts({ a: [1, 2, 3, 9] })).toBe(pts({ a: [1, 2, 3] }) + 1);
});

it("shows an empty state with zero groups", () => {
  render(<LagPanel snap={snap([])} hist={{}} onOpenGroup={noop} />);
  expect(screen.getByText("No consumer groups")).toBeTruthy();
});

it("opens a group via the callback and shows no inline details", () => {
  const onOpenGroup = vi.fn();
  render(<LagPanel snap={snap(groups)} hist={{}} onOpenGroup={onOpenGroup} />);
  fireEvent.click(within(screen.getByRole("region", { name: "big" })).getByRole("button", { name: "big" }));
  expect(onOpenGroup).toHaveBeenCalledWith("big");
  expect(screen.queryByRole("button", { name: "Delete group" })).toBeNull();
});
