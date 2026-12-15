import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import ResetOffsetsDialog from "./ResetOffsetsDialog";
import { setAllowWritesCache } from "../lib/writes";
import { resetSettings } from "../lib/settings";
import { pick } from "../utils/test-utils";
import type { PlanRow, ResetOutcome, ResetPreview } from "../lib/api";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

const row = (partition: number, current: number | null, nw: number, o: Partial<PlanRow> = {}): PlanRow => ({
  partition, current, new: nw, clamped: false,
  delta: current == null ? null : nw - current,
  replayed: current != null && nw < current ? current - nw : 0,
  skipped: current != null && nw > current ? nw - current : 0,
  ...o,
});
const empty = (rows: PlanRow[]): ResetPreview => ({ groupState: "Empty", members: 0, rows, connection: 7 });
let plan: ResetPreview;
let outcomes: ResetOutcome[][];
const calls = (cmd: string) => mock.mock.calls.filter((c) => c[0] === cmd);

beforeEach(() => {
  resetSettings();
  setAllowWritesCache(true);
  mock.mockReset();
  plan = empty([row(0, 100, 0), row(1, 50, 0, { clamped: true })]);
  outcomes = [[{ partition: 0, newOffset: 0, error: null }, { partition: 1, newOffset: 0, error: null }]];
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "reset_offsets_preview") return plan;
    if (cmd === "reset_offsets") {
      const o = outcomes.shift();
      if (!o) throw "no outcome queued";
      return o;
    }
    return undefined;
  });
});

const open = (onDone = vi.fn(), onClose = vi.fn()) => render(<ResetOffsetsDialog cluster="prod" group="billing" topic="orders" partitions={[0, 1]} onDone={onDone} onClose={onClose} />);
const apply = () => screen.queryByRole("button", { name: "Reset offsets" }) as HTMLButtonElement | null;
const type = (v: string) => fireEvent.change(screen.getByLabelText(/Type the group name/), { target: { value: v } });
const ready = async () => { await screen.findByText("100"); };

it("fetches a read-only preview on open and never calls the write", async () => {
  open();
  await ready();
  expect(calls("reset_offsets_preview")[0]![1]).toEqual({ cluster: "prod", group: "billing", topic: "orders", partitions: [0, 1], mode: { kind: "earliest" } });
  expect(screen.getByText(/clamped/i)).toBeTruthy();
  expect(screen.getByText(/150 will be replayed/)).toBeTruthy();
  expect(calls("reset_offsets")).toHaveLength(0);
});

it("keeps Reset offsets disabled until the exact group name is typed", async () => {
  open();
  await ready();
  expect(apply()!.disabled).toBe(true);
  type("billin");
  expect(apply()!.disabled).toBe(true);
  type("billing");
  expect(apply()!.disabled).toBe(false);
  expect(calls("reset_offsets")).toHaveLength(0);
});

it("refuses a group with active members, offers Check again and no apply", async () => {
  plan = { groupState: "Stable", members: 3, rows: [row(0, 100, 0)], connection: 7 };
  open();
  expect((await screen.findByRole("alert")).textContent).toMatch(/no active members.*has 3/);
  expect(apply()).toBeNull();
  plan = empty([row(0, 100, 0)]);
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(calls("reset_offsets_preview")).toHaveLength(2));
  await waitFor(() => expect(apply()).not.toBeNull());
});

it("re-fetches the preview when the mode or the partitions change", async () => {
  open();
  await ready();
  plan = empty([row(0, 100, 400)]);
  fireEvent.click(screen.getByRole("button", { name: "Latest" }));
  await waitFor(() => expect(calls("reset_offsets_preview").at(-1)![1]).toMatchObject({ mode: { kind: "latest" } }));
  pick("Partitions", "P1");
  await waitFor(() => expect(calls("reset_offsets_preview").at(-1)![1]).toMatchObject({ partitions: [1] }));
});

