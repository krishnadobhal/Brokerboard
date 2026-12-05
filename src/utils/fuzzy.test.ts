import { describe, expect, it } from "vitest";
import { fuzzyMatch } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("matches substrings, word prefixes and subsequences", () => {
    expect(fuzzyMatch("font", "Font size")).toBe(true);
    expect(fuzzyMatch("size", "Font size")).toBe(true);
    expect(fuzzyMatch("fsz", "Font size")).toBe(true);
    expect(fuzzyMatch("dark mode", "Mode: dark")).toBe(true);
  });
  it("rejects non-matches and is case-insensitive", () => {
    expect(fuzzyMatch("xyz", "Font size")).toBe(false);
    expect(fuzzyMatch("FONT", "font size")).toBe(true);
  });
  it("matches everything on empty query", () => {
    expect(fuzzyMatch("", "anything")).toBe(true);
  });
});
