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
  it("puts slot content in the bar only while the screen is active", () => {
    const { rerender } = render(<TopBar info={info}><TopBarSlot at="end" active>extra</TopBarSlot></TopBar>);
    expect(screen.getByRole("banner")).toHaveTextContent("extra");
    rerender(<TopBar info={info}><TopBarSlot at="end" active={false}>extra</TopBarSlot></TopBar>);
    expect(screen.queryByText("extra")).toBeNull();
  });
});