it("waits for a date and time in Time mode, then previews with the applied timestamp", async () => {
  open();
  await ready();
  const before = calls("reset_offsets_preview").length;
  fireEvent.click(screen.getByRole("button", { name: "Time" }));
  expect(screen.getByRole("button", { name: /Pick a date and time/ })).toBeTruthy();
  expect(calls("reset_offsets_preview")).toHaveLength(before);
  fireEvent.click(screen.getByRole("button", { name: /Pick a date and time/ }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Pick date and time" })).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(calls("reset_offsets_preview").at(-1)![1]).toMatchObject({ mode: { kind: "time", tsMs: expect.any(Number) } }));
});

it("sends one write per click and shows the per-partition result", async () => {
  const onDone = vi.fn();
  open(onDone);
  await ready();
  type("billing");
  fireEvent.click(apply()!);
  fireEvent.click(apply() ?? document.body); // a second click while busy must not send again
  await screen.findByText(/All 2 partitions were reset/);
  expect(calls("reset_offsets")).toHaveLength(1);
  expect(calls("reset_offsets")[0]![1]).toEqual({ cluster: "prod", connection: 7, group: "billing", topic: "orders", partitions: [0, 1], mode: { kind: "earliest" } });
  expect(screen.getAllByText("Reset")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onDone).toHaveBeenCalled();
});

it("shows per-partition errors and Retry failed re-sends only the failed partitions", async () => {
  outcomes = [
    [{ partition: 0, newOffset: 0, error: null }, { partition: 1, newOffset: 0, error: "billing: GroupAuthorizationFailed" }],
    [{ partition: 1, newOffset: 0, error: null }],
  ];
  open();
  await ready();
  type("billing");
  fireEvent.click(apply()!);
  await screen.findByText(/1 of 2 partitions were reset/);
  expect(screen.getByText(/not authorised/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry failed" }));
  await screen.findByText(/All 2 partitions were reset/);
  expect(calls("reset_offsets")).toHaveLength(2);
  expect(calls("reset_offsets")[1]![1]).toMatchObject({ partitions: [1] });
  expect(screen.queryByRole("button", { name: "Retry failed" })).toBeNull();
});

it("retries with the connection that was submitted even if the preview was cleared meanwhile", async () => {
  let release!: (o: ResetOutcome[]) => void;
  const first = new Promise<ResetOutcome[]>((r) => { release = r; });
  const retry: ResetOutcome[] = [{ partition: 1, newOffset: 0, error: null }];
  let n = 0;
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "reset_offsets_preview") return plan;
    if (cmd === "reset_offsets") return n++ === 0 ? first : retry;
    return undefined;
  });
  open();
  await ready();
  type("billing");
  fireEvent.click(apply()!);
  fireEvent.click(screen.getByRole("button", { name: "Time" })); // clears the preview while the write is pending
  release([{ partition: 0, newOffset: 0, error: null }, { partition: 1, newOffset: 0, error: "billing: GroupAuthorizationFailed" }]);
  fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
  await screen.findByText(/All 2 partitions were reset/);
  expect(calls("reset_offsets")[1]![1]).toMatchObject({ connection: 7, partitions: [1] });
});

it("maps a refused write to a message and lets the user try again", async () => {
  outcomes = [];
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "reset_offsets_preview") return plan;
    throw "billing: NonEmptyGroup (state Stable, 2 members)";
  });
  open();
  await ready();
  type("billing");
  fireEvent.click(apply()!);
  expect((await screen.findByRole("alert")).textContent).toMatch(/still has active members/);
  expect(apply()!.disabled).toBe(false);
});

it("keeps the preview when the parent re-renders with an equal partitions array (the snapshot poll does this)", async () => {
  const r = render(<ResetOffsetsDialog cluster="prod" group="billing" topic="orders" partitions={[0, 1]} onDone={vi.fn()} onClose={vi.fn()} />);
  await ready();
  r.rerender(<ResetOffsetsDialog cluster="prod" group="billing" topic="orders" partitions={[0, 1]} onDone={vi.fn()} onClose={vi.fn()} />);
  await Promise.resolve();
  expect(calls("reset_offsets_preview")).toHaveLength(1);
  expect(screen.getByText("100")).toBeTruthy(); // not reset to "Checking..."
});

it("cannot be dismissed while the write is running", async () => {
  let finish!: (o: ResetOutcome[]) => void;
  mock.mockImplementation(async (cmd: string) => (cmd === "reset_offsets_preview" ? plan : new Promise((res) => (finish = res))));
  const onClose = vi.fn();
  const onDone = vi.fn();
  open(onDone, onClose);
  await ready();
  type("billing");
  fireEvent.click(apply()!);
  await waitFor(() => expect(calls("reset_offsets")).toHaveLength(1));
  expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true })); // Escape
  expect(onClose).not.toHaveBeenCalled();
  finish([{ partition: 0, newOffset: 0, error: null }, { partition: 1, newOffset: 0, error: null }]);
  await screen.findByText(/All 2 partitions were reset/);
});

it("shows the raw English text under a generic message for an unknown error", async () => {
  mock.mockImplementation(async (cmd: string) => {
    if (cmd === "reset_offsets_preview") return plan;
    throw "boom: Weird";
  });
  open();
  await ready();
  type("billing");
  fireEvent.click(apply()!);
  expect((await screen.findByRole("alert")).textContent).toMatch(/boom: Weird/);
});
