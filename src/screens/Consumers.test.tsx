import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { setAllowWritesCache } from "../lib/writes";
import type { Group, Snapshot } from "../lib/api";
import Consumers from "./Consumers";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const grp: Group = {
  id: "billing", state: "Stable", members: 1, assignor: "range", lag: { orders: 12000 },
  memberList: [{ id: "m1", clientId: "svc-a", host: "/10.0.0.5", assignment: [{ topic: "orders", partition: 0 }] }],
  partitions: [{ topic: "orders", partition: 0, committed: 5, lag: 12000 }, { topic: "orders", partition: 1, committed: null, lag: 3 }],
};
const part = (id: number, high: number) => ({ id, low: 0, high, leader: 1, replicas: [1], isr: [1], underReplicated: false, rate: 0 });
const snap: Snapshot = { cluster: "c", brokers: 1, brokerList: [], topics: [{ name: "orders", internal: false, rate: 0, partitions: [part(0, 12010), part(1, 77)] }], groups: [grp] };
const setup = (onOpen = vi.fn(), onReload = vi.fn()) => render(<Consumers snap={snap} hist={{ groups: {}, parts: {} }} selected={null} onSelect={() => {}} onOpen={onOpen} onReload={onReload} />);
afterEach(() => setAllowWritesCache(false));

it("shows assignor, log end and opens messages at the committed offset", () => {
  const onOpen = vi.fn();
  setup(onOpen);
  expect(screen.getByText("range")).toBeTruthy();
  expect(screen.getByText("12010")).toBeTruthy(); // log end = the topic's high watermark, not committed + lag
  expect(screen.getByText("77")).toBeTruthy(); // also when nothing is committed
  fireEvent.click(screen.getAllByText("P0")[0].closest("tr")!);
  expect(onOpen).toHaveBeenCalledWith("orders", 0, 5);
});

it("records the fallback group as selected so a later lag reorder keeps the panel", () => {
  const onSelect = vi.fn();
  render(<Consumers snap={snap} hist={{ groups: {}, parts: {} }} selected={null} onSelect={onSelect} onOpen={vi.fn()} onReload={vi.fn()} />);
  expect(onSelect).toHaveBeenCalledWith("billing");
});

it("offers Delete group only when writes are allowed", () => {
  setup();
  expect(screen.queryByRole("button", { name: "Delete group" })).toBeNull();
  act(() => setAllowWritesCache(true));
  fireEvent.click(screen.getByRole("button", { name: "Delete group" }));
  expect(screen.getByLabelText(/Type the group name/)).toBeTruthy();
});

it("reloads the snapshot after a group is deleted", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  const onReload = vi.fn();
  setup(vi.fn(), onReload);
  act(() => setAllowWritesCache(true));
  fireEvent.click(screen.getByRole("button", { name: "Delete group" }));
  fireEvent.change(screen.getByLabelText(/Type the group name/), { target: { value: "billing" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Delete group" }).at(-1)!);
  await act(async () => {});
  expect(onReload).toHaveBeenCalled();
});

it("offers Reset offsets per topic only when writes are allowed", () => {
  setup();
  expect(screen.queryByRole("button", { name: /Reset offsets/ })).toBeNull();
  act(() => setAllowWritesCache(true));
  vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "reset_offsets_preview" ? { groupState: "Empty", members: 0, rows: [], connection: 1 } : undefined));
  fireEvent.click(screen.getByRole("button", { name: "Reset offsets for orders" }));
  expect(screen.getByRole("dialog", { name: "Reset offsets" })).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.some((c) => c[0] === "reset_offsets")).toBe(false); // opening never writes
});
