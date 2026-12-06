import { describe, expect, it } from "vitest";
import { en, localeChoices, localePacks, packLoaders } from "./index";

// Vite globs the folder at build/test time, so the test needs no node:fs types.
const files = import.meta.glob<Record<string, string>>(["./*.json", "!./en.json", "!./source-hashes.json"], {
  eager: true,
  import: "default",
});
const packFiles = Object.keys(files).map((path) => path.slice(2)).sort();
const english = en as Record<string, string>;
const englishKeys = Object.keys(english);
const packNames = Object.keys(packLoaders);
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();

describe.each(packFiles)("%s", (file) => {
  const pack = files[`./${file}`]!;
  const packKeys = Object.keys(pack);

  it("keeps its keys sorted", () => {
    expect(packKeys).toEqual([...packKeys].sort());
  });

  it("has every English key", () => {
    const missing = englishKeys.filter((key) => !Object.hasOwn(pack, key));
    expect(missing, `${file} missing: ${missing.join(", ")}`).toEqual([]);
  });

  it("has no key English lacks", () => {
    const extra = packKeys.filter((key) => !Object.hasOwn(english, key));
    expect(extra, `${file} has keys English lacks: ${extra.join(", ")}`).toEqual([]);
  });

  it("has no empty values", () => {
    const empty = packKeys.filter((key) => typeof pack[key] !== "string" || pack[key]!.trim() === "");
    expect(empty, `${file} empty values: ${empty.join(", ")}`).toEqual([]);
  });

  it("uses the same {placeholders} as English", () => {
    const mismatched = packKeys
      .filter((key) => Object.hasOwn(english, key) && typeof pack[key] === "string")
      .filter((key) => placeholders(pack[key]!).join(",") !== placeholders(english[key]!).join(","))
      .map((key) => `${key} (en {${placeholders(english[key]!)}}, pack {${placeholders(pack[key]!)}})`);
    expect(mismatched, `${file} placeholder mismatch: ${mismatched.join("; ")}`).toEqual([]);
  });
});

it("en.json keeps its keys sorted", () => {
  expect(englishKeys).toEqual([...englishKeys].sort());
});

describe("pack registration", () => {
  it("every pack file is in packLoaders", () => {
    const unregistered = packFiles.map((file) => file.replace(/\.json$/, "")).filter((name) => !packNames.includes(name));
    expect(unregistered, `not in packLoaders: ${unregistered.join(", ")}`).toEqual([]);
  });

  it("every packLoaders entry has a file", () => {
    const missing = packNames.filter((name) => !packFiles.includes(`${name}.json`));
    expect(missing, `packLoaders without a file: ${missing.join(", ")}`).toEqual([]);
  });

  it("every pack is reached by a localePacks tag", () => {
    const shown = new Set<string>(Object.values(localePacks));
    const unreached = packNames.filter((name) => !shown.has(name));
    expect(unreached, `no localePacks tag for: ${unreached.join(", ")}`).toEqual([]);
  });

  it("every pack has a localeChoices entry", () => {
    const codes = new Set(localeChoices.map((choice) => choice.code));
    const unlisted = packNames.filter((name) => !codes.has(name));
    expect(unlisted, `no localeChoices entry for: ${unlisted.join(", ")}`).toEqual([]);
  });

  it("every localeChoices code is English or a pack", () => {
    const codes = localeChoices.map((choice) => choice.code).filter((code) => code !== "en" && !packNames.includes(code));
    expect(codes, `localeChoices codes without a pack: ${codes.join(", ")}`).toEqual([]);
  });
});
