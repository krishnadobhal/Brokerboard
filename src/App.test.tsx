import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

const snap = {
  cluster: "demo",
  brokers: 3,
  topics: [
    { name: "orders", internal: false, rate: 10, partitions: [{ id: 0, low: 0, high: 5, leader: 1, rate: 10 }] },
    { name: "payments", internal: false, rate: 1, partitions: [] },
  ],
  groups: [{ id: "billing", state: "Stable", members: 1, lag: { orders: 3 }, partitions: [] }],
};

beforeEach(() => {
  mock.mockReset();
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "list_clusters") return [];
    if (cmd === "connect_demo") return { cluster: "demo", brokers: 3 };
    if (cmd === "snapshot") return snap;
    return undefined;
  });
});

it("opens on the connect screen, the demo button leads to the flow screen, a partition opens the stub and Back returns, Disconnect returns", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));

  expect(await screen.findByText("demo")).toBeInTheDocument();
  expect(screen.getByText(/3 brokers/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByText("billing")).toBeInTheDocument());
  expect(mock).toHaveBeenCalledWith("snapshot", { hideInternal: true });

  await user.click(screen.getByText("P0"));
  expect(screen.getByText("messages for orders/P0")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.queryByText("messages for orders/P0")).not.toBeInTheDocument();

  expect(screen.queryByRole("button", { name: "Open demo cluster" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(mock).toHaveBeenCalledWith("disconnect");
  expect(await screen.findByRole("button", { name: "Open demo cluster" })).toBeInTheDocument();
});

it("shows a snapshot error instead of crashing", async () => {
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "list_clusters") return [];
    if (cmd === "connect_demo") return { cluster: "demo", brokers: 3 };
    if (cmd === "snapshot") throw "broker unreachable";
    return undefined;
  });
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  expect(await screen.findByText(/broker unreachable/)).toBeInTheDocument();
});
