import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";

it("describes its trigger with the tooltip text", () => {
  render(<Tooltip><TooltipTrigger><button>?</button></TooltipTrigger><TooltipContent>Help</TooltipContent></Tooltip>);
  const tip = screen.getByRole("tooltip");
  expect(tip).toHaveTextContent("Help");
  expect(screen.getByText("?").closest("[aria-describedby]")).toHaveAttribute("aria-describedby", tip.id);
});
