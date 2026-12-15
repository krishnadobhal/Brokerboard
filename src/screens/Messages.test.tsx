import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { setAllowWritesCache } from "../lib/writes";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MessageRow, MessagePage, Row, Snapshot } from "../lib/api";
import { loadLocale } from "../lib/i18n";
import { locales } from "../locales";
import Messages from "./Messages";
import { pick } from "../utils/test-utils";
import { bookmarks } from "../utils/saved";
import { resetSettings, setSettings } from "../lib/settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
const mock = vi.mocked(invoke);
// live search-event listeners; unlisten removes one
let listeners: { fn: (e: { payload: unknown }) => void; off: ReturnType<typeof vi.fn> }[] = [];

const snap: Snapshot = {
  brokerList: [],
  cluster: "demo",
  brokers: 3,
  topics: [
    { name: "orders", internal: false, rate: 90, partitions: [
      { id: 0, low: 0, high: 1000, leader: 1, rate: 30, replicas: [1], isr: [1], underReplicated: false },
      { id: 1, low: 0, high: 500, leader: 2, rate: 30, replicas: [1], isr: [1], underReplicated: false },
      { id: 2, low: 0, high: 400, leader: 3, rate: 30, replicas: [1], isr: [1], underReplicated: false },
    ] },
  ],
  groups: [
    { id: "billing", state: "Stable", members: 1, memberList: [], assignor: "", lag: {}, partitions: [{ topic: "orders", partition: 0, committed: 998, lag: 2 }] },
    { id: "shipping", state: "Stable", members: 1, memberList: [], assignor: "", lag: {}, partitions: [{ topic: "orders", partition: 0, committed: null, lag: 1000 }] },
    { id: "other", state: "Stable", members: 1, memberList: [], assignor: "", lag: {}, partitions: [{ topic: "payments", partition: 0, committed: 1, lag: 1 }] },
  ],
};

const msg = (offset: number, over: Partial<MessageRow> = {}): MessageRow => ({
  type: "message", offset, timestampMs: 1_700_000_000_000, key: `order-${offset}`,
  value: JSON.stringify({ orderId: `order-${offset}`, total: 12.5 }), kind: "json", size: 40,
  headers: [{ key: "trace-id", value: "tr-abc123" }], ...over,
});
const page = (...rows: Row[]): MessagePage => ({ rows });
const lastPage = page(msg(995), msg(996), { type: "gap", from: 997, to: 997 }, msg(998), msg(999));

const reads = () => mock.mock.calls.filter((c) => c[0] === "read_messages").map((c) => c[1] as { topic: string; partition: number; from: number; limit: number });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function Harness({ start = 0 }) {
  const [p, setP] = useState(start);
  return <Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={p} snap={snap} onBack={() => {}} onPartition={setP} />;
}
const setup = async (ui = <Harness />) => {
  const r = render(ui);
  await tick(0);
  return r;
};

beforeEach(() => {
  vi.useFakeTimers();
  mock.mockReset();
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? lastPage : undefined));
  listeners = [];
  vi.mocked(listen).mockImplementation(async (_n, fn) => {
    const l = { fn: fn as (e: { payload: unknown }) => void, off: vi.fn(() => void (listeners = listeners.filter((x) => x !== l))) };
    listeners.push(l);
    return l.off;
  });
  setAllowWritesCache(true); // Produce and Replay write, so they only show with writes allowed
});
afterEach(() => {
  resetSettings();
  vi.useRealTimers();
  delete locales.de;
});

it("loads the latest page: from = max(low, high - 200), limit 200", async () => {
  await setup();
  expect(reads()).toEqual([{ topic: "orders", partition: 0, from: 800, limit: 200 }]);
  expect(screen.getByText("order-999")).toBeInTheDocument();
});

it("shows the facts: offset range, retained, leader, write rate", async () => {
  await setup();
  const facts = screen.getByLabelText("Partition facts");
  expect(facts).toHaveTextContent("0 to 1,000");
  expect(facts).toHaveTextContent("1,000 msgs");
  expect(facts).toHaveTextContent("broker 1");
  expect(facts).toHaveTextContent("30 msg/s");
});

it("the partition switcher requests the other partition", async () => {
  await setup();
  fireEvent.click(screen.getByRole("tab", { name: "P1" }));
  await tick(0);
  expect(reads().at(-1)).toEqual({ topic: "orders", partition: 1, from: 300, limit: 200 });
  expect(screen.getByRole("tab", { name: "P1" })).toHaveAttribute("aria-selected", "true");
});

