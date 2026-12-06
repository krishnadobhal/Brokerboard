import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";

const SIDES = ["top", "right", "bottom", "left"] as const;
const ALIGNS = ["start", "center", "end"] as const;

it("describes its trigger with the tooltip text", () => {
  render(<Tooltip><TooltipTrigger><button>?</button></TooltipTrigger><TooltipContent>Help</TooltipContent></Tooltip>);
  const tip = screen.getByRole("tooltip");
  expect(tip).toHaveTextContent("Help");
  expect(screen.getByText("?").closest("[aria-describedby]")).toHaveAttribute("aria-describedby", tip.id);
});

it("defaults to side top, align center, sideOffset 4", () => {
  render(<Tooltip><TooltipTrigger>t</TooltipTrigger><TooltipContent>x</TooltipContent></Tooltip>);
  const tip = screen.getByRole("tooltip");
  expect(tip).toHaveAttribute("data-side", "top");
  expect(tip).toHaveAttribute("data-align", "center");
  expect(tip.style.bottom).toBe("calc(100% + 4px)");
});

it("positions every side x align combination differently", () => {
  const seen = new Set<string>();
  for (const side of SIDES) for (const align of ALIGNS) {
    const { unmount } = render(<Tooltip><TooltipTrigger>t</TooltipTrigger><TooltipContent side={side} align={align} alignOffset={2}>x</TooltipContent></Tooltip>);
    const tip = screen.getByRole("tooltip");
    seen.add(`${tip.getAttribute("style")}|${tip.className}`);
    unmount();
  }
  expect(seen.size).toBe(12);
});
