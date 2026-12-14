import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import Chat from "./Chat";
import * as api from "../lib/api";
import { getSettings, resetSettings } from "../lib/settings";
import { menuTrigger, pickMenu } from "../utils/test-utils";

vi.mock("../lib/api");
let emit: (m: api.ChatEventMsg) => void = () => {};

beforeEach(() => {
  vi.resetAllMocks();
  resetSettings();
  vi.mocked(api.onChatEvent).mockImplementation(async (cb) => ((emit = cb), () => {}));
  vi.mocked(api.chatStart).mockResolvedValue({ chatId: "c1" });
  vi.mocked(api.chatSend).mockResolvedValue(undefined);
  vi.mocked(api.chatPayloads).mockResolvedValue(undefined);
  vi.mocked(api.chatCancel).mockResolvedValue(undefined);
  vi.mocked(api.chatEnd).mockResolvedValue(undefined);
  vi.mocked(api.chatPrepare).mockResolvedValue(undefined);
  vi.mocked(api.chatSetConfig).mockResolvedValue(undefined);
});

const setup = (onLink = vi.fn()) => render(<Chat cluster="k" context={{ screen: "flow" }} hidden={false} onLink={onLink} />);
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

// a hidden suggestion turn is running: the user's submission waits for it
const withHiddenTurn = async () => {
  setup();
  await ask();
  ev({ kind: "delta", text: "answer" });
  ev({ kind: "done", stopReason: "end_turn" });
  act(() => void vi.advanceTimersByTime(10_000));
  await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(2));
  return screen.getByRole("textbox", { name: "Ask about this cluster" });
};

it("two submissions waiting on the hidden suggestion send one prompt and show one user turn", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const box = await withHiddenTurn();
    fireEvent.change(box, { target: { value: "second" } });
    fireEvent.submit(box.closest("form")!);
    fireEvent.submit(box.closest("form")!);
    ev({ kind: "done", stopReason: "end_turn" });
    await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(3));
    await act(async () => {});
    expect(api.chatSend).toHaveBeenCalledTimes(3);
    expect(screen.getAllByText("second")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("a submission waiting on the hidden suggestion is not sent to a new session when the agent dies; the draft stays", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const box = await withHiddenTurn();
    fireEvent.change(box, { target: { value: "second" } });
    fireEvent.submit(box.closest("form")!);
    ev({ kind: "ended", reason: "crashed" });
    await act(async () => {});
    expect(api.chatStart).toHaveBeenCalledTimes(1);
    expect(api.chatSend).toHaveBeenCalledTimes(2);
    expect(box).toHaveValue("second");
  } finally {
    vi.useRealTimers();
  }
});

it("there is no side rail: the payload switch is in the header and the prompt chips sit above the input", async () => {
  setup();
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(screen.getByRole("switch", { name: "Include message contents" })).toBeInTheDocument();
  await userEvent.click(within(screen.getByRole("group", { name: "Try asking" })).getAllByRole("button")[0]!);
  await waitFor(() => expect(api.chatSend).toHaveBeenCalled());
  expect(screen.queryByRole("group", { name: "Try asking" })).toBeNull(); // chips only while the chat is empty
});

it("hidden chat screen is not displayed as grid", () => {
  const { container } = render(<Chat cluster="k" context={{ screen: "flow" }} hidden={true} onLink={vi.fn()} />);
  const aside = container.firstElementChild!;
  expect(aside).toHaveClass("hidden");
  expect(aside).not.toHaveClass("grid");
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

it("after 10 s idle a hidden turn suggests the next prompt as placeholder; Tab fills it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    setup();
    await ask();
    ev({ kind: "delta", text: "answer" });
    ev({ kind: "done", stopReason: "end_turn" });
    act(() => void vi.advanceTimersByTime(10_000));
    await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.chatSend).mock.calls[1]![1]).toMatch(/follow-up/);
    ev({ kind: "delta", text: "Which group is slowest?" });
    ev({ kind: "done", stopReason: "end_turn" });
    const box = screen.getByRole("textbox", { name: "Ask about this cluster" });
    expect(box).toHaveAttribute("placeholder", "Which group is slowest?");
    expect(screen.queryByText("Which group is slowest?")).toBeNull(); // the hidden turn never reaches the transcript
    await userEvent.click(box);
    await userEvent.keyboard("{Tab}");
    expect(box).toHaveValue("Which group is slowest?");
  } finally {
    vi.useRealTimers();
  }
});

