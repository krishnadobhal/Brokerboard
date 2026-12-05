import { describe, expect, it } from "vitest";
// The generator is a plain Node script with no declaration file.
// @ts-expect-error -- untyped .mjs helper
import * as generator from "../../scripts/generate-locale.mjs";

const { placeholders, validateTranslationCatalog, staleTranslationKeys, validateTranslationHashes, sourceHash } =
  generator as {
    placeholders: (value: string) => string[];
    validateTranslationCatalog: (source: Record<string, string>, translation: unknown, options?: { requireComplete?: boolean }) => string[];
    staleTranslationKeys: (source: Record<string, string>, translation: Record<string, string>, hashes: Record<string, string>, options?: { force?: boolean }) => string[];
    validateTranslationHashes: (source: Record<string, string>, translation: Record<string, string>, hashes: Record<string, string>) => string[];
    sourceHash: (value: string) => string;
  };

describe("placeholder rule", () => {
  it("collects {name} placeholders sorted, duplicates kept", () => {
    expect(placeholders("Hi {name}, {count} of {name}")).toEqual(["count", "name", "name"]);
  });

  it("rejects a translation that drops or renames a placeholder", () => {
    const source = { greet: "Hello {name}" };
    expect(validateTranslationCatalog(source, { greet: "Hola {name}" })).toEqual([]);
    expect(validateTranslationCatalog(source, { greet: "Hola" })[0]).toContain("placeholders must stay");
    expect(validateTranslationCatalog(source, { greet: "Hola {nombre}" })[0]).toContain("placeholders must stay");
  });

  it("accepts a translation that reorders placeholders", () => {
    const source = { pair: "{a} and {b}" };
    expect(validateTranslationCatalog(source, { pair: "{b} y {a}" })).toEqual([]);
  });

  it("reports keys the English source does not have", () => {
    expect(validateTranslationCatalog({ a: "x" }, { b: "y" })).toEqual(["b: key does not exist in English"]);
  });

  it("requires every key when requireComplete is set", () => {
    expect(validateTranslationCatalog({ a: "x", b: "y" }, { a: "x" }, { requireComplete: true })).toEqual([
      "b: translation is missing",
    ]);
  });
});

describe("hash staleness", () => {
  const source = { a: "Close", b: "Save {name}" };

  it("treats a key without a recorded hash as current", () => {
    expect(staleTranslationKeys(source, { a: "Fermer" }, {})).toEqual(["b"]);
  });

  it("flags a key whose recorded hash no longer matches English", () => {
    const hashes = { a: sourceHash("Old close"), b: sourceHash("Save {name}") };
    expect(staleTranslationKeys(source, { a: "Fermer", b: "Enregistrer {name}" }, hashes)).toEqual(["a"]);
    expect(validateTranslationHashes(source, { a: "Fermer", b: "Enregistrer {name}" }, hashes)).toEqual([
      "a: English source changed; refresh the translation or remove it for English fallback",
    ]);
  });

  it("re-drafts every key with force", () => {
    const hashes = { a: sourceHash("Close"), b: sourceHash("Save {name}") };
    expect(staleTranslationKeys(source, { a: "Fermer", b: "Enregistrer {name}" }, hashes, { force: true })).toEqual(["a", "b"]);
  });
});
