import { fireEvent, screen, within } from "@testing-library/react";

/** Open the Dropdown labelled `label` and click the option whose text is `text`. */
export function pick(label: string, text: string, root: HTMLElement = document.body) {
  fireEvent.click(within(root).getByRole("combobox", { name: label }));
  const o = screen.getAllByRole("option").find((x) => x.textContent?.replace("✓", "").trim() === text);
  if (!o) throw new Error(`no option "${text}" in ${label}`);
  fireEvent.click(o);
}
