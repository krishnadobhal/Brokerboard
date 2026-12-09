import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import ProduceDialog from "./ProduceDialog";
import { getTemplates, resetTemplates, saveTemplate } from"../utils/templates";
import { pick } from"../utils/test-utils";

import { setSettings } from "../lib/settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

beforeEach(() => {
  setSettings({ allowWrites: true });
  resetTemplates();
  mock.mockReset();
  mock.mockResolvedValue({ partition: 1, offset: 42 });
});

const open = (onClose = vi.fn()) => render(<ProduceDialog topic="orders" partition={1} onClose={onClose} />);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const send = () => fireEvent.click(screen.getByRole("button", { name: "Send to partition 1" }));

test("sends the typed message with key, headers and payload", async () => {
  open();
  type("Key", "k1");
  type("Headers (name: value, one per line)", "h: v");
  type("Payload", "hello");
  send();
  await screen.findByText("Sent to partition 1 at offset 42");
  expect(mock).toHaveBeenCalledWith("produce", { topic: "orders", partition: 1, key: "k1", headers: [["h", "v"]], payload: "hello" });
});

test("an empty key is sent as keyless", async () => {
  open();
  type("Payload", "x");
  send();
  await waitFor(() => expect(mock).toHaveBeenCalled());
  expect(mock.mock.calls[0][1]).toMatchObject({ key: null, headers: [] });
});

test("prompts for template variables and fills built-ins at send time", async () => {
  open();
  type("Key", "{{user}}");
  type("Payload", '{"u":"{{user}}","id":"{{uuid}}","n":{{random_int}}}');
  expect(screen.queryByLabelText("Value of uuid")).toBeNull();
  type("Value of user", "ann");
  send();
  await screen.findByText(/^Sent to/);
  const a = mock.mock.calls[0][1] as { key: string; payload: string };
  expect(a.key).toBe("ann");
  expect(JSON.parse(a.payload)).toMatchObject({ u: "ann", id: expect.stringMatching(/^[0-9a-f-]{36}$/), n: expect.any(Number) });
});

test("invalid JSON blocks the send and says why", () => {
  open();
  type("Payload", '{"a":');
  expect(screen.getByRole("alert").textContent).toMatch(/^Invalid JSON payload: /);
  expect((screen.getByRole("button", { name: "Send to partition 1" }) as HTMLButtonElement).disabled).toBe(true);
  send();
  expect(mock).not.toHaveBeenCalled();
});

test("a failed send shows the backend error", async () => {
  mock.mockRejectedValue("not connected");
  open();
  type("Payload", "x");
  send();
  expect((await screen.findByRole("alert")).textContent).toBe("not connected");
});

test("creates, picks, edits and deletes a template", () => {
  open();
  type("Template name", "Greeting");
  type("Payload", "hi {{who}}");
  fireEvent.click(screen.getByRole("button", { name: "Save template" }));
  expect(getTemplates()).toMatchObject([{ name: "Greeting", payload: "hi {{who}}" }]);

  pick("Template", "New message");
  expect((screen.getByLabelText("Payload") as HTMLTextAreaElement).value).toBe("");
  pick("Template", "Greeting");
  expect((screen.getByLabelText("Payload") as HTMLTextAreaElement).value).toBe("hi {{who}}");

  type("Payload", "yo {{who}}");
  fireEvent.click(screen.getByRole("button", { name: "Save template" }));
  expect(getTemplates()).toHaveLength(1);
  expect(getTemplates()[0].payload).toBe("yo {{who}}");

  fireEvent.click(screen.getByRole("button", { name: "Delete template" }));
  expect(getTemplates()).toEqual([]);
  expect((screen.getByLabelText("Payload") as HTMLTextAreaElement).value).toBe("");
});

test("saving needs a name; delete needs a saved template", () => {
  saveTemplate({ id: "t", name: "T", key: "", headers: "", payload: "" });
  open();
  expect((screen.getByRole("button", { name: "Save template" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Delete template" }) as HTMLButtonElement).disabled).toBe(true);
});

test("Close calls onClose", () => {
  const onClose = vi.fn();
  open(onClose);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalled();
});
