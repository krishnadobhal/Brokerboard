import { forwardRef, type ButtonHTMLAttributes } from "react";

const BASE = "btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2";
const VARIANT = {
  default: `${BASE} [border:var(--pill-border)] bg-panel text-text`,
  primary: `${BASE} [border:1px_solid_var(--text)] bg-text text-bg`,
  danger: `${BASE} [border:1px_solid_var(--bad)] bg-panel text-bad`,
  small: "px-[8px] py-[2px] rounded-pill text-muted text-xs cursor-pointer hover:text-text [border:var(--pill-border)] bg-panel",
};

export type ButtonVariant = keyof typeof VARIANT;

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }>(({ variant = "default", type = "button", className = "", ...p }, ref) => (
  <button ref={ref} type={type} {...p} className={`${VARIANT[variant]} ${className}`.trim()} />
));
