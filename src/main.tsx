import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500.css";
import "@fontsource/geist/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-500.css";
import "./styles/tailwind.css";
import "./styles/base.css";
import "./styles/settings.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { installFpsToggle, showFps } from "./fps";
import { getSettings, setSettings, subscribe } from "./settings";
import { applyAppearance } from "./themes";

const dark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
const apply = () => {
  const s = getSettings();
  applyAppearance(s, !!dark?.matches);
  showFps(s.fpsOverlay);
};
apply();
subscribe(apply);
dark?.addEventListener("change", apply);
installFpsToggle(() => setSettings({ fpsOverlay: !getSettings().fpsOverlay }));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
