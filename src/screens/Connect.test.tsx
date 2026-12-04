import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import Connect from "./Connect";
import type { SavedCluster } from "../api";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

const prod: SavedCluster = { id: "c1", name: "prod", bootstrapServers: "b1:9092,b2:9092", security: "saslSsl", mechanism: "scramSha512", username: "alice" };
const dev: SavedCluster = { id: "c2", name: "dev", bootstrapServers: "localhost:9092", security: "plaintext" };

function backend(clusters: SavedCluster[], handlers: Record<string, (args: any) => unknown> = {}) {
  mock.mockImplementation(async (cmd: string, args?: any) => {
    if (handlers[cmd]) return handlers[cmd](args);
    if (cmd === "list_clusters") return clusters;
    if (cmd === "save_cluster") return { ...args.cluster, id: args.cluster.id || "new" };
    return undefined;
  });
}

const calls = (cmd: string) => mock.mock.calls.filter((c) => c[0] === cmd);

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Add cluster" }));
}

beforeEach(() => mock.mockReset());

describe("saved cluster list", () => {
  it("shows name, servers and a security badge, with Connect / Edit / Delete", async () => {
    backend([prod, dev]);
    render(<Connect onConnected={vi.fn()} />);
    expect(await screen.findByText("prod")).toBeInTheDocument();
    expect(screen.getByText("b1:9092,b2:9092")).toBeInTheDocument();
    expect(screen.getByText("SASL SSL")).toBeInTheDocument();
    expect(screen.getByText("Plaintext")).toBeInTheDocument();
    for (const n of ["Connect prod", "Edit prod", "Delete prod", "Connect dev"]) expect(screen.getByRole("button", { name: n })).toBeInTheDocument();
  });

  it("connect success hands the cluster info to the app", async () => {
    backend([prod], { connect: () => ({ cluster: "prod", brokers: 3 }) });
    const onConnected = vi.fn();
    render(<Connect onConnected={onConnected} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Connect prod" }));
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith({ cluster: "prod", brokers: 3 }));
    expect(mock).toHaveBeenCalledWith("connect", { id: "c1" });
  });

  it("a rejected connect shows the error text and re-enables the button", async () => {
    backend([prod], { connect: () => Promise.reject("SASL authentication failed") });
    const onConnected = vi.fn();
    render(<Connect onConnected={onConnected} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Connect prod" }));
    expect(await screen.findByText(/SASL authentication failed/)).toBeInTheDocument();
    expect(onConnected).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Connect prod" })).toBeEnabled();
  });

  it("the clicked Connect button is busy while connecting", async () => {
    let finish!: (v: unknown) => void;
    backend([prod, dev], { connect: () => new Promise((r) => (finish = r)) });
    render(<Connect onConnected={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Connect prod" }));
    expect(await screen.findByRole("button", { name: "Connect prod" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Connect prod" })).toHaveTextContent("Connecting");
    finish({ cluster: "prod", brokers: 1 });
  });

  it("delete asks for a second click, then calls delete_cluster and reloads", async () => {
    let clusters = [prod, dev];
    backend(clusters, { list_clusters: () => clusters, delete_cluster: () => void (clusters = [dev]) });
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Delete prod" }));
    expect(calls("delete_cluster")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Confirm delete prod" }));
    await waitFor(() => expect(screen.queryByText("prod")).not.toBeInTheDocument());
    expect(mock).toHaveBeenCalledWith("delete_cluster", { id: "c1" });
  });
});

describe("demo", () => {
  it("Open demo cluster calls connect_demo", async () => {
    backend([], { connect_demo: () => ({ cluster: "demo", brokers: 3 }) });
    const onConnected = vi.fn();
    render(<Connect onConnected={onConnected} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Open demo cluster" }));
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith({ cluster: "demo", brokers: 3 }));
    expect(calls("connect_demo")).toHaveLength(1);
  });
});

describe("cluster form", () => {
  it("needs a name and valid host:port servers before Save is enabled", async () => {
    backend([]);
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await openForm(user);
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText("Name"), "local");
    expect(save).toBeDisabled(); // servers still empty

    await user.type(screen.getByLabelText("Bootstrap servers"), "localhost");
    expect(save).toBeDisabled(); // no port
    expect(screen.getByText(/host:port/i)).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Bootstrap servers"));
    await user.type(screen.getByLabelText("Bootstrap servers"), "a.example:9092, b.example:9093");
    expect(save).toBeEnabled();

    await user.clear(screen.getByLabelText("Name"));
    expect(save).toBeDisabled();
  });

  it("shows mechanism, username and password only for SASL kinds; password is masked", async () => {
    backend([]);
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await openForm(user);
    const sasl = ["Mechanism", "Username", "Password"];
    for (const l of sasl) expect(screen.queryByLabelText(l)).not.toBeInTheDocument();

    for (const kind of ["saslPlaintext", "saslSsl"]) {
      await user.selectOptions(screen.getByLabelText("Security"), kind);
      for (const l of sasl) expect(screen.getByLabelText(l)).toBeInTheDocument();
      expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    }
    for (const kind of ["ssl", "plaintext"]) {
      await user.selectOptions(screen.getByLabelText("Security"), kind);
      for (const l of sasl) expect(screen.queryByLabelText(l)).not.toBeInTheDocument();
    }
  });

  it("Save sends a plaintext cluster without SASL fields or password", async () => {
    backend([]);
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByLabelText("Name"), "local");
    await user.type(screen.getByLabelText("Bootstrap servers"), "localhost:9092");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("save_cluster")).toHaveLength(1));
    expect(calls("save_cluster")[0][1]).toStrictEqual({ cluster: { name: "local", bootstrapServers: "localhost:9092", security: "plaintext" } });
  });

  it("Save sends SASL fields and the password for a SASL cluster", async () => {
    backend([]);
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByLabelText("Name"), "prod");
    await user.type(screen.getByLabelText("Bootstrap servers"), "b1:9093");
    await user.selectOptions(screen.getByLabelText("Security"), "saslSsl");
    await user.selectOptions(screen.getByLabelText("Mechanism"), "scramSha256");
    await user.type(screen.getByLabelText("Username"), "alice");
    await user.type(screen.getByLabelText("Password"), "s3cret");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("save_cluster")).toHaveLength(1));
    expect(calls("save_cluster")[0][1]).toStrictEqual({
      cluster: { name: "prod", bootstrapServers: "b1:9093", security: "saslSsl", mechanism: "scramSha256", username: "alice" },
      password: "s3cret",
    });
  });

  it("editing prefills, hints 'leave blank to keep', and omits the password when left blank", async () => {
    backend([prod]);
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit prod" }));
    expect(screen.getByLabelText("Name")).toHaveValue("prod");
    expect(screen.getByLabelText("Bootstrap servers")).toHaveValue("b1:9092,b2:9092");
    expect(screen.getByLabelText("Security")).toHaveValue("saslSsl");
    expect(screen.getByLabelText("Mechanism")).toHaveValue("scramSha512");
    expect(screen.getByLabelText("Username")).toHaveValue("alice");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.getByText(/leave blank to keep/i)).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "prod-eu");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("save_cluster")).toHaveLength(1));
    const payload = calls("save_cluster")[0][1] as Record<string, unknown>;
    expect(payload).toStrictEqual({ cluster: { ...prod, name: "prod-eu" } });
    expect("password" in payload).toBe(false);
  });

  it("a failed save shows the error and keeps the form open", async () => {
    backend([], { save_cluster: () => Promise.reject("keychain unavailable") });
    render(<Connect onConnected={vi.fn()} />);
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByLabelText("Name"), "x");
    await user.type(screen.getByLabelText("Bootstrap servers"), "h:1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/keychain unavailable/)).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });
});
