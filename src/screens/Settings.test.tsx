import { pick } from "../utils/test-utils";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getSettings } from "../lib/settings";
import { loadLocale } from "../lib/i18n";
import { locales } from "../locales";
import { SettingsButton } from "./Settings";
import { alerts, runAlerts } from "../utils/alerts";
import { sileo } from "sileo";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("1.2.3") }));
vi.mock("sileo", () => ({ sileo: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }, Toaster: () => null }));
const mock = vi.mocked(invoke);

const open = () => {
  if (!screen.queryByRole("button", { name: "Settings" })) render(<SettingsButton />);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  return screen.getByRole("dialog", { name: "Settings" });
};

beforeEach(() => mock.mockReset());

afterEach(() => delete locales.de);

it("renders the sidebar and heading from a loaded de pack", async () => {
  locales.de = { "settings.title": "Einstellungen", "settings.group.appearance": "Darstellung" };
  await loadLocale("de");
  render(<SettingsButton />);
  fireEvent.click(screen.getByRole("button", { name: "Einstellungen" }));
  const d = screen.getByRole("dialog", { name: "Einstellungen" });
  expect(within(d).getByRole("heading", { name: "Einstellungen" })).toBeTruthy();
  expect(within(d).getByRole("button", { name: "Darstellung" })).toBeTruthy();
  expect(within(d).getByRole("button", { name: "Flow" })).toBeTruthy();
});

it("lists every group in the sidebar and opens on Appearance", () => {
  const d = open();
  for (const g of ["Appearance", "Flow", "Messages", "Data display", "Connection", "Alerts", "Keybindings", "Assistant", "Advanced", "About"]) {
    expect(within(d).getByRole("button", { name: g })).toBeTruthy();
  }
  expect(within(d).getByText("Color scheme")).toBeTruthy();
});

it("Keybindings lists the app shortcuts", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Keybindings" }));
  expect(within(d).getByText("Toggle the FPS overlay")).toBeTruthy();
  expect(within(d).getByText("Ctrl+Shift+F")).toBeTruthy();
});

it("applies nothing until Save, and Cancel discards", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Flow" }));
  pick("Poll interval", "5 seconds", d);
  expect(getSettings().pollSec).toBe(2);
  fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(getSettings().pollSec).toBe(2);

  const d2 = open();
  fireEvent.click(within(d2).getByRole("button", { name: "Flow" }));
  pick("Poll interval", "5 seconds", d2);
  fireEvent.click(within(d2).getByRole("button", { name: "Save changes" }));
  expect(getSettings().pollSec).toBe(5);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("Escape closes without saving other groups", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Flow" }));
  pick("Poll interval", "10 seconds", d);
  fireEvent(d, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(getSettings().pollSec).toBe(2);
});

it("Appearance applies instantly and has no Save button", () => {
  const d = open();
  expect(within(d).queryByRole("button", { name: "Save changes" })).toBeNull();
  fireEvent.click(within(d).getByRole("button", { name: /Dark/ }));
  expect(getSettings().scheme).toBe("dark");
  fireEvent.click(within(d).getByRole("button", { name: /Ocean/ }));
  expect(getSettings().theme).toBe("ocean");
  fireEvent.click(within(d).getByRole("button", { name: "Flow" }));
  fireEvent.click(within(d).getByRole("button", { name: "Save changes" }));
  expect(getSettings().scheme).toBe("dark");
});

it("creates a custom theme and selects it instantly", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: /Create theme/ }));
  fireEvent.change(within(d).getByLabelText("Theme name"), { target: { value: "Mine" } });
  fireEvent.click(within(within(d).getByRole("group", { name: "New theme" })).getByRole("button", { name: "Create theme" }));
  const s = getSettings();
  expect(s.customThemes.map((t) => t.name)).toEqual(["Mine"]);
  expect(s.theme).toBe(s.customThemes[0].id);
});

it("clear saved passwords asks first, then calls the backend", async () => {
  mock.mockResolvedValue(2);
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Connection" }));
  fireEvent.click(within(d).getByRole("button", { name: "Clear saved passwords" }));
  expect(mock).not.toHaveBeenCalledWith("clear_passwords");
  fireEvent.click(within(d).getByRole("button", { name: "Confirm clear" }));
  await waitFor(() => expect(mock).toHaveBeenCalledWith("clear_passwords"));
  expect(await within(d).findByText(/Cleared 2/)).toBeTruthy();
});

