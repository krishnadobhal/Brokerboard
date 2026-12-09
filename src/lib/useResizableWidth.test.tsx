import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { useResizableWidth } from "./useResizableWidth";

function Probe() {
  const { width, separator } = useResizableWidth("resize");
  return <div data-testid="w" data-w={width}><div {...separator} /></div>;
}
const sep = () => {
  const el = screen.getByRole("separator");
  el.setPointerCapture = () => {}; // jsdom has no pointer capture
  return el;
};
const width = () => Number(screen.getByTestId("w").dataset.w);

beforeEach(() => localStorage.clear());

it("starts at 240, or at the stored width clamped to 160-480", () => {
  render(<Probe />);
  expect(width()).toBe(240);
  localStorage.setItem("kv.topicsW", "9999");
  render(<Probe />);
  expect(screen.getAllByTestId("w").map((e) => Number((e as HTMLElement).dataset.w))).toEqual([240, 480]);
});

it("arrow keys move by 16 within the bounds and the width is stored", () => {
  render(<Probe />);
  fireEvent.keyDown(sep(), { key: "ArrowRight" });
  expect(width()).toBe(256);
  expect(localStorage.getItem("kv.topicsW")).toBe("256");
  for (let i = 0; i < 40; i++) fireEvent.keyDown(sep(), { key: "ArrowLeft" });
  expect(width()).toBe(160);
  expect(sep().getAttribute("aria-valuenow")).toBe("160");
  expect(sep().getAttribute("aria-label")).toBe("resize");
});

it("dragging resizes by the pointer distance and stops on release", () => {
  render(<Probe />);
  fireEvent.pointerDown(sep(), { clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(sep(), { clientX: 140 });
  expect(width()).toBe(280);
  fireEvent.pointerUp(sep());
  fireEvent.pointerMove(sep(), { clientX: 0 });
  expect(width()).toBe(280);
});