it("go to offset loads a page starting there", async () => {
  await setup();
  fireEvent.change(screen.getByLabelText("Go to offset"), { target: { value: "500" } });
  fireEvent.submit(screen.getByLabelText("Go to offset").closest("form")!);
  await tick(0);
  expect(reads().at(-1)).toEqual({ topic: "orders", partition: 0, from: 500, limit: 200 });
});

// Enter only submits a form with 2+ text inputs when it has a submit button (HTML implicit submission); jsdom can't press Enter, so assert the button.
it("the tools form has a submit button so Enter in the offset box works", async () => {
  await setup();
  expect(screen.getByLabelText("Go to offset").closest("form")!.querySelector("button[type=submit]")).not.toBeNull();
});

// jsdom has no layout, so assert the classes: without a shrinkable column, a long unbroken value stretches .insp and the whole pane scrolls sideways instead of the <pre>.
it("the detail pane gives its single column minmax(0, 1fr) so only the value <pre> scrolls sideways", async () => {
  await setup();
  fireEvent.click(screen.getByText("order-999"));
  const pane = screen.getByLabelText("Message detail");
  expect(pane.className).toContain("grid-cols-[minmax(0,1fr)]");
  expect(pane.querySelector("pre")!.className).toContain("overflow-auto");
});

it("renders one dot per group that has an entry (filled = consumed) and a divider per group", async () => {
  const { container } = await setup();
  const first = container.querySelector(".msg")!; // offset 995: consumed by billing (998), pending for shipping (null)
  const dots = first.querySelectorAll(".dots i");
  expect(dots).toHaveLength(2);
  expect(dots[0]).toHaveClass("done");
  expect(dots[1]).not.toHaveClass("done");
  expect(screen.getByText(/billing is here/)).toBeInTheDocument();
  expect(screen.getByText(/shipping is here/)).toBeInTheDocument();
});

it("renders gap rows as deleted", async () => {
  await setup();
  expect(screen.getByText("offset 997 deleted")).toBeInTheDocument();
});

it("sends the filter text to the backend and shows what it returns", async () => {
  await setup();
  mock.mockImplementation(async () => page(msg(996)));
  fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "ORDER-996" } });
  await tick(300);
  expect(mock.mock.calls.filter((c) => c[0] === "read_messages").at(-1)![1]).toMatchObject({ query: "ORDER-996" });
  expect(screen.getByText("order-996")).toBeInTheDocument();
  expect(screen.queryByText("order-995")).not.toBeInTheDocument();
});

