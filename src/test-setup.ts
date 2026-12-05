import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { setLocale } from "./i18n";
import { resetSettings } from "./settings";

afterEach(() => {
  cleanup();
  resetSettings();
  setLocale("en");
});
