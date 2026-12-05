import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { setLocale } from "./lib/i18n";
import { resetSaved } from "./utils/saved";
import { resetSettings } from "./lib/settings";

afterEach(() => {
  cleanup();
  resetSettings();
  resetSaved();
  setLocale("en");
});
