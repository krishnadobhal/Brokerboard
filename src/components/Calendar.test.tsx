import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Calendar } from "./Calendar";

const at = { left: 0, top: 0 };
const START = new Date(2026, 11, 10, 9, 30).getTime(); // local Dec 10 2026 09:30
const day = (d: number) => screen.getByRole("button", { name: new RegExp(`December ${d}, 2026`) });
const setup = (value = START) => {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(<Calendar at={at} value={value} onApply={onApply} onClose={onClose} />);
  return { onApply, onClose };
};
const field = (name: string, v: string) => fireEvent.change(screen.getByRole("spinbutton", { name }), { target: { value: v } });

afterEach(() => vi.useRealTimers());

describe("Calendar", () => {
  it("moves focus to the selected day on open so Escape reaches the dialog", () => {
    setup();
    expect(day(10)).toHaveFocus();
  });

  it("is a dialog and Apply returns the picked local epoch ms", () => {
    const { onApply } = setup();
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(day(15));
    field("Hour", "14");
    field("Minute", "5");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith(new Date(2026, 11, 15, 14, 5).getTime());
  });

  it("previous and next month change the grid", () => {
    setup();
    expect(screen.getByText(/December/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText(/January/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /January 10, 2027/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText(/November/)).toBeTruthy();
  });

  it("Now sets the current time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 2, 4, 7, 45, 30));
    const { onApply } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Now" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith(new Date(2027, 2, 4, 7, 45).getTime());
  });

  it("arrow keys move focus across days, including into the next month", () => {
    setup();
    day(10).focus();
    fireEvent.keyDown(day(10), { key: "ArrowRight" });
    expect(document.activeElement).toBe(day(11));
    fireEvent.keyDown(day(11), { key: "ArrowDown" });
    expect(document.activeElement).toBe(day(18));
    fireEvent.keyDown(day(18), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(day(17));
    fireEvent.keyDown(day(17), { key: "ArrowUp" });
    expect(document.activeElement).toBe(day(10));
    for (let i = 0; i < 4; i++) fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByText(/January/)).toBeTruthy();
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/January 7, 2027/);
  });

  it("Escape closes", () => {
    const { onClose } = setup();
    fireEvent.keyDown(day(10), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
