import { pick } from "./utils/test-utils";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { setSettings } from "./lib/settings";
import { setAllowWritesCache } from "./lib/writes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
// search events: no-op listener
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
const mock = vi.mocked(invoke);

const snap = {
  cluster: "demo",
  brokers: 3,
  topics: [
    { name: "orders", internal: false, rate: 10, partitions: [{ id: 0, low: 0, high: 5, leader: 1, rate: 10, replicas: [1], isr: [1], underReplicated: false }] },
    { name: "payments", internal: false, rate: 1, partitions: [] },
  ],
  groups: [{ id: "billing", state: "Stable", members: 1, memberList: [], assignor: "", lag: { orders: 3 }, partitions: [] }],
};

beforeEach(() => {
  mock.mockReset();
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "list_clusters") return [];
    if (cmd === "connect_demo") return { cluster: "demo", brokers: 3 };
    if (cmd === "snapshot") return snap;
    if (cmd === "read_messages") return { rows: [] };
    return undefined;
  });
});

it("opens on the connect screen, the demo button leads to the flow screen, a partition opens the messages page and Back returns, Disconnect returns", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));

  expect(await screen.findByText("demo")).toBeInTheDocument();
  expect(screen.getByText(/3 brokers/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByText("billing").length).toBeGreaterThan(0));
  expect(mock).toHaveBeenCalledWith("snapshot", { hideInternal: true });

  await user.click(screen.getByText("P0"));
  expect(await screen.findByText("/ partition 0")).toBeInTheDocument();
  expect(mock).toHaveBeenCalledWith("read_messages", { topic: "orders", partition: 0, from: 0, limit: 200 });
  await user.click(screen.getByRole("button", { name: /Back/ }));
  expect(screen.queryByText("/ partition 0")).not.toBeInTheDocument();

  expect(screen.queryByRole("button", { name: "Open demo cluster" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(mock).toHaveBeenCalledWith("disconnect");
  expect(await screen.findByRole("button", { name: "Open demo cluster" })).toBeInTheDocument();
});

it("clicking a topic in Flow opens it in the Topics tab; Back from a partition returns there", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await user.click(await screen.findByRole("button", { name: "orders" }));
  expect(await screen.findByRole("heading", { name: "Partitions" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Topics" })).toBeInTheDocument();
  await user.click(screen.getByText("0 to 5")); // the Topics tab's partition row (Flow stays mounted, hidden)
  expect(await screen.findByText("/ partition 0")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Back/ }));
  expect(await screen.findByRole("heading", { name: "Partitions" })).toBeInTheDocument();
  expect(screen.queryByText("/ partition 0")).not.toBeInTheDocument();
});

it("the Topic panel lists the groups reading it; clicking one opens it in Consumers", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await user.click(await screen.findByRole("button", { name: "orders" }));
  expect(await screen.findByRole("heading", { name: "Consumer groups" })).toBeInTheDocument();
  await user.click(screen.getByRole("cell", { name: "billing" }));
  expect(await screen.findByText("Total lag")).toBeInTheDocument();
});

it("a group in the Topic panel opens in Consumers from the keyboard", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await user.click(await screen.findByRole("button", { name: "orders" }));
  await screen.findByRole("heading", { name: "Consumer groups" });
  screen.getByRole("button", { name: "billing" }).focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Total lag")).toBeInTheDocument();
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

it("auto-connects to the chosen cluster on launch, with the timeout settings", async () => {
  setSettings({ autoConnect: "c1", requestTimeoutSec: 7, connectTimeoutSec: 20 });
  mock.mockImplementation(async (cmd: string) => (cmd === "connect" ? { cluster: "prod", brokers: 2 } : cmd === "snapshot" ? snap : undefined));
  render(<App />);
  expect(await screen.findByText("prod")).toBeInTheDocument();
  expect(mock).toHaveBeenCalledWith("connect", { id: "c1", requestTimeoutSecs: 7, connectTimeoutSecs: 20 });
});

it("shows no read-only badge once connected", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await screen.findByText("demo");
  expect(screen.queryByText("Read-only", { selector: ".ro-badge" })).toBeNull();
});