it("reset restores defaults after Save", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Flow" }));
  pick("Poll interval", "10 seconds", d);
  fireEvent.click(within(d).getByRole("button", { name: "Save changes" }));
  const d2 = open();
  fireEvent.click(within(d2).getByRole("button", { name: "Advanced" }));
  fireEvent.click(within(d2).getByRole("button", { name: "Reset all settings" }));
  fireEvent.click(within(d2).getByRole("button", { name: "Confirm reset" }));
  expect(getSettings().pollSec).toBe(2);
});

it("About shows the app version and copies diagnostics", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "About" }));
  expect(await within(d).findByText("1.2.3")).toBeTruthy();
  fireEvent.click(within(d).getByRole("button", { name: "Copy diagnostics" }));
  await waitFor(() => expect(writeText).toHaveBeenCalled());
  expect(writeText.mock.calls[0][0]).toContain("1.2.3");
  expect(writeText.mock.calls[0][0]).not.toMatch(/password/i);
});

it("About checks for updates only when asked", async () => {
  const f = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ tag_name: "v9.0.0", html_url: "https://example.test/r" }) });
  vi.stubGlobal("fetch", f);
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "About" }));
  await within(d).findByText("1.2.3");
  expect(f).not.toHaveBeenCalled();
  fireEvent.click(within(d).getByRole("button", { name: "Check for updates" }));
  expect(await within(d).findByText("Version 9.0.0 is available.")).toBeTruthy();
  fireEvent.click(within(d).getByRole("button", { name: "Open download page" }));
  expect((await import("@tauri-apps/plugin-opener")).openUrl).toHaveBeenCalledWith("https://example.test/r");
  vi.unstubAllGlobals();
});

it("language dropdown saves the choice live, no restart", () => {
  const d = open();
  expect(within(d).getByRole("combobox", { name: "Language" }).textContent).toContain("System default");
  pick("Language", "Deutsch", d);
  expect(getSettings().language).toBe("de");
});

it("text size accepts any px value", () => {
  const d = open();
  fireEvent.change(within(d).getByLabelText("Text size (px)"), { target: { value: "20" } });
  expect(getSettings().fontSize).toBe(20);
  fireEvent.click(within(d).getByRole("button", { name: "L" }));
  expect(getSettings().fontSize).toBe(16);
});

it("poll interval and live tail interval take a custom value", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Flow" }));
  pick("Poll interval", "Custom", d);
  fireEvent.change(within(d).getByLabelText("Poll interval (seconds)"), { target: { value: "7" } });
  fireEvent.click(within(d).getByRole("button", { name: "Messages" }));
  pick("Live tail interval", "Custom", d);
  fireEvent.change(within(d).getByLabelText("Live tail interval (ms)"), { target: { value: "750" } });
  fireEvent.click(within(d).getByRole("button", { name: "Save changes" }));
  expect(getSettings().pollSec).toBe(7);
  expect(getSettings().tailMs).toBe(750);
});

it("decode key as is picked from a dropdown in Messages and saved", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Messages" }));
  pick("Decode key as", "Int64", d);
  fireEvent.click(within(d).getByRole("button", { name: "Save changes" }));
  expect(getSettings().keyAs).toBe("int64");
});

it("is a native dialog that contains scroll via CSS, not a body lock", () => {
  const d = open();
  expect(d.tagName).toBe("DIALOG");
  expect(document.body.style.overflow).toBe("");
  fireEvent.click(within(d).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("About opens the privacy policy and licenses in a floating panel", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "About" }));
  fireEvent.click(within(d).getByRole("button", { name: "View privacy policy" }));
  const p = within(d).getByRole("group", { name: "Privacy policy" });
  expect(p.textContent).toMatch(/ever leaves your machine/i);
  fireEvent.click(within(p).getByRole("button", { name: "Close" }));
  expect(within(d).queryByRole("group", { name: "Privacy policy" })).toBeNull();
  fireEvent.click(within(d).getByRole("button", { name: "View open source licenses" }));
  const l = within(d).getByRole("group", { name: "Open source licenses" });
  expect(within(l).getByText("react")).toBeTruthy();
  expect(within(l).getByText("rdkafka")).toBeTruthy();
});