it("the filter hint names key, value and headers, and the filter has its own row above the actions", async () => {
  await setup();
  const filter = screen.getByPlaceholderText("Search key, value or headers");
  expect(filter).toBe(screen.getByLabelText("Filter"));
  const exportBtn = screen.getByRole("button", { name: /Export/ });
  expect(filter.parentElement).not.toBe(exportBtn.parentElement);
  expect(filter.parentElement!.compareDocumentPosition(exportBtn.parentElement!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("sends no keyAs for text, sends the chosen type otherwise", async () => {
  await setup();
  expect(reads()[0]).not.toHaveProperty("keyAs");
  mock.mockClear();
  setSettings({ keyAs: "int32" });
  await tick(300);
  expect(mock.mock.calls.filter((c) => c[0] === "read_messages").at(-1)![1]).toMatchObject({ keyAs: "int32" });
});

it("reloads the page when decode key as changes and shows the decoded key", async () => {
  await setup();
  expect(screen.getByText("order-999")).toBeInTheDocument();
  const before = reads().length;
  mock.mockImplementation(async () => page(msg(999, { key: "42" })));
  setSettings({ keyAs: "int64" });
  await tick(300);
  expect(reads().length).toBe(before + 1);
  expect(screen.getByText("42")).toBeInTheDocument();
  expect(screen.queryByText("order-999")).not.toBeInTheDocument();
});

it("clicking a row shows headers, pretty JSON and per-group status in the detail pane", async () => {
  await setup();
  fireEvent.click(screen.getByText("order-999"));
  const pane = screen.getByLabelText("Message detail");
  expect(pane).toHaveTextContent("Offset 999");
  expect(pane).toHaveTextContent("trace-id");
  expect(pane).toHaveTextContent("tr-abc123");
  expect(pane.querySelector("pre")!.textContent).toBe('{\n  "orderId": "order-999",\n  "total": 12.5\n}');
  expect(pane).toHaveTextContent(/billing\s*2 to go/); // committed 998: 999 - 998 + 1
  expect(pane).toHaveTextContent(/shipping\s*1,000 to go/); // nothing committed: 999 - low(0) + 1
  fireEvent.click(screen.getByText("order-995"));
  expect(pane).toHaveTextContent(/billing\s*consumed/);
});

it("labels binary values as base64", async () => {
  mock.mockImplementation(async () => page(msg(999, { kind: "bytes", value: "/wECAw==", size: 4 })));
  await setup();
  fireEvent.click(screen.getByText("order-999"));
  const pane = screen.getByLabelText("Message detail");
  expect(pane).toHaveTextContent(/base64/i);
  expect(pane.querySelector("pre")!.textContent).toBe("/wECAw==");
});

it("live tail fetches after the last loaded offset once a second, appends, and pauses while the mouse is over the table", async () => {
  await setup();
  mock.mockImplementation(async () => page(msg(1000), msg(1001)));
  fireEvent.click(screen.getByLabelText("Live tail"));
  await tick(1000);
  expect(reads().at(-1)).toEqual({ topic: "orders", partition: 0, from: 1000, limit: 50 });
  expect(screen.getByText("order-1001")).toBeInTheDocument();

  const table = screen.getByRole("region", { name: "Messages" });
  fireEvent.mouseEnter(table);
  // pinned to the bottom: hovering must not stop the tail
  await tick(1000);
  expect(reads().at(-1)!.from).toBe(1002);
  // scrolled away from the bottom: hovering pauses it so rows don't move under the cursor
  const rows = table.querySelector(".rows") as HTMLElement;
  Object.defineProperty(rows, "scrollHeight", { configurable: true, value: 5000 });
  fireEvent.scroll(rows);
  const n = reads().length;
  await tick(3000);
  expect(reads()).toHaveLength(n);
  fireEvent.mouseLeave(table);
  await tick(1000);
  expect(reads().length).toBeGreaterThan(n);
  expect(reads().at(-1)!.from).toBe(1002);
});

it("live tail jumps to the latest page when the partition is far ahead of what is shown", async () => {
  const far = { ...snap, topics: [{ ...snap.topics[0], partitions: [{ ...snap.topics[0].partitions[0], high: 5000 }, ...snap.topics[0].partitions.slice(1)] }] };
  await setup(<Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={0} snap={far} onBack={() => {}} onPartition={() => {}} />);
  fireEvent.click(screen.getByLabelText("Live tail")); // rows end at 999, high is 5000: 50 per tick would never catch up
  await tick(1000);
  expect(reads().at(-1)).toEqual({ topic: "orders", partition: 0, from: 4800, limit: 200 });
});

it("keeps only 1000 rows while tailing", async () => {
  mock.mockImplementation(async (_c, a) => {
    const from = (a as { from: number }).from;
    return page(...Array.from({ length: 50 }, (_, i) => msg(from + i)));
  });
  const behind = { ...snap, topics: [{ ...snap.topics[0], partitions: [{ ...snap.topics[0].partitions[0], high: 1 }] }] }; // the partition end never runs ahead, so no jump to the latest page
  const { container } = await setup(<Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={0} snap={behind} onBack={() => {}} onPartition={() => {}} />);
  fireEvent.click(screen.getByLabelText("Live tail"));
  for (let i = 0; i < 25; i++) await tick(1000); // 25 ticks x 50 rows on top of the first page
  expect(container.querySelectorAll(".msg").length).toBeLessThanOrEqual(1000);
  expect(screen.getByText(/^Showing 1,000 of/)).toBeInTheDocument();
}, 60000); // ponytail: heavy under parallel load (full suite + builds), 2.3s alone

it("shows a read error", async () => {
  mock.mockImplementation(async () => {
    throw "boom";
  });
  await setup();
  expect(screen.getByRole("alert")).toHaveTextContent("boom");
});

it("renders the strings of the active language pack", async () => {
  locales.de = { "msg.liveTail": "Live-Abruf", "msg.noMessages": "Keine Nachrichten ab diesem Offset." };
  await setup();
  await act(async () => {
    await loadLocale("de");
  });
  expect(screen.getByText("Live-Abruf")).toBeInTheDocument();
  mock.mockImplementation(async () => page());
  fireEvent.change(screen.getByLabelText("Go to offset"), { target: { value: "5000" } });
  fireEvent.submit(screen.getByLabelText("Go to offset").closest("form")!);
  await tick(0);
  expect(screen.getByText("Keine Nachrichten ab diesem Offset.")).toBeInTheDocument();
});

it("Back and the breadcrumb call onBack", async () => {
  const onBack = vi.fn();
  await setup(<Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={0} snap={snap} onBack={onBack} onPartition={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Back/ }));
  expect(onBack).toHaveBeenCalled();
  expect(within(screen.getByLabelText("Breadcrumb")).getByText("P0")).toBeInTheDocument();
});

it("Produce opens the produce dialog for the current partition", async () => {
  await setup(<Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={2} snap={snap} onBack={() => {}} onPartition={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Produce" }));
  expect(screen.getByRole("button", { name: "Send to partition 2" })).toBeInTheDocument();
});

it("hides Produce and Replay while writes are off", async () => {
  setAllowWritesCache(false);
  await setup();
  expect(screen.queryByRole("button", { name: "Produce" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Replay" })).toBeNull();
});

// ---- bookmarks and saved queries ----
const openMarks = () => fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
const openQueries = () => fireEvent.click(screen.getByRole("button", { name: "Queries" }));
const stored = (k: string) => JSON.parse(localStorage.getItem(k)!);

it("bookmarks the selected message, toggles it, and re-opens it in the same partition from its offset", async () => {
  await setup();
  fireEvent.click(screen.getByText("order-996"));
  fireEvent.click(screen.getByRole("button", { name: "Bookmark" }));
  expect(stored("kv.bookmarks")).toMatchObject([{ topic: "orders", partition: 0, offset: 996 }]);
  fireEvent.click(screen.getByRole("button", { name: "Remove bookmark" }));
  expect(stored("kv.bookmarks")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Bookmark" }));

  mock.mockClear();
  openMarks();
  fireEvent.click(screen.getByRole("button", { name: "orders P0 @ 996" }));
  await tick(0);
  expect(reads().at(-1)).toMatchObject({ topic: "orders", partition: 0, from: 996 });
  expect(screen.getByRole("heading", { name: "Offset 996" })).toBeInTheDocument();
});

it("opening a bookmark in another partition asks the app to switch, with the offset", async () => {
  const onOpen = vi.fn();
  bookmarks.add({ name: "far", topic: "orders", partition: 2, offset: 77 });
  await setup(<Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={0} snap={snap} onBack={() => {}} onPartition={() => {}} onOpen={onOpen} />);
  openMarks();
  fireEvent.click(screen.getByRole("button", { name: "far" }));
  expect(onOpen).toHaveBeenCalledWith({ topic: "orders", partition: 2, at: 77 });
});

it("the `at` prop loads from that offset and selects it", async () => {
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? page(msg(500), msg(501)) : undefined));
  await setup(<Messages info={{ cluster: "demo", brokers: 3 }} topic="orders" partition={0} snap={snap} at={500} onBack={() => {}} onPartition={() => {}} />);
  expect(reads()[0]).toMatchObject({ from: 500 });
  expect(screen.getByRole("heading", { name: "Offset 500" })).toBeInTheDocument();
});

it("saves the current filter, applies it later from the dropdown, renames and deletes it", async () => {
  await setup();
  const box = screen.getByLabelText("Filter");
  fireEvent.change(box, { target: { value: "order-99" } });
  openQueries();
  fireEvent.click(screen.getByRole("button", { name: "Save current filter" }));
  expect(stored("kv.queries")).toMatchObject([{ name: "order-99", filter: "order-99" }]);

  fireEvent.change(box, { target: { value: "" } });
  pick("Saved queries", "order-99");
  expect(box).toHaveValue("order-99");

  fireEvent.click(screen.getByRole("button", { name: "Rename order-99" }));
  const input = screen.getByRole("textbox", { name: "Rename order-99" });
  fireEvent.change(input, { target: { value: "nines" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(stored("kv.queries")[0].name).toBe("nines");

  fireEvent.click(screen.getByRole("button", { name: "Delete nines" }));
  expect(stored("kv.queries")).toEqual([]);
});

it("cannot save an empty filter", async () => {
  await setup();
  openQueries();
  expect(screen.getByRole("button", { name: "Save current filter" })).toBeDisabled();
});

it("renames and deletes bookmarks", async () => {
  await setup();
  fireEvent.click(screen.getByText("order-995"));
  fireEvent.click(screen.getByRole("button", { name: "Bookmark" }));
  openMarks();
  fireEvent.click(screen.getByRole("button", { name: "Rename orders P0 @ 995" }));
  const input = screen.getByRole("textbox", { name: "Rename orders P0 @ 995" });
  fireEvent.change(input, { target: { value: "first" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(stored("kv.bookmarks")[0].name).toBe("first");
  fireEvent.click(screen.getByRole("button", { name: "Delete first" }));
  expect(stored("kv.bookmarks")).toEqual([]);
});

// ---- replay ----
const box = (offset: number) => screen.getByRole("checkbox", { name: `Select offset ${offset}` });
const replayBtn = () => screen.getByRole("button", { name: "Replay" }) as HTMLButtonElement;

it("Replay is disabled until something is checked or selected; a checkbox does not open the detail pane", async () => {
  await setup();
  expect(replayBtn().disabled).toBe(true);
  fireEvent.click(box(996));
  expect(replayBtn().disabled).toBe(false);
  expect(screen.getByLabelText("Message detail")).toHaveTextContent("Select a message");
  fireEvent.click(box(996));
  expect(replayBtn().disabled).toBe(true);
  fireEvent.click(screen.getByText("order-999"));
  expect(replayBtn().disabled).toBe(false);
});

it("shift-click checks the range between two checkboxes and replays exactly those", async () => {
  await setup();
  fireEvent.click(box(995));
  fireEvent.click(box(998), { shiftKey: true });
  expect([995, 996, 998, 999].map((o) => (box(o) as HTMLInputElement).checked)).toEqual([true, true, true, false]);
  fireEvent.click(replayBtn());
  pick("Target topic", "orders");
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  expect(screen.getByText("Replay 3 messages to topic orders?")).toBeInTheDocument();
});

it("with nothing checked, Replay sends the detail-selected message", async () => {
  await setup();
  fireEvent.click(screen.getByText("order-999"));
  fireEvent.click(replayBtn());
  pick("Target topic", "orders");
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  expect(screen.getByText("Replay 1 message to topic orders?")).toBeInTheDocument();
});

// Seek: time button opens the calendar, Apply seeks this partition
const seeks = () => mock.mock.calls.filter((c) => c[0] === "seek_time").map((c) => c[1] as { topic: string; partition: number; tsMs: number });
const seekApply = async (to: number | null) => {
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? lastPage : cmd === "seek_time" ? to : undefined));
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Seek to time" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Pick date and time" })).getByRole("button", { name: "Apply" }));
  await tick(0);
};

it("seek Apply calls seek_time for the selected partition, then reads from the returned offset", async () => {
  await seekApply(420);
  expect(seeks()).toEqual([{ topic: "orders", partition: 0, tsMs: expect.any(Number) }]);
  expect(reads().at(-1)).toEqual({ topic: "orders", partition: 0, from: 420, limit: 200 });
  expect(screen.queryByRole("dialog", { name: "Pick date and time" })).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it("reopening the seek calendar starts on the date last applied", async () => {
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? lastPage : cmd === "seek_time" ? 420 : undefined));
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Seek to time" }));
  let dlg = screen.getByRole("dialog", { name: "Pick date and time" });
  fireEvent.click(within(dlg).getByRole("button", { name: "Previous month" }));
  fireEvent.click(within(dlg).getAllByRole("button", { pressed: false })[10]!); // an earlier month's 11th
  fireEvent.click(within(dlg).getByRole("button", { name: "Apply" }));
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "Seek to time" }));
  dlg = screen.getByRole("dialog", { name: "Pick date and time" });
  const applied = new Date(seeks()[0]!.tsMs);
  expect(within(dlg).getByRole("button", { pressed: true })).toHaveAccessibleName(new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(applied));
  expect(applied.getMonth()).not.toBe(new Date().getMonth());
});

it("seek clamps the offset to the partition low", async () => {
  await seekApply(-5);
  expect(reads().at(-1)?.from).toBe(0);
});

it("seek null loads the newest page and shows the notice", async () => {
  await seekApply(null);
  expect(reads().at(-1)).toEqual({ topic: "orders", partition: 0, from: 800, limit: 200 });
  expect(screen.getByRole("status")).toHaveTextContent("No message at or after that time");
});

it("seek uses the selected partition and an outside click closes the calendar", async () => {
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? lastPage : cmd === "seek_time" ? 10 : undefined));
  await setup();
  fireEvent.click(screen.getByRole("tab", { name: "P1" }));
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "Seek to time" }));
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("dialog", { name: "Pick date and time" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Seek to time" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await tick(0);
  expect(seeks()[0].partition).toBe(1);
});

// Search partition: scan events stream into the list
const emit = (payload: object) => act(() => listeners.forEach((l) => l.fn({ payload })));
const starts = () => mock.mock.calls.filter((c) => c[0] === "search_start").map((c) => c[1]);
const cancels = () => mock.mock.calls.filter((c) => c[0] === "search_cancel").map((c) => c[1]);
const startSearch = async (q = "") => {
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? lastPage : cmd === "search_start" ? "j1" : undefined));
  const r = await setup();
  if (q) fireEvent.change(screen.getByLabelText("Filter"), { target: { value: q } });
  fireEvent.click(screen.getByRole("button", { name: "Search partition" }));
  await tick(0);
  return r;
};

