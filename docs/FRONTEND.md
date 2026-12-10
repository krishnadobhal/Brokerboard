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
- `App.tsx`: Connect, then Flow (kept mounted, hidden) and Messages. Screens in `src/screens/`. Consumers is the single home for group details and delete;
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

## Calendar and seek/search (read-only)
- `src/components/Calendar.tsx`: `Calendar({ at: {left, top}; value?: number; onApply(ms); onClose() })`. A fixed `role="dialog"` panel at page coords `at`, local time, date grid plus hour and minute fields. `value` is the initial epoch ms (default now); `onApply` gets local epoch ms. It closes on Escape only (`onClose`): the parent closes it on Apply and on outside click. Strings are `cal.*`.
- Messages seek button (`msg.seek*`) opens the Calendar under it and jumps the selected partition to the first offset at or after that time (`msg.seekNone` when there is none).
- Messages search mode (`msg.search*`): the Search partition button scans the selected partition for the filter text via `api.searchStart` and the `search-event` stream (`onSearchEvent`). A banner shows progress with Stop, Continue (resumes below the last scanned offset) and Clear (back to the latest page). Live tail is off while searching; the list is the matches only.

## Chat drawer
- `src/components/ChatDrawer.tsx`: right-hand assistant, mounted in `App.tsx` while `assistantEnabled` and a cluster is connected (`key` = cluster, so a switch ends the chat). `hidden` keeps the chat alive while closed; unmounting calls `chatEnd`. Toggled by the TitleBar button (`onAssistant`).
- Transcript logic is the pure reducer `src/utils/chat.ts`. Only `src/lib/api.ts` talks to Tauri (`chatStart/Send/Cancel/Payloads/End`, `onChatEvent`).
- Answers render with `react-markdown` + `remark-gfm`, no raw HTML. `brokerboard://topic|group/...` links (`src/utils/chatLinks.ts`) become buttons calling `onLink`; any other link renders as plain text.
- Payload toggle is per chat, resets to `assistantPayloadsDefault` on New chat. Width: `useResizableWidth(label, -1)` (-1 = right-hand panel).
