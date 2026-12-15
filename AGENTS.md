# Brokerboard

Desktop Kafka viewer (Windows and macOS), writes off by default. Tauri 2 shell, React 19 + Vite frontend, Rust backend (`rdkafka`). Personal-use app. It only writes to Kafka when the user turns on Settings > Allow writes (`allowWrites`, default OFF, stored in the backend store `app.json`) and then starts the action themselves: produce (also replay), delete a consumer group, or reset its offsets.

## Writes (required)
Every write feature goes behind the `allowWrites` switch, default OFF: enforced in the `write()` helper in `src/lib/api.ts` and again in the Rust `produce`, `delete_group` and `reset_offsets` commands, and hidden in the UI. A new write must use `write()` and be hidden when the switch is off. Never add a hidden or automatic write.

## Ask before deciding (required)
Before implementing anything, ask the user about every decision (design, architecture, naming, dependencies, data shape, UI behaviour, scope), one question each, with 2-4 options, the pros and cons of each, and a recommendation. Wait for the answers, then build. Never decide silently. Also in `RULE.md`.

## Commands
- `pnpm tauri dev` run the app. `pnpm test` Vitest. `npx tsc --noEmit` typecheck. `pnpm build` then `pnpm check:dist`.
- Rust: `cargo test` in `src-tauri`. On Windows `cargo` may not be on PATH: add `%USERPROFILE%\.cargo\bin`. Redirect output to a file, linker warnings flood the console.
- Load test: `loadtest/` (Docker Kafka, see `loadtest/README.md`). Phases/notes: `docs/PHASES.md`.

## Docs
- `docs/BUILD.md` prerequisites, build and release steps, troubleshooting.
- `docs/FRONTEND.md` components, styling tokens, frontend tests.
- `docs/BACKEND.md` Rust and Tauri rules, `ClusterReader`, secrets, tests.
- `docs/PHASES.md` original phase plan and ground rules.
- `docs/chat/` chat assistant: `contract.md` (interface), `agents.md` (agent spike notes).
- `loadtest/README.md` load test and fps check.

## Layout
- `src/App.tsx` connect, then Flow (kept mounted, hidden) and Messages. `src/screens/`: Connect, Flow, Consumers, Messages, Settings. Consumers is the single home for group details and delete; open it from the sidebar.
- `src/lib/api.ts` the only place that calls Tauri `invoke`. `src/lib/settings.ts` settings store (localStorage `kv.settings`, `useSettings`). `src/utils/themes.ts` palettes and `applyAppearance`. `src/utils/messages.ts`, `src/utils/flow.ts` pure logic.
- `src/components/` shared UI (Dropdown, Input, TitleBar, ClusterSwitch, ProduceDialog). `Dropdown` themed select, use it instead of native `<select>`.
- `src-tauri/src`: `lib.rs` commands, `kafka.rs` real reader, `reader.rs` `ClusterReader` trait + demo cluster, `store.rs` saved clusters + keychain secrets, `model.rs` types.

## i18n
- `src/locales/en.json` is the source of truth. Every user-visible string goes through `t("area.key")` (`src/lib/i18n.ts`); never hard-code UI text. Call `useLocale()` in components that render `t()`.
- Keep every locale file sorted by key (a test enforces it).
- Adding a string: add the key to `en.json`, then `pnpm i18n:gen <code> "<Language>"` for every pack. The parity test fails until all packs have it. `pnpm i18n:check` reports stale or missing keys.
- Adding a language: create `src/locales/<code>.json`, register it in `packLoaders`, `localePacks` and `localeChoices` (`src/locales/index.ts`), then generate it.
- Do not translate: Kafka terms (topic, partition, offset, consumer group, broker), payloads, JSON/hex/CSV, cluster names. Backend (Rust) errors stay English; map them to keys on the frontend.
- Where: `src/locales/`, `src/lib/i18n.ts`, the `language` setting in `src/lib/settings.ts`, `scripts/generate-locale.mjs`.

## Reuse first
Always search for an existing function, component, type or token before writing a new one, and reuse it. Details: `docs/FRONTEND.md` and `docs/BACKEND.md`. Read the one for the side you are changing.

## Tests (bugs only)
1. Bug fix: write the failing test first, a test that reproduces it. Run it and confirm it fails for the right reason. Show that output.
2. Write the smallest change that makes it pass.
3. Features, refactors, UI and styling changes do not need new tests. Add one only when the logic is risky.
4. Run the full suite (`pnpm test`, `npx tsc --noEmit`, `cargo test` if Rust changed). Everything must be green before you say done.
- Frontend tests sit next to the file (`X.test.tsx`), Rust tests in `src-tauri/tests`. Test behaviour through the UI or public function, not implementation details.
- Never delete or weaken a test to make it pass. If a test is wrong, say why and fix it.

## Rules
Read `RULE.md` before changing code. It covers styling, tokens, animations, `ConnConfig`, test quirks, secrets, Rust file layout and commits.
