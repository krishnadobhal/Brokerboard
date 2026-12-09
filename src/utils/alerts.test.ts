import { beforeEach, expect, it, vi } from "vitest";
import type { Snapshot } from "../lib/api";
import { alerts, evaluate, notify, resetAlerts, type AlertState, type Rule } from "./alerts";

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));
import * as plugin from "@tauri-apps/plugin-notification";

const MIN = 60_000;
const snap = (lag: number, high = 10, group = "g", topic = "t"): Snapshot => ({
  brokerList: [],
  cluster: "c",
  brokers: 1,
  topics: [{ name: topic, internal: false, rate: 0, partitions: [{ id: 0, low: 0, high, leader: 1, rate: 0, replicas: [1], isr: [1], underReplicated: false }, { id: 1, low: 0, high: 5, leader: 1, rate: 0, replicas: [1], isr: [1], underReplicated: false }] }],
  groups: [{ id: group, state: "Stable", members: 1, memberList: [], assignor: "", lag: { [topic]: lag }, partitions: [] }],
});
const lagRule = (o: Record<string, unknown> = {}) => ({ id: "r", enabled: true, name: "", cooldownMin: 5, kind: "lag", group: "g", over: 100, ...o }) as Rule;
const idleRule = (o: Record<string, unknown> = {}) => ({ id: "i", enabled: true, name: "", cooldownMin: 5, kind: "idle", topic: "t", minutes: 10, ...o }) as Rule;
const empty: AlertState = { fired: {}, hw: {} };

beforeEach(() => {
  resetAlerts();
  vi.mocked(plugin.isPermissionGranted).mockReset();
  vi.mocked(plugin.requestPermission).mockReset();
  vi.mocked(plugin.sendNotification).mockReset();
});

it("lag over threshold triggers; at or below does not", () => {
  expect(evaluate([lagRule()], snap(101), empty, 0).hits.map((h) => [h.rule.id, h.value])).toEqual([["r", 101]]);
  expect(evaluate([lagRule()], snap(100), empty, 0).hits).toEqual([]);
});

it("cooldown suppresses repeats until it elapses", () => {
  const a = evaluate([lagRule()], snap(500), empty, 0);
  expect(a.hits).toHaveLength(1);
  const b = evaluate([lagRule()], snap(500), a.state, 4 * MIN);
  expect(b.hits).toEqual([]);
  expect(evaluate([lagRule()], snap(500), b.state, 5 * MIN).hits).toHaveLength(1);
});

it("disabled rules never trigger", () => {
  expect(evaluate([lagRule({ enabled: false }), idleRule({ enabled: false })], snap(999), empty, 99 * MIN).hits).toEqual([]);
});

it("missing group or topic does not trigger", () => {
  expect(evaluate([lagRule({ group: "nope" })], snap(999), empty, 0).hits).toEqual([]);
  const s = evaluate([idleRule({ topic: "nope" })], snap(0), empty, 0);
  expect(evaluate([idleRule({ topic: "nope" })], snap(0), s.state, 99 * MIN).hits).toEqual([]);
});

it("no-messages fires once the high watermark is unchanged for M minutes, and resets when it moves", () => {
  let r = evaluate([idleRule()], snap(0, 10), empty, 0);
  expect(r.hits).toEqual([]);
  r = evaluate([idleRule()], snap(0, 10), r.state, 9 * MIN);
  expect(r.hits).toEqual([]);
  r = evaluate([idleRule()], snap(0, 11), r.state, 10 * MIN); // moved: window restarts
  expect(r.hits).toEqual([]);
  r = evaluate([idleRule()], snap(0, 11), r.state, 19 * MIN);
  expect(r.hits).toEqual([]);
  r = evaluate([idleRule()], snap(0, 11), r.state, 20 * MIN);
  expect(r.hits.map((h) => [h.rule.id, h.value])).toEqual([["i", 10]]);
});

it("evaluate does not mutate its input state", () => {
  const s: AlertState = { fired: {}, hw: {} };
  evaluate([lagRule(), idleRule()], snap(500), s, 0);
  expect(s).toEqual({ fired: {}, hw: {} });
});

it("sanitizes the persisted rules", () => {
  localStorage.setItem("kv.alerts", JSON.stringify([
    lagRule({ id: "ok" }),
    idleRule({ id: "ok2" }),
    lagRule({ id: "bad1", over: -1 }),
    lagRule({ id: "bad2", group: "" }),
    idleRule({ id: "bad3", minutes: 0 }),
    lagRule({ id: "bad4", enabled: "yes" }),
    { id: "bad5", kind: "other" },
    "junk",
  ]));
  alerts.reload();
  expect(alerts.get().map((r) => r.id)).toEqual(["ok", "ok2"]);
});

it("add / update / remove persist", () => {
  const id = alerts.add({ enabled: true, name: "", cooldownMin: 1, kind: "lag", group: "g", over: 5 });
  alerts.update(id, { enabled: false });
  expect(JSON.parse(localStorage.getItem("kv.alerts")!)[0].enabled).toBe(false);
  alerts.remove(id);
  expect(alerts.get()).toEqual([]);
});

it("notify requests permission when needed, then sends", async () => {
  vi.mocked(plugin.isPermissionGranted).mockResolvedValue(false);
  vi.mocked(plugin.requestPermission).mockResolvedValue("granted");
  await notify({ rule: lagRule({ name: "Billing" }), value: 250 });
  expect(plugin.requestPermission).toHaveBeenCalled();
  expect(plugin.sendNotification).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining("Billing"), body: expect.stringContaining("250") }));
});

it("notify does not send when permission is denied, and never throws", async () => {
  vi.mocked(plugin.isPermissionGranted).mockResolvedValue(false);
  vi.mocked(plugin.requestPermission).mockResolvedValue("denied");
  await notify({ rule: lagRule(), value: 250 });
  expect(plugin.sendNotification).not.toHaveBeenCalled();
  vi.mocked(plugin.isPermissionGranted).mockRejectedValue(new Error("boom"));
  await expect(notify({ rule: lagRule(), value: 250 })).resolves.toBeUndefined();
});
