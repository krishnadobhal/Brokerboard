import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500.css";
import "@fontsource/geist/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-500.css";
import "./styles/tailwind.css";
import "./styles/base.css";
import "sileo/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastHost } from "./lib/toast";
import App from "./App";
import { installFpsToggle, showFps } from "./utils/fps";
import { loadLocale } from "./lib/i18n";
import { getSettings, languageTag, setSettings, subscribe } from "./lib/settings";
import { applyAppearance } from "./utils/themes";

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

const language = () => loadLocale(languageTag(getSettings().language, navigator.language));
subscribe(() => void language());

async function start() {
  await language();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
      <ToastHost />
    </StrictMode>,
  );
}
void start();