it("no suggestion is requested while the user is typing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    setup();
    await ask();
    ev({ kind: "delta", text: "answer" });
    ev({ kind: "done", stopReason: "end_turn" });
    await userEvent.type(screen.getByRole("textbox", { name: "Ask about this cluster" }), "x");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(api.chatSend).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("shows a thinking indicator until the first answer text arrives", async () => {
  setup();
  await ask();
  expect(screen.getByRole("status")).toBeInTheDocument();
  ev({ kind: "delta", text: "hi" });
  expect(screen.queryByRole("status")).toBeNull();
});

it("names the tool while it runs", async () => {
  setup();
  await ask();
  ev({ kind: "tool", id: "t1", name: "list_topics", state: "running" });
  expect(screen.getByRole("status")).toHaveTextContent("Calling list_topics…");
  ev({ kind: "tool", id: "t1", name: "list_topics", state: "done" });
  expect(screen.getByRole("status")).toHaveTextContent("Thinking…");
});

// ---- provider, model and effort ----

const SELECTORS: api.ChatSelector[] = [
  { category: "model", id: "model", current: "opus", options: [{ value: "opus", name: "Opus" }, { value: "haiku", name: "Haiku" }] },
  { category: "effort", id: "effort", current: "medium", options: [{ value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
];
const row = (name: string) => screen.getByRole("menuitem", { name: new RegExp(`^${name}`) });
const open = () => fireEvent.click(menuTrigger());

it("opening the screen starts the agent with the saved model and effort, and the dropdowns show what it offers", async () => {
  const { setSettings } = await import("../lib/settings");
  setSettings({ assistantModels: { claude: "haiku", codex: "" }, assistantEfforts: { claude: "high", codex: "" } });
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalledWith("c1", "haiku", "high"));
  expect(api.chatSend).not.toHaveBeenCalled();
  open();
  expect(row("Model")).toHaveAttribute("aria-disabled", "true"); // nothing to choose from until the agent reports
  ev({ kind: "config", selectors: SELECTORS });
  expect(menuTrigger()).toHaveTextContent("Claude · Opus · Medium");
  expect(row("Model")).not.toHaveAttribute("aria-disabled");
});

it("picking a model or effort sets it on the running agent and is remembered for that provider", async () => {
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalled());
  ev({ kind: "config", selectors: SELECTORS });
  pickMenu("Model", "Haiku");
  expect(api.chatSetConfig).toHaveBeenCalledWith("c1", "model", "haiku");
  pickMenu("Effort", "High");
  expect(api.chatSetConfig).toHaveBeenCalledWith("c1", "effort", "high");
  await waitFor(() => expect(getSettings().assistantModels).toEqual({ claude: "haiku", codex: "" }));
  await waitFor(() => expect(getSettings().assistantEfforts).toEqual({ claude: "high", codex: "" }));
  ev({ kind: "config", selectors: SELECTORS.map((x) => ({ ...x, current: x.options[1]!.value })) });
  expect(menuTrigger()).toHaveTextContent("Claude · Haiku · High");
});

it("the dropdowns are locked while an answer is running", async () => {
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalled());
  ev({ kind: "config", selectors: SELECTORS });
  await ask();
  expect(menuTrigger()).toBeDisabled();
  ev({ kind: "done", stopReason: "end_turn" });
  expect(menuTrigger()).toBeEnabled();
});

it("changing provider on an empty chat starts a fresh chat with it", async () => {
  setup();
  await waitFor(() => expect(api.chatStart).toHaveBeenCalledTimes(1));
  pickMenu("Provider", "Codex");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(getSettings().assistantAgent).toBe("codex");
  expect(api.chatEnd).toHaveBeenCalledWith("c1");
  await waitFor(() => expect(api.chatStart).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.chatStart).mock.calls[1]![1]).toBe("codex");
});

