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
