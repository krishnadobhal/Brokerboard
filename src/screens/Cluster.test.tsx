import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import type { Snapshot } from "../lib/api";
import Cluster from "./Cluster";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
// stands in for the backend filter, which has its own Rust test
beforeEach(() => {
  vi.mocked(invoke).mockImplementation(async (_cmd, a) => {
    const f = (a as { filter: { query: string; broker: number | null; onlyUrp: boolean } }).filter;
    return snap.topics
      .filter((t) => t.name.includes(f.query))
      .map((t) => ({ ...t, partitions: t.partitions.filter((p) => (!f.onlyUrp || p.underReplicated) && (f.broker === null || p.leader === f.broker)) }))
      .filter((t) => t.partitions.length);
  });
});

const part = (id: number, leader: number, replicas: number[], isr: number[]) => ({
  id, low: 0, high: 10, leader, replicas, isr, underReplicated: isr.length < replicas.length, rate: 0,
});
const snap: Snapshot = {
  cluster: "c",
  brokers: 2,
  brokerList: [{ id: 1, host: "b1.local", port: 9092 }, { id: 2, host: "b2.local", port: 9093 }],
  topics: [
    { name: "orders", internal: false, rate: 0, partitions: [part(0, 1, [1, 2], [1, 2]), part(1, 2, [2, 1], [2])] },
    { name: "payments", internal: false, rate: 0, partitions: [part(0, 1, [1, 2], [1, 2])] },
  ],
  groups: [],
};

it("lists brokers with how many partitions each leads", () => {
  render(<Cluster snap={snap} onOpenTopic={() => {}} onOpenPartition={() => {}} />);
  expect(screen.getAllByText("b1.local:9092")[0]).toBeInTheDocument();
  expect(screen.getAllByText("b2.local:9093")[0]).toBeInTheDocument();
  expect(screen.getByText("leads 2")).toBeInTheDocument();
  expect(screen.getByText("leads 1")).toBeInTheDocument();
});

it("shows leader, replicas and ISR per partition and flags under-replicated ones", async () => {
  render(<Cluster snap={snap} onOpenTopic={() => {}} onOpenPartition={() => {}} />);
  expect(screen.getByText("1 under-replicated")).toBeInTheDocument();
  const row = (await screen.findByText("orders")).closest("tr")!.nextElementSibling!.nextElementSibling as HTMLElement;
  row.querySelectorAll("[role=tooltip]").forEach((e) => e.remove()); // host tooltips live in the DOM
  expect(row.textContent).toContain("P1" + "221"); // leader 2, replicas 2 1, isr 2
  expect(within(row).getByText("Under-replicated")).toBeInTheDocument();
  expect(screen.getAllByText("Under-replicated")).toHaveLength(1);
});

it("sends the under-replicated filter to the backend and opens a partition on click", async () => {
  const onOpen = vi.fn();
  render(<Cluster snap={snap} onOpenTopic={() => {}} onOpenPartition={onOpen} />);
  await screen.findByText("payments");
  fireEvent.click(screen.getByLabelText("Only under-replicated"));
  await waitFor(() => expect(screen.queryByText("payments")).not.toBeInTheDocument());
  expect(invoke).toHaveBeenLastCalledWith("cluster_topics", { filter: { query: "", broker: null, onlyUrp: true } });
  fireEvent.click(screen.getByText("Under-replicated"));
  expect(onOpen).toHaveBeenCalledWith("orders", 1);
});

it("says everything is healthy when nothing is under-replicated", () => {
  const ok = { ...snap, topics: [snap.topics[1]!] };
  render(<Cluster snap={ok} onOpenTopic={() => {}} onOpenPartition={() => {}} />);
  expect(screen.getByText("All partitions fully replicated")).toBeInTheDocument();
});

it("sends the topic-name filter to the backend", async () => {
  render(<Cluster snap={snap} onOpenTopic={() => {}} onOpenPartition={() => {}} />);
  await screen.findByText("orders");
  fireEvent.change(screen.getByPlaceholderText("Topic"), { target: { value: "pay" } });
  await waitFor(() => expect(screen.queryByText("orders")).toBeNull());
  expect(screen.getByText("payments")).toBeInTheDocument();
  expect(invoke).toHaveBeenLastCalledWith("cluster_topics", { filter: { query: "pay", broker: null, onlyUrp: false } });
});
