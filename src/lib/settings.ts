// User settings: one flat object in localStorage, validated on every load and write.
import { useSyncExternalStore } from "react";
import { validTheme, type Theme } from "../utils/themes";
import { localeChoices } from "../locales/index";

export interface Settings {
  // Appearance
  scheme: "system" | "light" | "dark";
  theme: string; // preset id or custom theme id
  customThemes: Theme[];
  animations: boolean;
  fontSize: number; // px, 14 = default
  language: string; // "system" = browser language, otherwise a localeChoices code
  uiFont: "geist" | "system";
  monoFont: "geist-mono" | "consolas" | "system";
  // Flow
  pollSec: number; // 0 = off
  hideInternal: boolean;
  lagWarn: number;
  lagBad: number;
  // Messages
  pageSize: number;
  maxRows: number;
  tailMs: number;
  tailRows: number;
  startAt: "latest" | "earliest" | "last";
  startN: number;
  rememberLast: boolean;
  exportFormat: "json" | "csv";
  // Data display
  timeFormat: "local" | "utc" | "relative";
  valueView: "auto" | "json" | "hex" | "raw";
  binaryAs: "base64" | "utf8";
  keyAs: "text" | "int32" | "int64" | "uuid";
  // Connection
  requestTimeoutSec: number;
  connectTimeoutSec: number;
  autoConnect: string; // "" = never, "last" = last used, otherwise a saved cluster id
  // Assistant
  assistantEnabled: boolean;
  assistantAgent: "claude" | "codex";
  assistantCommands: { claude: string; codex: string };
  /** last chosen model and effort per agent: the agent's own option values; "" = the agent's default */
  assistantModels: { claude: string; codex: string };
  assistantEfforts: { claude: string; codex: string };
  assistantOffsetAtTime: boolean;
  assistantPayloadsDefault: boolean;
  // Advanced
  fpsOverlay: boolean;
}

// TS copy of the pinned presets in src-tauri/src/chat/mod.rs preset(); they can go stale, keep in sync
export const ASSISTANT_COMMANDS = {
  claude: "npx -y @agentclientprotocol/claude-agent-acp@0.116.0",
  codex: "npx -y @agentclientprotocol/codex-acp@2.13.0",
};

export const DEFAULTS: Settings = {
  scheme: "system",
  theme: "classic",
  customThemes: [],
  animations: true,
  fontSize: 14,
  language: "system",
  uiFont: "geist",
  monoFont: "geist-mono",
  pollSec: 2,
  hideInternal: true,
  lagWarn: 100,
  lagBad: 2000,
  pageSize: 200,
  maxRows: 1000,
  tailMs: 1000,
  tailRows: 50,
  startAt: "latest",
  startN: 50,
  rememberLast: false,
  exportFormat: "json",
  timeFormat: "local",
  valueView: "auto",
  binaryAs: "base64",
  keyAs: "text",
  requestTimeoutSec: 10,
  connectTimeoutSec: 30,
  autoConnect: "",
  assistantEnabled: true,
  assistantAgent: "claude",
  assistantCommands: { ...ASSISTANT_COMMANDS },
  assistantModels: { claude: "", codex: "" },
  assistantEfforts: { claude: "", codex: "" },
  assistantOffsetAtTime: true,
  assistantPayloadsDefault: false,
  fpsOverlay: false,
};

const ENUMS: Partial<Record<keyof Settings, readonly string[]>> = {
  scheme: ["system", "light", "dark"],
  assistantAgent: ["claude", "codex"],
  uiFont: ["geist", "system"],
  monoFont: ["geist-mono", "consolas", "system"],
  startAt: ["latest", "earliest", "last"],
  exportFormat: ["json", "csv"],
  timeFormat: ["local", "utc", "relative"],
  valueView: ["auto", "json", "hex", "raw"],
  binaryAs: ["base64", "utf8"],
  keyAs: ["text", "int32", "int64", "uuid"],
};
const RANGE: Partial<Record<keyof Settings, [number, number]>> = {
  fontSize: [10, 24],
  pollSec: [0, 60],
  lagWarn: [1, 1e9],
  lagBad: [2, 1e9],
  pageSize: [50, 500], // the backend caps a read at 500
  maxRows: [200, 5000],
  tailMs: [250, 10000],
  tailRows: [1, 500],
  startN: [1, 500],
  requestTimeoutSec: [2, 120],
  connectTimeoutSec: [2, 120],
};

export function sanitize(raw: unknown): Settings {
  const out: Record<string, unknown> = { ...DEFAULTS };
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      const v = r[k];
      const d = DEFAULTS[k];
      if (k === "customThemes") out[k] = Array.isArray(v) ? v.filter(validTheme) : [];
      else if (k === "assistantCommands" || k === "assistantModels" || k === "assistantEfforts") {
        const c = (v ?? {}) as Record<string, unknown>;
        const fallback = d as Record<string, string>;
        out[k] = Object.fromEntries((["claude", "codex"] as const).map((a) => [a, typeof c[a] === "string" ? c[a] : fallback[a]]));
      } else if (k === "language") out[k] = v === "system" || localeChoices.some((c) => c.code === v) ? v : "system";
      else if (ENUMS[k]) {
        if (ENUMS[k]!.includes(v as string)) out[k] = v;
      } else if (typeof d === "number") {
        const [lo, hi] = RANGE[k] ?? [0, Infinity];
        if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.min(hi, Math.max(lo, Math.round(v)));
      } else if (typeof v === typeof d) out[k] = v;
    }
  }
  const s = out as unknown as Settings;
  if (s.lagWarn >= s.lagBad) s.lagBad = s.lagWarn + 1;
  return s;
}

/** The language tag to load: "system" follows the browser, anything else is taken as chosen. */
export const languageTag = (language: string, browser: string | undefined) =>
  language === "system" ? browser : language;

const KEY = "kv.settings";
const load = () => {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return sanitize(null);
  }
};

let current = load();
const subs = new Set<() => void>();
const commit = (next: Settings) => {
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {} // storage unavailable: settings still apply for this session
  subs.forEach((f) => f());
};

export const getSettings = () => current;
export const setSettings = (patch: Partial<Settings>) => commit(sanitize({ ...current, ...patch }));
export const resetSettings = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {}
  current = { ...DEFAULTS };
  subs.forEach((f) => f());
};
export const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
export const useSettings = () => useSyncExternalStore(subscribe, getSettings);