it("search filters rows across all groups", async () => {
  const d = open();
  fireEvent.change(within(d).getByRole("searchbox", { name: "Search" }), { target: { value: "language" } });
  await waitFor(() => expect(within(d).queryByText("Text size")).toBeNull());
  expect(within(d).getByText("Language")).toBeTruthy();
  expect(within(d).queryByText("Text size")).toBeNull();
});

it("Alerts: add, edit, toggle and delete rules; pickers come from the last snapshot", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Alerts" }));
  expect(within(d).getByText("No alert rules yet.")).toBeTruthy();

  // no snapshot yet: free-text group
  fireEvent.click(within(d).getByRole("button", { name: "Add lag rule" }));
  const row = within(d).getByRole("group", { name: "Lag" });
  fireEvent.change(within(row).getByRole("textbox", { name: "Consumer group" }), { target: { value: "billing" } });
  fireEvent.change(within(row).getByRole("spinbutton", { name: "Lag over" }), { target: { value: "250" } });
  fireEvent.change(within(row).getByRole("textbox", { name: "Name (optional)" }), { target: { value: "Bill" } });
  expect(alerts.get()).toMatchObject([{ kind: "lag", group: "billing", over: 250, name: "Bill", enabled: true }]);

  fireEvent.click(within(row).getByRole("switch", { name: "Enabled" }));
  expect(alerts.get()[0].enabled).toBe(false);

  // with a snapshot: topic picker is a dropdown
  runAlerts({ cluster: "c", brokers: 1, brokerList: [], groups: [], topics: [{ name: "orders", internal: false, rate: 0, partitions: [] }] }, { fired: {}, hw: {} });
  fireEvent.click(within(d).getByRole("button", { name: "Add no-messages rule" }));
  const idle = within(d).getByRole("group", { name: "No messages" });
  pick("Topic", "orders", idle);
  fireEvent.change(within(idle).getByRole("spinbutton", { name: "No messages for (minutes)" }), { target: { value: "15" } });
  expect(alerts.get()[1]).toMatchObject({ kind: "idle", topic: "orders", minutes: 15 });

  fireEvent.click(within(row).getByRole("button", { name: "Delete rule" }));
  expect(alerts.get().map((r) => r.kind)).toEqual(["idle"]);
});

it("Alerts: a number box can be cleared and retyped; values below 1 are not saved", () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Alerts" }));
  fireEvent.click(within(d).getByRole("button", { name: "Add lag rule" }));
  const box = within(d).getByRole("spinbutton", { name: "Lag over" }) as HTMLInputElement;
  fireEvent.change(box, { target: { value: "" } });
  expect(box.value).toBe("");
  fireEvent.change(box, { target: { value: "0" } });
  expect(alerts.get()[0]).toMatchObject({ over: 1000 });
  fireEvent.change(box, { target: { value: "50" } });
  expect(alerts.get()[0]).toMatchObject({ over: 50 });
  fireEvent.change(box, { target: { value: "" } });
  fireEvent.blur(box);
  expect(box.value).toBe("50");
});

it("Alerts: a new rule starts on the first group/topic so the picker shows a value", () => {
  runAlerts({ cluster: "c", brokers: 1, groups: [{ id: "billing", state: "Stable", members: 1, memberList: [], assignor: "", lag: {}, partitions: [] }], topics: [{ name: "orders", internal: false, rate: 0, partitions: [] }] } as never, { fired: {}, hw: {} });
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Alerts" }));
  fireEvent.click(within(d).getByRole("button", { name: "Add lag rule" }));
  expect(alerts.get()[0]).toMatchObject({ group: "billing" });
  expect(within(within(d).getByRole("group", { name: "Lag" })).getByRole("combobox", { name: "Consumer group" }).textContent).toContain("billing");
  fireEvent.click(within(d).getByRole("button", { name: "Add no-messages rule" }));
  expect(alerts.get()[1]).toMatchObject({ topic: "orders" });
});

it("shows an error toast and keeps the switch off when saving Allow writes fails", async () => {
  mock.mockImplementation((cmd) => (cmd === "set_allow_writes" ? Promise.reject(new Error("disk")) : Promise.resolve(undefined)));
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Advanced" }));
  fireEvent.click(within(d).getByRole("switch", { name: "Allow writes" }));
  await waitFor(() => expect(sileo.error).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not save Allow writes. Try again.", description: "disk" })));
  expect(within(d).getByRole("switch", { name: "Allow writes" }).getAttribute("aria-checked")).toBe("false");
});
