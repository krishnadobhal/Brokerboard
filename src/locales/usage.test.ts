import { describe, expect, it } from "vitest";
import en from "./en.json";

// Vite globs the source folder at build/test time, so the test needs no node:fs types.
const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "!../**/*.d.ts"], {
  eager: true,
  query: "?raw",
  import: "default",
});
const englishKeys = new Set(Object.keys(en));

// Literal keys only: t("...") or t('...'). Keys reached through maps such as PRESET_NAME_KEYS or GROUP_KEY are not scanned.
const TRANSLATE_CALL = /(?<![\w$.])t\(\s*(["'])([^"'\n]+)\1/g;

// Product names, protocol terms and units that are never translated.
const ALLOWED_TEXT = new Set([
  "Brokerboard", "Kafka", "JSON", "CSV", "SASL", "SSL", "PLAIN", "TLS", "URL", "ID", "UTC",
  "px", "ms", "KB", "MB", // units
  "broker:9092", // example bootstrap address in a placeholder
]);
// Hard-coded user-visible JSX text: >Words< before a tag. Not "=>" arrows or ">=" comparisons, and not TypeScript generics.
const JSX_TEXT = /(?<![=\-])>\s*([A-Za-z][^<>{}()=;\n]*[A-Za-z.!?:])\s*<\/?[A-Za-z]/g;
// Hard-coded user-visible attributes: aria-label="Words", title="Words", placeholder="Words"
const LABEL_ATTR = /\b(?:aria-label|title|placeholder)="([A-Za-z][^"{}]*)"/g;

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;
const fileOf = (path: string) => path.replace(/^\.\.\//, "src/");

describe("translation keys", () => {
  it("every literal t() key exists in en.json", () => {
    const missing: string[] = [];
    for (const [path, text] of Object.entries(sources)) {
      for (const match of text.matchAll(TRANSLATE_CALL)) {
        const key = match[2]!;
        if (!englishKeys.has(key)) missing.push(`${fileOf(path)}:${lineOf(text, match.index)} "${key}"`);
      }
    }
    expect(missing, `keys missing from en.json: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("hard-coded UI text", () => {
  it("non-test .tsx files show user-visible text only through t()", () => {
    const found: string[] = [];
    for (const [path, text] of Object.entries(sources)) {
      if (!path.endsWith(".tsx")) continue;
      for (const match of text.matchAll(JSX_TEXT)) {
        const literal = match[1]!.trim();
        if (!ALLOWED_TEXT.has(literal)) found.push(`${fileOf(path)}:${lineOf(text, match.index)} "${literal}"`);
      }
      for (const match of text.matchAll(LABEL_ATTR)) {
        const literal = match[1]!.trim();
        if (!ALLOWED_TEXT.has(literal)) found.push(`${fileOf(path)}:${lineOf(text, match.index)} "${literal}"`);
      }
    }
    expect(found, `hard-coded UI text: ${found.join(", ")}`).toEqual([]);
  });
});
