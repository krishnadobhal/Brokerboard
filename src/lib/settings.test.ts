import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULTS, getSettings, languageTag, resetSettings, sanitize, setSettings, subscribe } from "./settings";
import { applyAppearance, PRESETS, resolveScheme, themeById, tokens, mix } from "../utils/themes";
import { fmtTime, fmtRelative, valueText, keyText, startFrom, exportRows, startOffsetLabel } from "../utils/messages";
import { level } from "../utils/flow";
import type { MessageRow, Row } from "./api";

beforeEach(() => resetSettings());

describe("sanitize", () => {
  it("returns defaults for junk and keeps valid values", () => {
    expect(sanitize(null)).toEqual(DEFAULTS);
    expect(sanitize("x")).toEqual(DEFAULTS);
    expect(sanitize({ pollSec: 5, scheme: "dark" })).toEqual({ ...DEFAULTS, pollSec: 5, scheme: "dark" });
  });
  it("clamps numbers, drops unknown enums and keys", () => {
    const s = sanitize({ pageSize: 99999, maxRows: -4, tailMs: "x", scheme: "neon", bogus: 1, timeFormat: "utc" });
    expect(s.pageSize).toBe(500); // backend MAX_PAGE
    expect(s.maxRows).toBe(200);
    expect(s.tailMs).toBe(DEFAULTS.tailMs);
    expect(sanitize({ fontSize: 22 }).fontSize).toBe(22);
    expect(sanitize({ fontSize: 99 }).fontSize).toBe(24);
    expect(s.scheme).toBe(DEFAULTS.scheme);
    expect(s.timeFormat).toBe("utc");
    expect("bogus" in s).toBe(false);
  });
  it("keyAs defaults to text and accepts only text, int32, int64, uuid", () => {
    expect(DEFAULTS.keyAs).toBe("text");
    for (const k of ["text", "int32", "int64", "uuid"]) expect(sanitize({ keyAs: k }).keyAs).toBe(k);
    expect(sanitize({ keyAs: "float" }).keyAs).toBe("text");
  });
  it("keeps warn below bad", () => {
    const s = sanitize({ lagWarn: 5000, lagBad: 10 });
    expect(s.lagWarn).toBeLessThan(s.lagBad);
  });
  it("drops custom themes with bad colours", () => {
    const good = { id: "custom-1", name: "Mine", light: PRESETS[0].light, dark: PRESETS[0].dark };
    const bad = { id: "custom-2", name: "Bad", light: { ...PRESETS[0].light, bg: "red" }, dark: PRESETS[0].dark };
    expect(sanitize({ customThemes: [good, bad] }).customThemes).toEqual([good]);
  });
});

describe("store", () => {
  it("persists, notifies and resets", () => {
    let n = 0;
    const off = subscribe(() => n++);
    setSettings({ pollSec: 10 });
    expect(getSettings().pollSec).toBe(10);
    expect(JSON.parse(localStorage.getItem("kv.settings")!).pollSec).toBe(10);
    expect(n).toBe(1);
    off();
    resetSettings();
    expect(getSettings()).toEqual(DEFAULTS);
  });
});