it("search starts a scan with the filter query and streams matches with progress", async () => {
  await startSearch("order");
  expect(starts()).toEqual([{ topic: "orders", partition: 0, query: "order" }]);
  await emit({ jobId: "j1", type: "matches", rows: [msg(900), msg(890)] });
  await emit({ jobId: "j1", type: "progress", scanned: 1500, matches: 2 });
  expect(screen.getByText("order-900")).toBeInTheDocument();
  expect(screen.queryByText("order-999")).toBeNull(); // page rows are gone
  expect(screen.getByRole("status", { name: "Search status" })).toHaveTextContent("Scanned 1,500 messages, 2 matches");
  await emit({ jobId: "j1", type: "matches", rows: [msg(800)] });
  expect(screen.getByText("order-800")).toBeInTheDocument();
  expect(screen.getByText("order-890")).toBeInTheDocument();
});

it("search ignores events of another job", async () => {
  await startSearch();
  await emit({ jobId: "other", type: "matches", rows: [msg(1)] });
  expect(screen.queryByText("order-1")).toBeNull();
});

it("search mode pauses the live tail", async () => {
  await startSearch();
  expect(screen.getByRole("checkbox", { name: "Live tail" })).toBeDisabled();
});

it("Stop cancels the job, keeps rows and shows the reason", async () => {
  await startSearch();
  await emit({ jobId: "j1", type: "matches", rows: [msg(900)] });
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(cancels()).toEqual([{ jobId: "j1" }]);
  await emit({ jobId: "j1", type: "done", reason: "cancelled", next: 850 });
  expect(screen.getByText("order-900")).toBeInTheDocument();
  expect(screen.getByRole("status", { name: "Search status" })).toHaveTextContent("Stopped");
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
});

