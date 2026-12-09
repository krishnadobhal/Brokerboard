import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { sileo } from "sileo";
import type { Snapshot } from "../lib/api";
import Flow from "./Flow";
import { loadLocale, setLocale } from "../lib/i18n";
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

it("hovering a topic highlights exactly its paths and dims the rest", async () => {
  const { container } = setup();
  await tick(0);
  fireEvent.mouseEnter(container.querySelector('.topic[data-id="payments"]')!);
  const p = paths(container);
  expect(p.filter((x) => x.classList.contains("on"))).toHaveLength(1);
  expect(p.filter((x) => x.classList.contains("dim"))).toHaveLength(2);
  expect(container.querySelector('.topic[data-id="orders"]')).toHaveClass("dim");
  expect(container.querySelector('.group[data-id="billing"]')).toHaveClass("dim");
  expect(container.querySelector('.group[data-id="analytics"]')).not.toHaveClass("dim");
  fireEvent.mouseLeave(container.querySelector('.topic[data-id="payments"]')!);
  expect(container.querySelector(".on, .dim")).toBeNull();
});

it("hovering a group highlights its paths", async () => {
  const { container } = setup();
  await tick(0);
  fireEvent.mouseEnter(container.querySelector('.group[data-id="analytics"]')!);
  expect(paths(container).filter((x) => x.classList.contains("on"))).toHaveLength(2);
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

it("the hide-internal toggle is on by default and re-queries when switched", async () => {
  setup();
  await tick(0);
  const box = screen.getByRole("checkbox", { name: /hide internal/i });
  expect(box).toBeChecked();
  fireEvent.click(box);
  await tick(0);
  expect(snapshotCalls().at(-1)![1]).toEqual({ hideInternal: false });
});

it("clicking a partition row calls onOpenPartition(topic, id)", async () => {
  const onOpen = vi.fn();
  const { container } = setup(onOpen);
  await tick(0);
  const card = container.querySelector('.topic[data-id="orders"]') as HTMLElement;
  fireEvent.click(within(card).getByText("P1"));
  expect(onOpen).toHaveBeenCalledWith("orders", 1);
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

it("shows a loading state until the first snapshot resolves", async () => {
  let resolve!: (s: Snapshot) => void;
  mock.mockReturnValue(new Promise<Snapshot>((r) => (resolve = r)));
  const { container } = setup();
  await tick(0);
  expect(screen.getByText("Loading cluster…")).toBeInTheDocument();
  resolve(snap);
  await tick(0);
  expect(screen.queryByText("Loading cluster…")).toBeNull();
  expect(container.querySelectorAll(".topic")).toHaveLength(2);
});

it("shows a message for a cluster with no topics", async () => {
  mock.mockResolvedValue({ ...snap, topics: [], groups: [] });
  setup();
  await tick(0);
  expect(screen.getByText("No topics in this cluster")).toBeInTheDocument();
  expect(screen.queryByText("No topics or groups match")).toBeNull();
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

it("renders the loaded language pack", async () => {
  locales.de = { "flow.noTopics": "Keine Themen in diesem Cluster" };
  await act(() => loadLocale("de"));
  mock.mockResolvedValue({ ...snap, topics: [], groups: [] });
  setup();
  await tick(0);
  expect(screen.getByText("Keine Themen in diesem Cluster")).toBeInTheDocument();
});

it("keeps a topic expanded across polls", async () => {
  mock.mockResolvedValue(wide);
  const { container } = setup();
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "Show all 8 partitions" }));
  await tick(2100);
  expect(rows(container, "clicks")).toBe(8);
});
