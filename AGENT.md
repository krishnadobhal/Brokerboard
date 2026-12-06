# Brokerboard

Read-only desktop Kafka viewer (Windows). Tauri 2 shell, React 19 + Vite frontend, Rust backend (`rdkafka`). Personal-use app. It never writes to Kafka except an explicit user-initiated produce.

## Commands
- `pnpm tauri dev` run the app. `pnpm test` Vitest. `npx tsc --noEmit` typecheck. `pnpm build` then `pnpm check:dist`.
- Rust: `cargo test` in `src-tauri`. On Windows `cargo` may not be on PATH: add `%USERPROFILE%\.cargo\bin`. Redirect output to a file, linker warnings flood the console.
- Load test: `loadtest/` (Docker Kafka, see `loadtest/README.md`). Phases/notes: `docs/PHASES.md`.

## Docs
- `docs/BUILD.md` prerequisites, build and release steps, troubleshooting.
- `docs/FRONTEND.md` components, styling tokens, frontend tests.
- `docs/BACKEND.md` Rust and Tauri rules, `ClusterReader`, secrets, tests.
- `docs/PHASES.md` original phase plan and ground rules.
- `loadtest/README.md` load test and fps check.

## Layout
- `src/App.tsx` connect, then Flow (kept mounted, hidden) and Messages. `src/screens/`: Connect, Flow, Messages, Settings.
- `src/lib/api.ts` the only place that calls Tauri `invoke`. `src/lib/settings.ts` settings store (localStorage `kv.settings`, `useSettings`). `src/utils/themes.ts` palettes and `applyAppearance`. `src/utils/messages.ts`, `src/utils/flow.ts` pure logic.
- `src/components/` shared UI (Dropdown, Input, TitleBar, ClusterSwitch, LagPanel, ProduceDialog). `Dropdown` themed select, use it instead of native `<select>`.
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

## Test-driven development (required)
1. Write the failing test first: bug fix = a test that reproduces it, feature = a test for the new behaviour.
2. Run it and confirm it fails for the right reason. Show that output.
3. Write the smallest change that makes it pass.
4. Run the full suite (`pnpm test`, `npx tsc --noEmit`, `cargo test` if Rust changed). Everything must be green before you say done.
5. Refactor only with the tests green.
- Frontend tests sit next to the file (`X.test.tsx`), Rust tests in `src-tauri/tests`. Test behaviour through the UI or public function, not implementation details.
- UI-only styling changes with no logic need no new test, but the suite must still pass.
- Never delete or weaken a test to make it pass. If a test is wrong, say why and fix it.

## Rules
- Styling: Tailwind v4 utilities, **preflight is not imported**, so buttons and inputs keep browser borders: add `border-0` when you want none. `base.css` is unlayered and beats utilities.
- Colours and font sizes are tokens in `src/styles/base.css` (`--bg`, `--accent`, `--fs-*` ...). Colours are rewritten at runtime by `applyAppearance`. No hard-coded colours or `text-[Npx]`: use `text-base`, `text-xs` etc.
- Animations must respect the Animations setting (`html[data-anim="off"]` disables them in `base.css`).
- Do not add fields to `ConnConfig`: tests build it literally. Timeouts go through `RdkafkaReader::with_timeouts`.
- jsdom has no `matchMedia` or `showModal`: Settings is a `div role=dialog`, guard `matchMedia`. In tests choose Dropdown options with `pick()` from `src/utils/test-utils.ts`.
- Passwords live in the OS keychain only, never in settings or localStorage.
- Don't commit unless asked.