it("changing provider in a chat with messages asks first; Cancel keeps the chat", async () => {
  setup();
  await ask();
  ev({ kind: "done", stopReason: "end_turn" });
  pickMenu("Provider", "Codex");
  expect(screen.getByRole("dialog", { name: "Switch provider?" })).toHaveTextContent("Codex");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(getSettings().assistantAgent).toBe("claude");
  expect(api.chatEnd).not.toHaveBeenCalled();
  pickMenu("Provider", "Codex");
  await userEvent.click(screen.getByRole("button", { name: "Switch" }));
  expect(getSettings().assistantAgent).toBe("codex");
  expect(api.chatEnd).toHaveBeenCalledWith("c1");
  await waitFor(() => expect(api.chatStart).toHaveBeenCalledTimes(2));
});

it("a hidden chat screen does not start the agent until it is shown", async () => {
  const { rerender } = render(<Chat cluster="k" context={{ screen: "flow" }} hidden={true} onLink={vi.fn()} />);
  expect(api.chatStart).not.toHaveBeenCalled();
  rerender(<Chat cluster="k" context={{ screen: "flow" }} hidden={false} onLink={vi.fn()} />);
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalledTimes(1));
});

it("the menu opens a row's choices on hover and the arrow keys, and Escape steps back out", async () => {
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalled());
  ev({ kind: "config", selectors: SELECTORS });
  const t = menuTrigger();
  fireEvent.keyDown(t, { key: "ArrowDown" });
  expect(screen.getAllByRole("menuitem")).toHaveLength(3); // Provider, Model, Effort
  expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
  fireEvent.keyDown(t, { key: "ArrowDown" }); // Model
  fireEvent.keyDown(t, { key: "ArrowRight" });
  expect(screen.getAllByRole("menuitemradio").map((x) => x.textContent)).toEqual(["Opus✓", "Haiku"]);
  fireEvent.keyDown(t, { key: "ArrowDown" });
  fireEvent.keyDown(t, { key: "Enter" });
  expect(api.chatSetConfig).toHaveBeenCalledWith("c1", "model", "haiku");
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.keyDown(t, { key: "ArrowDown" });
  fireEvent.keyDown(t, { key: "ArrowRight" });
  fireEvent.keyDown(t, { key: "Escape" });
  expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0); // first Escape closes the flyout
  expect(screen.getByRole("menu")).toBeInTheDocument();
  fireEvent.keyDown(t, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
});

it("the menu leaves out a setting the agent does not have", async () => {
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalled());
  ev({ kind: "config", selectors: [SELECTORS[0]!] });
  open();
  expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  expect(menuTrigger()).toHaveTextContent("Claude · Opus");
});

it("a rejected model change is not remembered", async () => {
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalled());
  ev({ kind: "config", selectors: SELECTORS });
  vi.mocked(api.chatSetConfig).mockRejectedValueOnce({ code: "busy" });
  pickMenu("Model", "Haiku");
  await waitFor(() => expect(api.chatSetConfig).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(getSettings().assistantModels).toEqual({ claude: "", codex: "" });
});

it("an agent that reports no settings does not leave Model and Effort rows disabled forever", async () => {
  setup();
  await waitFor(() => expect(api.chatPrepare).toHaveBeenCalled());
  ev({ kind: "config", selectors: [] });
  fireEvent.click(menuTrigger());
  expect(screen.queryByRole("menuitem", { name: /Model/ })).toBeNull();
});