it("reopens the last partition when remember-last is on", async () => {
  localStorage.setItem("kv.last", JSON.stringify({ topic: "orders", partition: 0 }));
  setSettings({ rememberLast: true });
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await waitFor(() => expect(mock).toHaveBeenCalledWith("read_messages", expect.objectContaining({ topic: "orders", partition: 0 })));
});

describe("cluster switcher in the top bar", () => {
  const saved = [
    { id: "c1", name: "prod", bootstrapServers: "b1:9092", security: "plaintext" },
    { id: "c2", name: "testing", bootstrapServers: "t1:9092", security: "plaintext" },
  ];
  beforeEach(() => {
    mock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "list_clusters") return saved;
      if (cmd === "connect_demo") return { cluster: "demo", brokers: 1 };
      if (cmd === "connect") return { cluster: (args as { id: string }).id === "c2" ? "testing" : "prod", brokers: 2 };
      if (cmd === "snapshot") return snap;
      return undefined;
    });
  });
  const openDemo = async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
    return user;
  };

  it("shows the current cluster and singular broker count", async () => {
    await openDemo();
    const sel = await screen.findByLabelText("Cluster");
    expect(sel).toHaveTextContent("demo");
    expect(screen.getByText(/1 broker$/)).toBeInTheDocument();
    fireEvent.click(sel);
    expect(await screen.findByRole("option", { name: /testing/ })).toBeInTheDocument();
  });

  it("switching connects to the chosen saved cluster", async () => {
    await openDemo();
    await screen.findByRole("combobox", { name: "Cluster" });
    pick("Cluster", "testing");
    expect(mock).toHaveBeenCalledWith("connect", expect.objectContaining({ id: "c2" }));
    await waitFor(() => expect(screen.getByLabelText("Cluster")).toHaveTextContent("testing"));
    expect(screen.getByText(/2 brokers/)).toBeInTheDocument();
  });

  it("a failed switch shows the error and stays connected", async () => {
    await openDemo();
    mock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_clusters") return saved;
      if (cmd === "connect") throw "timed out";
      if (cmd === "snapshot") return snap;
      return undefined;
    });
    await screen.findByRole("combobox", { name: "Cluster" });
    pick("Cluster", "prod");
    expect(await screen.findByText(/timed out/)).toBeInTheDocument();
    expect(screen.getByLabelText("Cluster")).toHaveTextContent("demo");
  });

  it("Add cluster… disconnects and opens the add form", async () => {
    await openDemo();
    await screen.findByRole("combobox", { name: "Cluster" });
    pick("Cluster", "Add cluster…");
    expect(mock).toHaveBeenCalledWith("disconnect");
    expect(await screen.findByRole("heading", { name: "Add cluster" })).toBeInTheDocument();
  });
});

it("drops a reload that answers for another cluster than the one on screen", async () => {
  setSettings({ pollSec: 0 });
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await user.click(await screen.findByRole("button", { name: /Consumers/ }));
  act(() => setAllowWritesCache(true));
  const other = { ...snap, cluster: "other", groups: [{ ...snap.groups[0], id: "stranger" }] };
  mock.mockImplementation(async (cmd: string) => (cmd === "snapshot" ? other : undefined));
  mock.mockClear();
  await user.click(await screen.findByRole("button", { name: "Delete group" }));
  await user.type(screen.getByLabelText(/Type the group name/), "billing");
  await user.click(screen.getAllByRole("button", { name: "Delete group" }).at(-1)!);
  await waitFor(() => expect(mock).toHaveBeenCalledWith("delete_group", { cluster: "demo", group: "billing" }));
  await waitFor(() => expect(mock).toHaveBeenCalledWith("snapshot", { hideInternal: true }));
  await act(async () => {});
  expect(screen.queryByText("stranger")).not.toBeInTheDocument();
});
