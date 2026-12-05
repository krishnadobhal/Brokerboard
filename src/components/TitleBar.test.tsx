import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TitleBar from "./TitleBar";
import { loadLocale, setLocale } from"../lib/i18n";
import { locales } from"../locales";

const win = { minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn() };
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));

afterEach(() => {
  setLocale("en");
  delete locales.de;
});

it("labels the window buttons in the loaded pack", async () => {
  locales.de = { "titlebar.minimize": "Minimieren" };
  await loadLocale("de");
  render(<TitleBar />);
  expect(screen.getByRole("button", { name: "Minimieren" })).toBeInTheDocument();
});

it("shows the app name on a drag region", () => {
  render(<TitleBar />);
  expect(screen.getByText("Brokerboard").closest("[data-tauri-drag-region]")).not.toBeNull();
});

it("window buttons control the native window", () => {
  render(<TitleBar />);
  fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
  fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(win.minimize).toHaveBeenCalled();
  expect(win.toggleMaximize).toHaveBeenCalled();
  expect(win.close).toHaveBeenCalled();
});
