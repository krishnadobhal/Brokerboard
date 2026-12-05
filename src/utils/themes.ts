// Colour themes. A theme is eight colours per mode; every other CSS token in base.css is derived from them.
import type { Settings } from "../lib/settings";
import type { LocaleKey } from "../locales/index";

export interface Palette {
  bg: string;
  panel: string;
  text: string;
  muted: string;
  accent: string;
  ok: string;
  warn: string;
  bad: string;
}
export interface Theme {
  id: string;
  name: string;
  light: Palette;
  dark: Palette;
}
export type Mode = "light" | "dark";

export const PALETTE_KEYS: (keyof Palette)[] = ["bg", "panel", "text", "muted", "accent", "ok", "warn", "bad"];
export const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
export const validTheme = (t: unknown): t is Theme => {
  const x = t as Theme;
  const ok = (p: Palette) => !!p && PALETTE_KEYS.every((k) => isHex(p[k]));
  return !!x && typeof x.id === "string" && typeof x.name === "string" && ok(x.light) && ok(x.dark);
};

const p = (bg: string, panel: string, text: string, muted: string, accent: string, ok: string, warn: string, bad: string): Palette => ({ bg, panel, text, muted, accent, ok, warn, bad });

export const PRESETS: Theme[] = [
  { id: "classic", name: "Classic", light: p("#f7f7f5", "#ffffff", "#1a1a19", "#6a6862", "#3b4bd8", "#1b8f5a", "#b86e00", "#cf2f3a"), dark: p("#121211", "#1b1b1a", "#ececea", "#9a988f", "#8a96ff", "#3cc68a", "#e0962b", "#ff6b76") },
  { id: "ocean", name: "Ocean", light: p("#f2f7fa", "#ffffff", "#12202b", "#5b6e7c", "#0a7ea4", "#138a5e", "#b36b00", "#c8323f"), dark: p("#0b1419", "#121f27", "#e3eef4", "#8aa0ae", "#4cc3e8", "#3cc68a", "#e0a03a", "#ff7a84") },
  { id: "forest", name: "Forest", light: p("#f4f7f2", "#ffffff", "#172016", "#617060", "#2f7d46", "#2f7d46", "#a8690a", "#c43b3b"), dark: p("#0f1511", "#161e18", "#e6efe7", "#93a595", "#5fcf80", "#5fcf80", "#e0a03a", "#ff7a7a") },
  { id: "sunset", name: "Sunset", light: p("#fbf5f0", "#ffffff", "#2a1a14", "#7b6659", "#d9581f", "#1f8a5a", "#b36b00", "#c8283a"), dark: p("#17100d", "#221813", "#f3e8e1", "#b09a8c", "#ff8a50", "#3cc68a", "#e8a43a", "#ff6b76") },
  { id: "rose", name: "Rose", light: p("#faf4f6", "#ffffff", "#241419", "#7a6169", "#c22a68", "#1b8f5a", "#b36b00", "#c8283a"), dark: p("#160e11", "#20151a", "#f3e6eb", "#b39aa4", "#ff6fa3", "#3cc68a", "#e0962b", "#ff7a84") },
  { id: "graphite", name: "Graphite", light: p("#f4f4f4", "#ffffff", "#111111", "#666666", "#222222", "#1b8f5a", "#b86e00", "#cf2f3a"), dark: p("#0e0e0e", "#171717", "#eeeeee", "#999999", "#e5e5e5", "#3cc68a", "#e0962b", "#ff6b76") },
];
/** Preset id -> translation key for its display name; render with t() at the call site. */
export const PRESET_NAME_KEYS: Record<string, LocaleKey> = {
  classic: "settings.theme.classic",
  ocean: "settings.theme.ocean",
  forest: "settings.theme.forest",
  sunset: "settings.theme.sunset",
  rose: "settings.theme.rose",
  graphite: "settings.theme.graphite",
};

export const themeById = (id: string, custom: Theme[]): Theme => [...PRESETS, ...custom].find((t) => t.id === id) ?? PRESETS[0];
export const resolveScheme = (scheme: Settings["scheme"], systemDark: boolean): Mode => (scheme === "system" ? (systemDark ? "dark" : "light") : scheme);

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c: number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
/** `t` of colour `a` over `b`. */
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return hex(x.map((v, i) => v * t + y[i] * (1 - t)));
};
const luminance = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Every CSS custom property base.css reads, derived from one palette. */
export const tokens = (c: Palette, mode: Mode): Record<string, string> => {
  const dark = mode === "dark";
  const line = (t: number) => `1px solid ${mix(c.text, c.bg, t)}`;
  return {
    "--bg": c.bg,
    "--panel": c.panel,
    "--text": c.text,
    "--muted": c.muted,
    "--ok": c.ok,
    "--warn": c.warn,
    "--bad": c.bad,
    "--accent": c.accent,
    "--sel": mix(c.accent, c.panel, dark ? 0.3 : 0.18),
    "--seltext": c.text,
    "--bar-border": line(0.1),
    "--pill-border": line(0.13),
    "--card-border": line(0.14),
    "--card-hover": mix(c.text, c.bg, 0.28),
    "--shadow": dark ? "none" : "0 1px 2px rgba(20, 20, 10, 0.05)",
    "--track": mix(c.text, c.panel, 0.08),
    "--chip": mix(c.ok, c.panel, 0.15),
    "--chip-text": c.ok,
    "--chip-off": mix(c.text, c.panel, 0.06),
    "--on-accent": luminance(c.accent) > 0.5 ? "#101012" : "#ffffff",
    "--knob-shadow": dark ? "rgba(0, 0, 0, 0.5)" : "rgba(0, 0, 0, 0.25)",
    "color-scheme": mode,
  };
};

const UI = { geist: '"Geist", system-ui, sans-serif', system: 'system-ui, "Segoe UI", sans-serif' };
const MONO = { "geist-mono": '"Geist Mono", Consolas, monospace', consolas: 'Consolas, "Courier New", monospace', system: "ui-monospace, Menlo, monospace" };
export const BASE_FONT = 14; // px, body size in base.css

/** Push the appearance settings onto the document: colour tokens, scheme, animations, text size, fonts. */
export function applyAppearance(s: Settings, systemDark: boolean, root: HTMLElement = document.documentElement) {
  const mode = resolveScheme(s.scheme, systemDark);
  const theme = themeById(s.theme, s.customThemes);
  for (const [k, v] of Object.entries(tokens(theme[mode], mode))) root.style.setProperty(k, v);
  root.dataset.scheme = mode;
  root.dataset.anim = s.animations ? "on" : "off";
  root.style.zoom = String(s.fontSize / BASE_FONT);
  root.style.setProperty("--zoom", String(s.fontSize / BASE_FONT)); // viewport units grow with zoom: divide by this
  root.style.setProperty("--ui", UI[s.uiFont]);
  root.style.setProperty("--mono", MONO[s.monoFont]);
}