it("Continue resumes below the next offset and keeps earlier rows", async () => {
  await startSearch("order");
  await emit({ jobId: "j1", type: "matches", rows: [msg(900)] });
  await emit({ jobId: "j1", type: "done", reason: "scanCap", next: 700 });
  expect(screen.getByRole("status", { name: "Search status" })).toHaveTextContent("scan limit");
  mock.mockImplementation(async (cmd: string) => (cmd === "search_start" ? "j2" : undefined));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await tick(0);
  expect(starts().at(-1)).toEqual({ topic: "orders", partition: 0, query: "order", before: 700 });
  await emit({ jobId: "j2", type: "matches", rows: [msg(600)] });
  expect(screen.getByText("order-900")).toBeInTheDocument();
  expect(screen.getByText("order-600")).toBeInTheDocument();
});

it("a finished scan offers no Continue", async () => {
  await startSearch();
  await emit({ jobId: "j1", type: "done", reason: "finished", next: null });
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
});

it("matches that arrive before the job id is known are kept", async () => {
  let id!: (v: string) => void;
  mock.mockImplementation((cmd: string) => (cmd === "read_messages" ? Promise.resolve(lastPage) : cmd === "search_start" ? new Promise((r) => (id = r as (v: string) => void)) : Promise.resolve(undefined)));
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Search partition" }));
  await emit({ jobId: "j1", type: "matches", rows: [msg(900)] });
  await act(async () => id("j1"));
  expect(screen.getByText("order-900")).toBeInTheDocument();
});

