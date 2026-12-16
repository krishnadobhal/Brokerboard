import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { sileo } from "sileo";
import type { Snapshot } from "../lib/api";
import Flow from "./Flow";
import { setLocale } from "../lib/i18n";
import { locales } from "../locales";
import { TopBar } from "../components/TopBar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("sileo", () => ({ sileo: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }, Toaster: () => null }));
const toastError = vi.mocked(sileo.error);
const mock = vi.mocked(invoke);

const snap: Snapshot = {
  brokerList: [],
  cluster: "demo",
  brokers: 3,
  topics: [
    { name: "orders", internal: false, rate: 124, partitions: [
      { id: 0, low: 0, high: 1000, leader: 1, rate: 60, replicas: [1], isr: [1], underReplicated: false },
      { id: 1, low: 0, high: 500, leader: 2, rate: 64, replicas: [1], isr: [1], underReplicated: false },
    ] },
    { name: "payments", internal: false, rate: 46, partitions: [{ id: 0, low: 0, high: 200, leader: 1, rate: 46, replicas: [1], isr: [1], underReplicated: false }] },
  ],
  groups: [
    { id: "billing", state: "Stable", members: 2, memberList: [], assignor: "", lag: { orders: 600 }, partitions: [] },
    { id: "analytics", state: "Stable", members: 1, memberList: [], assignor: "", lag: { orders: 18430, payments: 20 }, partitions: [] },
    { id: "idle", state: "Empty", members: 0, memberList: [], assignor: "", lag: {}, partitions: [] },
  ],
};

const info = { cluster: "demo", brokers: 3 };
const setup = (onOpen = vi.fn()) => render(<TopBar info={info}><Flow onDisconnect={() => {}} onOpenTopic={() => {}} onOpenPartition={onOpen} /></TopBar>);
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const paths = (c: HTMLElement) => Array.from(c.querySelectorAll("svg.edges path"));
const snapshotCalls = () => mock.mock.calls.filter((c) => c[0] === "snapshot");

beforeEach(() => {
  vi.useFakeTimers();
  mock.mockReset();
  mock.mockResolvedValue(snap);
});
afterEach(() => {
  vi.useRealTimers();
  setLocale("en");
  delete locales.de;
});

it("renders a card per topic and per group and one path per edge with its level class", async () => {
  const { container } = setup();
  await tick(0);
  expect(container.querySelectorAll(".topic")).toHaveLength(2);
  expect(container.querySelectorAll(".group")).toHaveLength(3);
  const p = paths(container);
  expect(p).toHaveLength(3);
  expect(p.map((x) => x.getAttribute("class"))).toEqual([
    expect.stringContaining("warn"), // billing/orders 600
    expect.stringContaining("bad"), // analytics/orders 18430
    expect.stringContaining("ok"), // analytics/payments 20
  ]);
  expect(snapshotCalls()[0][1]).toEqual({ hideInternal: true });
});

it("polls every 2000 ms and stops after unmount", async () => {
  const { unmount } = setup();
  await tick(0);
  expect(snapshotCalls()).toHaveLength(1);
  await tick(2000);
  expect(snapshotCalls()).toHaveLength(2);
  await tick(2000);
  expect(snapshotCalls()).toHaveLength(3);
  unmount();
  await tick(10000);
  expect(snapshotCalls()).toHaveLength(3);
});

it("toasts a failed poll once per failure streak", async () => {
  setup();
  await tick(0);
  toastError.mockClear();
  mock.mockRejectedValue("broker unreachable");
  await tick(2000);
  await tick(2000);
  expect(toastError).toHaveBeenCalledTimes(1);
  mock.mockResolvedValue(snap);
  await tick(2000);
  mock.mockRejectedValue("broker unreachable");
  await tick(2000);
  expect(toastError).toHaveBeenCalledTimes(2);
});

it("keeps the cards and shows the error when a poll fails", async () => {
  const { container } = setup();
  await tick(0);
  mock.mockRejectedValue("broker unreachable");
  await tick(2000);
  expect(container.querySelectorAll(".topic")).toHaveLength(2);
  expect(screen.getByRole("alert")).toHaveTextContent("broker unreachable");
  expect(snapshotCalls()).toHaveLength(2);
  await tick(2000);
  expect(snapshotCalls()).toHaveLength(3); // keeps polling
  mock.mockResolvedValue(snap);
  await tick(2000);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("typing in the search box asks the backend and shows its (reduced) snapshot", async () => {
  const { container } = setup();
  await tick(0);
  const by = (q: string): Snapshot => {
    const topics = snap.topics.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()));
    const groups = snap.groups.filter((g) => Object.keys(g.lag).some((n) => topics.some((t) => t.name === n)));
    return { ...snap, topics, groups };
  };
  mock.mockImplementation(async (cmd, a) => (cmd === "search_snapshot" ? by((a as { query: string }).query) : snap));
  fireEvent.change(screen.getByRole("searchbox", { name: /search/i }), { target: { value: "PAYM" } });
  await tick(100);
  expect(mock).not.toHaveBeenCalledWith("search_snapshot", expect.anything()); // still debouncing
  await tick(200);
  expect(mock).toHaveBeenCalledWith("search_snapshot", { query: "PAYM", hideInternal: true });
  expect(container.querySelectorAll(".topic")).toHaveLength(1);
  expect(container.querySelectorAll(".group")).toHaveLength(1); // analytics
  expect(paths(container)).toHaveLength(1);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
  await tick(300);
  expect(container.querySelectorAll(".card")).toHaveLength(0);
  expect(screen.getByText("No topics or groups match")).toBeInTheDocument();
});

it("labels broker-down errors as Connection lost", async () => {
  setup();
  await tick(0);
  mock.mockRejectedValue("Kafka error: all brokers down");
  await tick(2000);
  expect(screen.getByRole("alert")).toHaveTextContent(/Connection lost/);
});

const wide: Snapshot = {
  ...snap,
  topics: [{ name: "clicks", internal: false, rate: 1, partitions: Array.from({ length: 8 }, (_, id) => ({ id, low: 0, high: 100 + id, leader: 1, rate: 0, replicas: [1], isr: [1], underReplicated: false })) }, snap.topics[1]],
};
const rows = (c: HTMLElement, topic: string) => c.querySelectorAll(`.topic[data-id="${topic}"] .parts li`).length;

it("shows only the first 5 partitions of a wide topic, with a button to show all and back", async () => {
  mock.mockResolvedValue(wide);
  const onOpen = vi.fn();
  const { container } = setup(onOpen);
  await tick(0);
  expect(rows(container, "clicks")).toBe(5);
  expect(rows(container, "payments")).toBe(1);
  expect(screen.queryByRole("button", { name: /show all/i, hidden: false })).toBe(screen.getByRole("button", { name: "Show all 8 partitions" })); // only the wide topic gets one
  fireEvent.click(screen.getByRole("button", { name: "Show all 8 partitions" }));
  expect(rows(container, "clicks")).toBe(8);
  expect(container.querySelector(".extra")).not.toHaveClass("closing");
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
  expect(rows(container, "clicks")).toBe(8); // still there while it animates closed
  expect(container.querySelector(".extra")).toHaveClass("closing");
  await tick(400);
  expect(rows(container, "clicks")).toBe(5);
});

it("keeps a topic expanded across polls", async () => {
  mock.mockResolvedValue(wide);
  const { container } = setup();
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "Show all 8 partitions" }));
  await tick(2100);
  expect(rows(container, "clicks")).toBe(8);
});
