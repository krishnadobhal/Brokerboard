import { useState } from "react";
import { expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dropdown } from "./Dropdown";

const OPTS = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
  { value: "c", label: "Gamma" },
];
function Host({ onChange = () => {} }: { onChange?: (v: string) => void }) {
  const [v, setV] = useState("a");
  return <Dropdown label="Letter" value={v} options={OPTS} onChange={(x) => (setV(x), onChange(x))} />;
}

it("closes after picking when wrapped in a <label> (label must not re-click the trigger)", async () => {
  render(<label>Pick<Host /></label>);
  await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(screen.getByRole("option", { name: "Beta" }));
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("stays open when the list itself scrolls, closes when the page scrolls", async () => {
  render(<Host />);
  await userEvent.click(screen.getByRole("combobox"));
  fireEvent.scroll(screen.getByRole("listbox"));
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  fireEvent.scroll(document);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("shows the selected label and opens a listbox on click", async () => {
  render(<Host />);
  const t = screen.getByRole("combobox", { name: "Letter" });
  expect(t).toHaveTextContent("Alpha");
  expect(screen.queryByRole("listbox")).toBeNull();
  await userEvent.click(t);
  expect(screen.getAllByRole("option").map((o) => o.textContent?.replace("✓", ""))).toEqual(["Alpha", "Beta", "Gamma"]);
  expect(screen.getByRole("option", { name: /Alpha/ })).toHaveAttribute("aria-selected", "true");
});

it("picking an option calls onChange, updates the label and closes", async () => {
  const fn = vi.fn();
  render(<Host onChange={fn} />);
  await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(screen.getByRole("option", { name: "Gamma" }));
  expect(fn).toHaveBeenCalledWith("c");
  expect(screen.getByRole("combobox")).toHaveTextContent("Gamma");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("keyboard: arrows move, Enter picks, Escape closes without picking", async () => {
  const fn = vi.fn();
  render(<Host onChange={fn} />);
  screen.getByRole("combobox").focus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(fn).toHaveBeenCalledWith("b");
  await userEvent.keyboard("{ArrowDown}{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(fn).toHaveBeenCalledTimes(1);
});

it("closes when clicking outside", async () => {
  render(<Host />);
  await userEvent.click(screen.getByRole("combobox"));
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("disabled does not open", async () => {
  render(<Dropdown label="X" value="a" options={OPTS} onChange={() => {}} disabled />);
  await userEvent.click(screen.getByRole("combobox"));
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("stays inside the window: opens upward with a capped height when there is no room below", async () => {
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  render(<Host />);
  const t = screen.getByRole("combobox", { name: "Letter" });
  t.getBoundingClientRect = () => ({ left: 20, right: 120, top: 540, bottom: 570, width: 100, height: 30, x: 20, y: 540, toJSON() {} });
  await userEvent.click(t);
  const pop = screen.getByRole("listbox");
  expect(pop.style.top).toBe("");
  expect(pop.style.bottom).toBe("64px"); // 600 - 540 + 4
  expect(parseInt(pop.style.maxHeight)).toBeLessThanOrEqual(532);
});

it("keeps the normal downward placement when it fits", async () => {
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  render(<Host />);
  const t = screen.getByRole("combobox", { name: "Letter" });
  t.getBoundingClientRect = () => ({ left: 20, right: 120, top: 50, bottom: 80, width: 100, height: 30, x: 20, y: 50, toJSON() {} });
  await userEvent.click(t);
  const pop = screen.getByRole("listbox");
  expect(pop.style.top).toBe("84px");
  expect(pop.style.bottom).toBe("");
});

it("divides window coordinates by the page zoom so the popup lands under its button", async () => {
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  document.documentElement.style.zoom = "2";
  try {
    render(<Host />);
    const t = screen.getByRole("combobox", { name: "Letter" });
    t.getBoundingClientRect = () => ({ left: 40, right: 240, top: 100, bottom: 160, width: 200, height: 60, x: 40, y: 100, toJSON() {} });
    await userEvent.click(t);
    const pop = screen.getByRole("listbox");
    expect(pop.style.left).toBe("20px");
    expect(pop.style.top).toBe("82px"); // (160 + 4) / 2
  } finally {
    document.documentElement.style.zoom = "";
  }
});
