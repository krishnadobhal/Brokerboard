import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import ReplayDialog from "./ReplayDialog";
import type { MessageRow } from "../lib/api";
import { pick } from "../utils/test-utils";

import { setSettings } from "../lib/settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

const m = (offset: number, over: Partial<MessageRow> = {}): MessageRow => ({
  type: "message", offset, timestampMs: 1, key: `k${offset}`, value: `v${offset}`, kind: "text", size: 2,
  headers: [{ key: "h", value: `x${offset}` }], ...over,
});

beforeEach(() => {
  setSettings({ allowWrites: true });
  mock.mockReset();
  mock.mockResolvedValue({ partition: 0, offset: 1 });
});

// given out of order: the dialog must send by offset
const open = (messages = [m(7), m(5)]) => render(<ReplayDialog topics={["orders", "audit"]} partition={1} messages={messages} onClose={vi.fn()} />);
const review = () => fireEvent.click(screen.getByRole("button", { name: "Review" }));
const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));
const calls = () => mock.mock.calls.map((c) => c[1] as { topic: string; partition: number | null; key: string | null; headers: [string, string][]; payload: string });

test("needs a target topic, then asks for confirmation before sending anything", () => {
  open();
  expect((screen.getByRole("button", { name: "Review" }) as HTMLButtonElement).disabled).toBe(true);
  pick("Target topic", "audit");
  review();
  expect(screen.getByText("Replay 2 messages to topic audit?")).toBeInTheDocument();
  expect(mock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument();
});

test("sends sequentially in offset order keeping key and headers, partition left to Kafka", async () => {
  open();
  pick("Target topic", "audit");
  review();
  send();
  await screen.findByText("Sent 2 of 2");
  expect(calls()).toEqual([
    { topic: "audit", partition: null, key: "k5", headers: [["h", "x5"]], payload: "v5" },
    { topic: "audit", partition: null, key: "k7", headers: [["h", "x7"]], payload: "v7" },
  ]);
});

test("override key (empty = keyless) and drop headers", async () => {
  open([m(5)]);
  pick("Target topic", "audit");
  pick("Key", "Override");
  fireEvent.change(screen.getByLabelText("New key"), { target: { value: "fixed" } });
  pick("Headers", "Drop");
  review();
  send();
  await screen.findByText("Sent 1 of 1");
  expect(calls()[0]).toMatchObject({ key: "fixed", headers: [] });
});

test("reports each failure as partition@offset with the error and continues past it", async () => {
  mock.mockImplementation(async (_c, a) => {
    if ((a as { payload: string }).payload === "v5") throw "broker down";
    return { partition: 0, offset: 1 };
  });
  open();
  pick("Target topic", "audit");
  review();
  send();
  await screen.findByText("Sent 1 of 2");
  expect(screen.getByText("P1@5: broker down")).toBeInTheDocument();
  expect(mock).toHaveBeenCalledTimes(2);
});

test("binary messages cannot be replayed as text and are reported instead of sent", async () => {
  open([m(5, { kind: "bytes", value: "AAEC" })]);
  pick("Target topic", "audit");
  review();
  send();
  await waitFor(() => expect(screen.getByText(/^P1@5: /)).toBeInTheDocument());
  expect(mock).not.toHaveBeenCalled();
});