describe("themes", () => {
  it("mix blends hex colours", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mix("#102030", "#ffffff", 0)).toBe("#ffffff");
  });
  it("every preset has valid light and dark palettes", () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const p of PRESETS) for (const m of [p.light, p.dark]) for (const c of Object.values(m)) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it("tokens cover what the stylesheet uses and pick a readable on-accent", () => {
    const t = tokens(PRESETS[0].light, "light");
    for (const k of ["--bg", "--panel", "--text", "--accent", "--card-border", "--track", "--chip", "--on-accent", "--sel"]) expect(t[k]).toBeTruthy();
    expect(t["color-scheme"]).toBe("light");
    expect(tokens({ ...PRESETS[0].light, accent: "#ffffff" }, "light")["--on-accent"]).toBe("#101012");
    expect(tokens({ ...PRESETS[0].light, accent: "#000000" }, "light")["--on-accent"]).toBe("#ffffff");
  });
  it("resolveScheme follows the system only for 'system'", () => {
    expect(resolveScheme("system", true)).toBe("dark");
    expect(resolveScheme("system", false)).toBe("light");
    expect(resolveScheme("light", true)).toBe("light");
    expect(resolveScheme("dark", false)).toBe("dark");
  });
  it("themeById falls back to the first preset", () => {
    expect(themeById("nope", []).id).toBe(PRESETS[0].id);
    const mine = { id: "custom-1", name: "Mine", light: PRESETS[1].light, dark: PRESETS[1].dark };
    expect(themeById("custom-1", [mine])).toBe(mine);
  });
  it("applyAppearance sets tokens, scheme, animation flag, zoom and fonts", () => {
    const root = document.createElement("html");
    const ocean = PRESETS.find((p) => p.id === "ocean")!;
    applyAppearance({ ...DEFAULTS, theme: "ocean", scheme: "dark", animations: false, fontSize: 16, uiFont: "system", monoFont: "consolas" }, false, root);
    expect(root.style.getPropertyValue("--bg")).toBe(ocean.dark.bg);
    expect(root.dataset.scheme).toBe("dark");
    expect(root.dataset.anim).toBe("off");
    expect(Number(root.style.zoom)).toBeCloseTo(16 / 14, 3);
    expect(root.style.getPropertyValue("--zoom")).toBe(String(16 / 14));
    expect(root.style.getPropertyValue("--ui")).toContain("system-ui");
    expect(root.style.getPropertyValue("--mono")).toContain("Consolas");
    applyAppearance({ ...DEFAULTS, theme: "ocean", scheme: "system" }, false, root);
    expect(root.style.getPropertyValue("--bg")).toBe(ocean.light.bg);
    expect(root.dataset.anim).toBe("on");
  });
});

describe("formatting", () => {
  const ts = Date.UTC(2026, 11, 5, 8, 9, 10, 11);
  it("utc time", () => {
    expect(fmtTime(ts, false, "utc")).toBe("08:09:10.011");
    expect(fmtTime(ts, true, "utc")).toBe("2026-12-05 08:09:10.011");
    expect(fmtTime(null, false, "utc")).toBe("–");
  });
  it("relative time", () => {
    expect(fmtRelative(ts, ts + 4_000)).toBe("4s ago");
    expect(fmtRelative(ts, ts + 3 * 60_000)).toBe("3m ago");
    expect(fmtRelative(ts, ts + 5 * 3_600_000)).toBe("5h ago");
    expect(fmtRelative(ts, ts + 3 * 86_400_000)).toBe("3d ago");
    expect(fmtRelative(ts, ts - 5000)).toBe("just now");
    expect(fmtTime(ts, false, "relative", ts + 4_000)).toBe("4s ago");
  });
  const msg = (kind: MessageRow["kind"], value: string, key: string | null = null): MessageRow => ({ type: "message", offset: 1, timestampMs: 1, key, value, kind, size: 1, headers: [] });
  it("value views", () => {
    const json = msg("json", '{"a":1}');
    expect(valueText(json, "auto", "base64").text).toBe('{\n  "a": 1\n}');
    expect(valueText(json, "auto", "base64").json).toBe(true);
    expect(valueText(json, "raw", "base64")).toEqual({ text: '{"a":1}', json: false });
    expect(valueText(json, "json", "base64").text).toBe('{\n  "a": 1\n}');
    expect(valueText(msg("text", "hi"), "json", "base64").text).toBe("hi"); // not JSON: shown as is
    expect(valueText(msg("text", "hi"), "hex", "base64").text).toBe("68 69");
  });
  it("binary shows as base64 or utf8", () => {
    const b = msg("bytes", "aGk="); // "hi"
    expect(valueText(b, "auto", "base64").text).toBe("aGk=");
    expect(valueText(b, "auto", "utf8").text).toBe("hi");
    expect(valueText(b, "hex", "base64").text).toBe("68 69");
  });
  it("keys in hex", () => {
    expect(keyText("hi", "hex")).toBe("68 69");
    expect(keyText("hi", "auto")).toBe("hi");
    expect(keyText(null, "hex")).toBe("–");
  });
});