it("Clear cancels a running job and returns to the normal page", async () => {
  await startSearch();
  await emit({ jobId: "j1", type: "matches", rows: [msg(900)] });
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await tick(0);
  expect(cancels()).toEqual([{ jobId: "j1" }]);
  expect(screen.queryByRole("status", { name: "Search status" })).toBeNull();
  expect(screen.getByText("order-999")).toBeInTheDocument();
  expect(screen.queryByText("order-900")).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Live tail" })).toBeEnabled();
});

it("the page filter still reloads the page when no search runs", async () => {
  await setup();
  fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "x" } });
  await tick(300);
  expect(reads().at(-1)).toMatchObject({ from: 800 });
  expect(reads().length).toBe(2);
});

it("the search listener is removed on unmount and on partition change, cancelling the job", async () => {
  const r = await startSearch();
  expect(listeners.length).toBe(1);
  const first = listeners[0];
  fireEvent.click(screen.getByRole("tab", { name: "P1" }));
  await tick(0);
  expect(first.off).toHaveBeenCalled();
  expect(cancels()).toEqual([{ jobId: "j1" }]);
  expect(screen.queryByRole("status", { name: "Search status" })).toBeNull();
  expect(listeners.length).toBe(1);
  const second = listeners[0];
  r.unmount();
  expect(second.off).toHaveBeenCalled();
});

