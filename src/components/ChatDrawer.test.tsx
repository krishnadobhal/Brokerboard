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

it("consent does not survive the chat ending (cluster switch)", async () => {
  setup();
  await userEvent.click(screen.getByRole("switch", { name: "Include message contents" }));
  await ask();
  ev({ kind: "ended", reason: "cluster_switch" });
  expect(screen.queryByRole("note")).toBeNull();
});

it("New chat while the first start is pending ends the late chat and never sends", async () => {
  let done: (v: { chatId: string }) => void = () => {};
  vi.mocked(api.chatStart).mockReturnValue(new Promise((r) => (done = r)));
  setup();
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "hi{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  await act(async () => done({ chatId: "late" }));
  await waitFor(() => expect(api.chatEnd).toHaveBeenCalledWith("late"));
  expect(api.chatSend).not.toHaveBeenCalled();
});

it("unmounting while the first start is pending ends the late chat", async () => {
  let done: (v: { chatId: string }) => void = () => {};
  vi.mocked(api.chatStart).mockReturnValue(new Promise((r) => (done = r)));
  const { unmount } = setup();
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "hi{Enter}");
  unmount();
  await act(async () => done({ chatId: "late" }));
  await waitFor(() => expect(api.chatEnd).toHaveBeenCalledWith("late"));
  expect(api.chatSend).not.toHaveBeenCalled();
});

it("Stop while the chat id is pending means the prompt is never sent", async () => {
  let done: (v: { chatId: string }) => void = () => {};
  vi.mocked(api.chatStart).mockReturnValue(new Promise((r) => (done = r)));
  setup();
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "hi{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  await act(async () => done({ chatId: "c1" }));
  expect(api.chatSend).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
});

it("Stop while the prompt is being accepted cancels again once it was accepted", async () => {
  let accept: () => void = () => {};
  vi.mocked(api.chatSend).mockReturnValue(new Promise<void>((r) => (accept = r)));
  setup();
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "hi{Enter}");
  await waitFor(() => expect(api.chatSend).toHaveBeenCalled());
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(api.chatCancel).toHaveBeenCalledTimes(1); // may overtake the send: cancel what is already known
  await act(async () => accept());
  await waitFor(() => expect(api.chatCancel).toHaveBeenCalledTimes(2)); // lands after the prompt was queued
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

it("closed drawer is not displayed as flex", () => {
  const { container } = render(<ChatDrawer cluster="k" context={{ screen: "flow" }} hidden={true} onLink={vi.fn()} />);
  const aside = container.querySelector("aside")!;
  expect(aside).toHaveClass("hidden");
  expect(aside).not.toHaveClass("flex");
});

it("markdown images render alt text, never an img", async () => {
  setup();
  await ask();
  ev({ kind: "delta", text: "see ![pixel](https://evil.test/x.png)" });
  expect(screen.queryByRole("img")).toBeNull();
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText("pixel")).toBeInTheDocument();
});

it("Retry resends the prompt that failed, not the latest one", async () => {
  setup();
  await ask("q1");
  ev({ kind: "error", code: "agent_timeout", message: "x" });
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "q2{Enter}");
  await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(2));
  ev({ kind: "error", code: "agent_timeout", message: "x" });
  await userEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
  await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(3));
  expect(vi.mocked(api.chatSend).mock.calls[2][1]).toBe("q1");
});

it("payload toggle flipped while the chat is starting is synced before send", async () => {
  let resolve: (v: { chatId: string }) => void = () => {};
  vi.mocked(api.chatStart).mockReturnValue(new Promise((r) => (resolve = r)));
  setup();
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "hi{Enter}");
  await userEvent.click(screen.getByRole("switch", { name: "Include message contents" }));
  resolve({ chatId: "c1" });
  await waitFor(() => expect(api.chatSend).toHaveBeenCalled());
  expect(api.chatPayloads).toHaveBeenCalledWith("c1", true);
});

it("payload toggle turned off while the chat is starting is synced as off", async () => {
  let resolve: (v: { chatId: string }) => void = () => {};
  vi.mocked(api.chatStart).mockReturnValue(new Promise((r) => (resolve = r)));
  setup();
  await userEvent.click(screen.getByRole("switch", { name: "Include message contents" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "hi{Enter}");
  await userEvent.click(screen.getByRole("switch", { name: "Include message contents" }));
  resolve({ chatId: "c1" });
  await waitFor(() => expect(api.chatSend).toHaveBeenCalled());
  expect(api.chatPayloads).toHaveBeenLastCalledWith("c1", false);
});
