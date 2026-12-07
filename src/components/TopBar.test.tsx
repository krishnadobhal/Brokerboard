import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { setSettings } from "../lib/settings";
import { TopBar, TopBarSlot } from "./TopBar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const info = { cluster: "demo", brokers: 3 };

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue([]);
  setSettings({ pollSec: 2 });
});

describe("TopBar", () => {
  it("shows the cluster switch, the live pill and Settings, with the page under it", () => {
    render(<TopBar info={info}><p>page</p></TopBar>);
    const bar = screen.getByRole("banner");
    expect(bar).toHaveTextContent("Live · every 2s");
    expect(bar).toContainElement(screen.getByRole("button", { name: "Settings" }));
    expect(bar).not.toContainElement(screen.getByText("page"));
  });

  it("puts slot content in the bar only while the screen is active", () => {
    const { rerender } = render(<TopBar info={info}><TopBarSlot at="end" active>extra</TopBarSlot></TopBar>);
    expect(screen.getByRole("banner")).toHaveTextContent("extra");
    rerender(<TopBar info={info}><TopBarSlot at="end" active={false}>extra</TopBarSlot></TopBar>);
    expect(screen.queryByText("extra")).toBeNull();
  });
});