describe("start position and export", () => {
  const p = { low: 100, high: 1000 };
  it("startFrom", () => {
    expect(startFrom(p, "latest", 50, 200)).toBe(800);
    expect(startFrom(p, "earliest", 50, 200)).toBe(100);
    expect(startFrom(p, "last", 50, 200)).toBe(950);
    expect(startFrom({ low: 100, high: 120 }, "latest", 50, 200)).toBe(100);
    expect(startOffsetLabel("last", 50)).toBe("last 50");
  });
  const rows: Row[] = [
    { type: "message", offset: 1, timestampMs: 5, key: 'a,"b"', value: "x\ny", kind: "text", size: 3, headers: [{ key: "h", value: "v" }] },
    { type: "gap", from: 2, to: 3 },
  ];
  it("exports messages only", () => {
    expect(JSON.parse(exportRows(rows, "json"))).toEqual([{ offset: 1, timestampMs: 5, key: 'a,"b"', value: "x\ny", size: 3, headers: [{ key: "h", value: "v" }] }]);
    expect(exportRows(rows, "csv")).toBe('offset,timestampMs,key,value,size\r\n1,5,"a,""b""","x\ny",3');
  });
});

describe("lag thresholds", () => {
  it("level honours custom thresholds", () => {
    expect(level(150)).toBe("warn");
    expect(level(150, { warn: 500, bad: 5000 })).toBe("ok");
    expect(level(6000, { warn: 500, bad: 5000 })).toBe("bad");
  });
});

describe("language", () => {
  it("defaults to the system language", () => {
    expect(DEFAULTS.language).toBe("system");
    expect(sanitize(null).language).toBe("system");
  });
  it("accepts system and every offered locale code", () => {
    for (const code of ["system", "en", "de", "zh-tw"]) expect(sanitize({ language: code }).language).toBe(code);
  });
  it("drops unknown or non-code languages back to system", () => {
    for (const bad of ["xx", "", "DE", 3, null]) expect(sanitize({ language: bad }).language).toBe("system");
  });
  it("resolves system to the browser language and leaves a code alone", () => {
    expect(languageTag("system", "de-DE")).toBe("de-DE");
    expect(languageTag("fr", "de-DE")).toBe("fr");
  });
});

it("assistant defaults and sanitising", async () => {
  const { sanitize, DEFAULTS, ASSISTANT_COMMANDS } = await import("./settings");
  expect(DEFAULTS).toMatchObject({ assistantEnabled: true, assistantAgent: "claude", assistantOffsetAtTime: true, assistantPayloadsDefault: false, assistantCommands: ASSISTANT_COMMANDS });
  const s = sanitize({ assistantAgent: "nope", assistantCommands: { claude: "x", codex: 5 } });
  expect(s.assistantAgent).toBe("claude");
  expect(s.assistantCommands).toEqual({ claude: "x", codex: ASSISTANT_COMMANDS.codex });
  // model and effort are remembered per agent; anything that is not a string per agent falls back to "" (the agent's default)
  expect(DEFAULTS).toMatchObject({ assistantModels: { claude: "", codex: "" }, assistantEfforts: { claude: "", codex: "" } });
  const m = sanitize({ assistantModels: { claude: "opus", codex: 5 }, assistantEfforts: "high" });
  expect(m.assistantModels).toEqual({ claude: "opus", codex: "" });
  expect(m.assistantEfforts).toEqual({ claude: "", codex: "" });
});
