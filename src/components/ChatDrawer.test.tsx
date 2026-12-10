import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import ChatDrawer from "./ChatDrawer";
import * as api from "../lib/api";

vi.mock("../lib/api");
let emit: (m: api.ChatEventMsg) => void = () => {};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.onChatEvent).mockImplementation(async (cb) => ((emit = cb), () => {}));
  vi.mocked(api.chatStart).mockResolvedValue({ chatId: "c1" });
  vi.mocked(api.chatSend).mockResolvedValue(undefined);
  vi.mocked(api.chatPayloads).mockResolvedValue(undefined);
  vi.mocked(api.chatCancel).mockResolvedValue(undefined);
  vi.mocked(api.chatEnd).mockResolvedValue(undefined);
});

const setup = (onLink = vi.fn()) => render(<ChatDrawer cluster="k" context={{ screen: "flow" }} hidden={false} onLink={onLink} />);
const ask = async (q = "hi") => {
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), q + "{Enter}");
  await waitFor(() => expect(api.chatSend).toHaveBeenCalled());
};
const ev = (e: api.ChatEvent) => act(() => emit({ chatId: "c1", ...e }));

it("payload toggle warns, and resets on New chat", async () => {
  setup();
  await userEvent.click(screen.getByRole("switch", { name: "Include message contents" }));
  expect(screen.getByRole("note")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  expect(screen.queryByRole("note")).toBeNull();
});

it("streams deltas into one answer", async () => {
  setup();
  await ask();
  ev({ kind: "delta", text: "Hel" });
  ev({ kind: "delta", text: "lo" });
  expect(screen.getByText("Hello")).toBeInTheDocument();
});

it("error shows mapped message and Retry resends", async () => {
  setup();
  await ask("q");
  ev({ kind: "error", code: "agent_timeout", message: "x" });
  expect(screen.getByRole("alert")).toHaveTextContent("The agent took too long to answer.");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(2));
});

it("brokerboard link is a button, others are text", async () => {
  const onLink = vi.fn();
  setup(onLink);
  await ask();
  ev({ kind: "delta", text: "[t](brokerboard://topic/orders) [x](https://evil.test)" });
  await userEvent.click(screen.getByRole("button", { name: "t" }));
  expect(onLink).toHaveBeenCalledWith({ kind: "topic", name: "orders" });
  expect(screen.queryByRole("link")).toBeNull();
});

it("stop cancels the running turn", async () => {
  setup();
  await ask();
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(api.chatCancel).toHaveBeenCalledWith("c1");
});
