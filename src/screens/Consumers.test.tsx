import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setAllowWritesCache } from "../lib/writes";
import type { Group, Snapshot } from "../lib/api";
import Consumers from "./Consumers";

const grp: Group = {
  id: "billing", state: "Stable", members: 1, assignor: "range", lag: { orders: 12000 },
  memberList: [{ id: "m1", clientId: "svc-a", host: "/10.0.0.5", assignment: [{ topic: "orders", partition: 0 }] }],
  partitions: [{ topic: "orders", partition: 0, committed: 5, lag: 12000 }, { topic: "orders", partition: 1, committed: null, lag: 3 }],
};
const snap: Snapshot = { cluster: "c", brokers: 1, brokerList: [], topics: [], groups: [grp] };
const setup = (onOpen = vi.fn()) => render(<Consumers snap={snap} hist={{ groups: {}, parts: {} }} selected={null} onSelect={() => {}} onOpen={onOpen} />);
afterEach(() => setAllowWritesCache(false));

it("shows assignor, log end and opens messages at the committed offset", () => {
  const onOpen = vi.fn();
  setup(onOpen);
  expect(screen.getByText("range")).toBeTruthy();
  expect(screen.getByText("12005")).toBeTruthy(); // log end = committed + lag
  fireEvent.click(screen.getAllByText("P0")[0].closest("tr")!);
  expect(onOpen).toHaveBeenCalledWith("orders", 0, 5);
});

it("offers Delete group only when writes are allowed", () => {
  setup();
  expect(screen.queryByRole("button", { name: "Delete group" })).toBeNull();
  act(() => setAllowWritesCache(true));
  fireEvent.click(screen.getByRole("button", { name: "Delete group" }));
  expect(screen.getByLabelText(/Type the group name/)).toBeTruthy();
});