// CodeRabbit review fixes
it("a Search click within the filter debounce is not undone by the pending reload", async () => {
  await startSearch();
  mock.mockClear();
  mock.mockImplementation(async (cmd: string) => (cmd === "read_messages" ? lastPage : cmd === "search_start" ? "j2" : undefined));
  await emit({ jobId: "j1", type: "done", reason: "finished", next: null });
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await tick(0);
  mock.mockClear();
  fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: "Search partition" }));
  await tick(400);
  expect(reads()).toEqual([]);
  expect(screen.getByRole("status", { name: "Search status" })).toBeInTheDocument();
});

it("Continue reuses the query the search started with", async () => {
  await startSearch("order");
  await emit({ jobId: "j1", type: "done", reason: "scanCap", next: 700 });
  fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "other" } });
  mock.mockImplementation(async (cmd: string) => (cmd === "search_start" ? "j2" : undefined));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await tick(0);
  expect(starts().at(-1)).toEqual({ topic: "orders", partition: 0, query: "order", before: 700 });
});

it("Clear loads the latest page whatever the start setting is", async () => {
  setSettings({ startAt: "earliest" });
  await startSearch();
  mock.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await tick(0);
  expect(reads().at(-1)!.from).toBe(800);
});

it("Stop pressed before the job id arrives cancels the job once it does", async () => {
  let id!: (v: string) => void;
  mock.mockImplementation((cmd: string) => (cmd === "read_messages" ? Promise.resolve(lastPage) : cmd === "search_start" ? new Promise((r) => (id = r as (v: string) => void)) : Promise.resolve(undefined)));
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Search partition" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await act(async () => id("j1"));
  expect(cancels()).toEqual([{ jobId: "j1" }]);
});

it("a failed scan says so and offers Continue to retry", async () => {
  await startSearch();
  await emit({ jobId: "j1", type: "done", reason: "failed", next: 700 });
  expect(screen.getByRole("status", { name: "Search status" })).toHaveTextContent("read failed");
  expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
});

it("Search stays disabled until the event listener is registered", async () => {
  let ready!: () => void;
  vi.mocked(listen).mockImplementation(() => new Promise((r) => (ready = () => r(vi.fn() as unknown as () => void))));
  await setup();
  expect(screen.getByRole("button", { name: "Search partition" })).toBeDisabled();
  await act(async () => ready());
  expect(screen.getByRole("button", { name: "Search partition" })).toBeEnabled();
});

it("a seek reply that arrives after switching partition is ignored", async () => {
  let to!: (v: number) => void;
  mock.mockImplementation((cmd: string) => (cmd === "read_messages" ? Promise.resolve(lastPage) : cmd === "seek_time" ? new Promise((r) => (to = r as (v: number) => void)) : Promise.resolve(undefined)));
  await setup();
  fireEvent.click(screen.getByRole("button", { name: "Seek to time" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Pick date and time" })).getByRole("button", { name: "Apply" }));
  fireEvent.click(screen.getByRole("tab", { name: "P1" }));
  await tick(0);
  mock.mockClear();
  await act(async () => to(420));
  expect(reads()).toEqual([]);
});
