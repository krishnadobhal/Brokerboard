import { useSyncExternalStore } from "react";

/** A saved message. `headers` is one `name: value` per line. `{{var}}` works in key, headers and payload. */
export type Template = { id: string; name: string; key: string; headers: string; payload: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function sanitize(raw: unknown): Template[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Template[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const id = str(o.id);
    const name = str(o.name).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, key: str(o.key), headers: str(o.headers), payload: str(o.payload) });
  }
  return out;
}

const KEY = "kv.templates";
const load = () => {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return [];
  }
};

let current = load();
const subs = new Set<() => void>();
const commit = (next: Template[]) => {
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {} // storage unavailable: templates still work for this session
  subs.forEach((f) => f());
};

export const getTemplates = () => current;
/** Insert, or replace the template with the same id. */
export const saveTemplate = (t: Template) =>
  commit(current.some((x) => x.id === t.id) ? current.map((x) => (x.id === t.id ? t : x)) : [...current, t]);
export const deleteTemplate = (id: string) => commit(current.filter((x) => x.id !== id));
export const resetTemplates = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {}
  current = [];
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
export const useTemplates = () => useSyncExternalStore(subscribe, getTemplates);

// ---- variables ----

const VAR = /\{\{\s*(\w+)\s*\}\}/g;
const BUILTINS: Record<string, () => string> = {
  uuid: () => crypto.randomUUID(),
  now: () => new Date().toISOString(),
  random_int: () => String(Math.floor(Math.random() * 1_000_000)), // ponytail: fixed 0..999999 range, add {{random_int:min:max}} if needed
};

/** Names to prompt for: placeholders in the given texts, minus the built-ins, in order of first use. */
export const userVars = (...texts: string[]) => [
  ...new Set(texts.flatMap((s) => [...s.matchAll(VAR)].map((m) => m[1])).filter((n) => !(n in BUILTINS))),
];

/** Built-ins are generated once per call, so `{{uuid}}` is the same everywhere in one message. */
export function renderer(values: Record<string, string>) {
  const fixed: Record<string, string> = {};
  return (s: string) =>
    s.replace(VAR, (_, n: string) => (n in BUILTINS ? (fixed[n] ??= BUILTINS[n]()) : (values[n] ?? "")));
}

/** Parse `name: value` lines; blank lines are skipped. */
export const parseHeaders = (text: string): [string, string][] =>
  text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const i = l.indexOf(":");
      return i < 0 ? [l.trim(), ""] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    });

/** The payload is treated as JSON when it starts with { or [. Returns the parser's message when invalid, else null. */
export function jsonError(payload: string): string | null {
  const s = payload.trim();
  if (!s.startsWith("{") && !s.startsWith("[")) return null;
  try {
    JSON.parse(s);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
