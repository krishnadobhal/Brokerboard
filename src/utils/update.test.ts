import { describe, expect, it, vi } from "vitest";
import { checkForUpdate, isNewer } from "./update";

describe("isNewer", () => {
  it("compares numerically, ignoring a leading v", () => {
    expect(isNewer("v0.10.0", "0.9.0")).toBe(true);
    expect(isNewer("0.2.1", "0.2.0")).toBe(true);
    expect(isNewer("0.2.0", "0.2.0")).toBe(false);
    expect(isNewer("0.1.9", "0.2.0")).toBe(false);
  });
  it("is false for anything unparseable", () => {
    expect(isNewer("nightly", "0.2.0")).toBe(false);
  });
});

describe("checkForUpdate", () => {
  const reply = (body: unknown, ok = true) => vi.fn().mockResolvedValue({ ok, json: () => Promise.resolve(body) });
  it("reports a newer release with its page", async () => {
    const f = reply({ tag_name: "v0.3.0", html_url: "https://example.test/r" });
    expect(await checkForUpdate("0.2.0", f)).toEqual({ version: "0.3.0", url: "https://example.test/r" });
  });
  it("returns null when up to date", async () => {
    expect(await checkForUpdate("0.2.0", reply({ tag_name: "v0.2.0", html_url: "u" }))).toBeNull();
  });
  it("throws on a failed request", async () => {
    await expect(checkForUpdate("0.2.0", reply({}, false))).rejects.toThrow();
  });
});
