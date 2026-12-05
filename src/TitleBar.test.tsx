import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import TitleBar from "./TitleBar";

const win = { minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn() };
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));

it("shows the app name on a drag region", () => {
  render(<TitleBar />);
  expect(screen.getByText("Kafka Visualizer").closest("[data-tauri-drag-region]")).not.toBeNull();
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
