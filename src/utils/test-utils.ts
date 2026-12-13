import { fireEvent, screen, within } from "@testing-library/react";

/** Open the Dropdown labelled `label` and click the option whose text is `text`. */
export function pick(label: string, text: string, root: HTMLElement = document.body) {
  fireEvent.click(within(root).getByRole("combobox", { name: label }));
  const o = screen.getAllByRole("option").find((x) => x.textContent?.replace("✓", "").trim() === text);
  if (!o) throw new Error(`no option "${text}" in ${label}`);
  fireEvent.click(o);
}

/** The CascadeMenu trigger (the pill that opens the menu). */
export const menuTrigger = () => document.querySelector<HTMLElement>('button[aria-haspopup="menu"]')!;

/** Open the CascadeMenu, hover the row named `row`, and click the choice whose text is `text`. */
export function pickMenu(row: string, text: string) {
  fireEvent.click(menuTrigger());
  fireEvent.mouseEnter(screen.getByRole("menuitem", { name: new RegExp(`^${row}`) }));
  const o = screen.getAllByRole("menuitemradio").find((x) => x.textContent?.replace("✓", "").trim() === text);
  if (!o) throw new Error(`no choice "${text}" in ${row}`);
  fireEvent.click(o);
}
