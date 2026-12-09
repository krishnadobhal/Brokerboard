# Frontend guidelines

React 19 + Vite + Tailwind v4, tests in Vitest + Testing Library (jsdom).

## Reuse first
- Search before writing: `grep` for the component, hook, helper or CSS token. Reuse or extend it, never duplicate.
- Shared components: `Dropdown` (never a native `<select>`), `Seg`, `Switch`, `Row`, `Pick`, `Num` in `src/screens/Settings.tsx`, `SettingsButton`, `ClusterSwitch`, `Mark`, `ExpandableCard` (animated collapsible card). If a pattern appears twice, extract a component and use it in both places.
- Logic lives outside components: formatting, parsing and thresholds in `src/utils/messages.ts`, `src/utils/flow.ts`, `src/lib/settings.ts`, `src/utils/themes.ts`.
- Settings are read with `useSettings()` and written with `setSettings()`. Never touch `localStorage` for them directly.
- Allow writes is not a setting: it lives in the backend store. Read it with `useAllowWrites()` (`src/lib/writes.ts`), load it at startup with `api.loadAllowWrites()`, change it with `api.changeAllowWrites(v)`. `write()` in `api.ts` refuses when off, and so do the Rust commands.
- Tauri calls only through `src/lib/api.ts`: add a typed wrapper, don't call `invoke` in screens.
- No new dependency if the platform or an installed package does it.

## Structure
- `App.tsx`: Connect, then Flow (kept mounted, hidden) and Messages. Screens in `src/screens/`. Consumers is the single home for group details and delete; Flow lag cards open it.
- New file only when no existing module fits. Match the neighbouring naming and structure.

## Styling
- Tailwind utilities. Preflight is NOT imported, so buttons and inputs keep browser borders: add `border-0`. `base.css` is unlayered and beats utilities.
- Colours and font sizes are tokens in `src/styles/base.css` (`--bg`, `--accent`, `--fs-*`), bridged in `src/styles/tailwind.css`. Colours are rewritten at runtime by `applyAppearance`.
- No hard-coded colours or `text-[Npx]`. Use `text-base`, `text-xs` and so on. Add a new token to `base.css` and `tailwind.css` if none fits.
- Animations must respect the setting: `html[data-anim="off"]` disables them in `base.css`.
- Check light and dark: use `--on-accent` for text on accent, never plain white.

## Tests
- Write the test first, watch it fail, then implement.
- jsdom has no `matchMedia` or `showModal`: dialogs are `div role=dialog`, guard `matchMedia`.
- Choose Dropdown options with `pick()` from `src/utils/test-utils.ts`.
- Before finishing: `npx tsc --noEmit` and `pnpm test`.
