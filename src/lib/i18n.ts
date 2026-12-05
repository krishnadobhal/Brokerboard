import { useSyncExternalStore } from "react";
import { en, loadLocalePack, localePacks, locales, type LocaleKey, type LocalePack } from "../locales/index";

const RTL_LANGUAGES = new Set(["ar", "fa", "he", "ur"]);

let active = "en";
let activePack: LocalePack = en;
let switches = 0;
const listeners = new Set<() => void>();

export function resolveLocale(tag: string | undefined, available: ReadonlySet<string>): string {
  if (!tag) return "en";
  let candidate = tag.toLowerCase();
  while (candidate) {
    if (available.has(candidate)) return candidate;
    const separator = candidate.lastIndexOf("-");
    if (separator < 0) break;
    candidate = candidate.slice(0, separator);
  }
  return "en";
}

/** Shows `tag`'s language when its pack is loaded (loadLocale), English otherwise; returns the locale that took effect. */
export function setLocale(tag: string | undefined): string {
  switches += 1;
  return show(resolveLocale(tag, new Set(Object.keys(locales))));
}

/** Loads `tag`'s pack and shows it, unless another language was asked for meanwhile; until then the page keeps the
 * language it shows. Resolves to the locale shown. */
export async function loadLocale(tag: string | undefined): Promise<string> {
  const asked = ++switches;
  const known = new Set([...Object.keys(localePacks), ...Object.keys(locales)]);
  await loadLocalePack(resolveLocale(tag, known)).catch(() => undefined);
  return asked === switches ? show(resolveLocale(tag, new Set(Object.keys(locales)))) : active;
}

function show(resolved: string): string {
  active = resolved;
  activePack = locales[resolved] ?? en;
  // Screen readers pick pronunciation from <html lang>, and index.html ships "en".
  document.documentElement.lang = resolved;
  document.documentElement.dir = RTL_LANGUAGES.has(resolved.split("-")[0]!) ? "rtl" : "ltr";
  listeners.forEach((listener) => listener());
  return resolved;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Re-renders the calling component on every language switch. Call it once at the top of a render. */
export function useLocale(): string {
  return useSyncExternalStore(subscribe, () => active);
}

/** Active pack -> English -> the key itself. `{name}` is filled from params; unknown placeholders stay as written. */
export function t(key: LocaleKey, params?: Record<string, string | number>): string {
  const template = activePack[key] ?? en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params && Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}
