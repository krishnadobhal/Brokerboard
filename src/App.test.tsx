import { pick } from "./utils/test-utils";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { loadLocale, setLocale } from "./lib/i18n";
import { locales } from "./locales";
import { setSettings } from "./lib/settings";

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

it("shows the read-only badge unless turned off", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  expect(await screen.findByText("Read-only", { selector: ".ro-badge" })).toBeInTheDocument();
  unmount();
  setSettings({ readOnlyBadge: false });
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
  await screen.findByText("demo");
  expect(screen.queryByText("Read-only", { selector: ".ro-badge" })).toBeNull();
});

describe("language packs", () => {
  afterEach(() => {
    setLocale("en");
    delete locales.de;
  });

  it("renders the read-only badge in the loaded pack", async () => {
    setSettings({ readOnlyBadge: true });
    locales.de = { "app.readOnlyBadge": "Nur lesen" };
    await loadLocale("de");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open demo cluster" }));
    expect(await screen.findByText("Nur lesen", { selector: ".ro-badge" })).toBeInTheDocument();
  });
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
