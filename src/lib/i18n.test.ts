import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { loadLocale, resolveLocale, setLocale, t, useLocale } from "./i18n";
import { localePacks, locales, type LocaleKey } from "../locales/index";

afterEach(() => {
  setLocale("en");
  for (const tag of Object.keys(locales)) if (tag !== "en") delete locales[tag];
});

describe("resolveLocale", () => {
  it("falls back from a regional tag to its language", () => {
    expect(resolveLocale("pt-BR", new Set(["pt", "en"]))).toBe("pt");
  });

  it("matches a script tag such as zh-Hant to its own tag", () => {
    expect(resolveLocale("zh-Hant", new Set(Object.keys(localePacks)))).toBe("zh-hant");
    expect(resolveLocale("zh-Hant-TW", new Set(Object.keys(localePacks)))).toBe("zh-hant");
  });

  it("answers English for unknown or missing tags", () => {
    expect(resolveLocale("xx-YY", new Set(["de"]))).toBe("en");
    expect(resolveLocale(undefined, new Set(["de"]))).toBe("en");
  });
});

describe("t", () => {
  it("shows English before any pack is loaded", () => {
    expect(t("common.close")).toBe("Close");
  });

  it("interpolates {name} and leaves an unknown placeholder as-is", () => {
    expect(t("common.greeting", { name: "Ada" })).toBe("Hello Ada");
    expect(t("common.greeting")).toBe("Hello {name}");
  });

  it("falls back to the key when no pack has it", () => {
    expect(t("nope.missing" as LocaleKey)).toBe("nope.missing");
  });
});

describe("loadLocale", () => {
  it("shows the loaded pack and falls back to English for keys it lacks", async () => {
    locales.de = { "common.close": "Schließen" };
    expect(await loadLocale("de")).toBe("de");
    expect(t("common.close")).toBe("Schließen");
    expect(t("common.greeting", { name: "Ada" })).toBe("Hello Ada");
  });

  it("a superseded load does not show its language", async () => {
    locales.de = { "common.close": "Schließen" };
    locales.fr = { "common.close": "Fermer" };
    const first = loadLocale("de");
    const second = loadLocale("fr");
    expect(await first).toBe("en");
    expect(await second).toBe("fr");
    expect(t("common.close")).toBe("Fermer");
  });

  it("a zh-Hant tag loads the zh-tw pack", async () => {
    expect(await loadLocale("zh-Hant")).toBe("zh-hant");
    expect(locales["zh-tw"]).toBeDefined();
    expect(locales["zh-hant"]).toBe(locales["zh-tw"]);
  });
});

describe("document language", () => {
  it("sets lang and dir on each switch", () => {
    locales.de = { "common.close": "Schließen" };
    setLocale("de");
    expect(document.documentElement.lang).toBe("de");
    expect(document.documentElement.dir).toBe("ltr");
    locales.ar = { "common.close": "إغلاق" };
    setLocale("ar");
    expect(document.documentElement.dir).toBe("rtl");
    setLocale("en");
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
  });
});

describe("useLocale", () => {
  it("re-renders a component when the language changes", async () => {
    locales.de = { "common.close": "Schließen" };
    function Close() {
      useLocale();
      return createElement("button", null, t("common.close"));
    }
    render(createElement(Close));
    expect(screen.getByRole("button")).toHaveTextContent("Close");
    await act(async () => {
      await loadLocale("de");
    });
    expect(screen.getByRole("button")).toHaveTextContent("Schließen");
  });
});
