# Contributing to Brokerboard

Thanks for helping. Brokerboard is a desktop Kafka viewer (Tauri 2, React 19 + Vite, Rust with `rdkafka`). It is read-only by default.

## Setup
Prerequisites, build and release steps are in [docs/BUILD.md](docs/BUILD.md). Then:

```bash
pnpm install
pnpm tauri dev      # run the app
```

On Windows `cargo` may not be on PATH: add `%USERPROFILE%\.cargo\bin`.

## Before you open a PR
All of these must pass:

```bash
pnpm test           # Vitest
npx tsc --noEmit    # typecheck
cargo test          # in src-tauri, only if Rust changed
pnpm build && pnpm check:dist
```

## Rules
Read [RULE.md](RULE.md) first (styling tokens, animations, test quirks, Rust layout). Short version:

- **Writes are off by default.** Any feature that writes to Kafka must go through `write()` in `src/lib/api.ts`, call `require_writes` in the Rust command, and be hidden in the UI when Allow writes is off. No hidden or automatic writes.
- **Reuse first.** Search for an existing function, component, type or token before adding one. See [docs/FRONTEND.md](docs/FRONTEND.md) and [docs/BACKEND.md](docs/BACKEND.md).
- **No hard-coded UI text.** Add the key to `src/locales/en.json`, use `t("area.key")`, then run `pnpm i18n:gen <code> "<Language>"` for every pack. Keep locale files sorted.
- **Passwords** live in the OS keychain only.
- **Tests:** a bug fix starts with a failing test that reproduces it. Features, refactors and styling need no new tests unless the logic is risky. Never weaken a test to make it pass.

## Pull requests
- Branch from `master`, keep the PR focused, and fill in the PR template.
- Changes to `master` need an approving review (see `.github/CODEOWNERS`) and the CodeRabbit check.

## Adding a language
Create `src/locales/<code>.json`, register it in `src/locales/index.ts` (`packLoaders`, `localePacks`, `localeChoices`), then run `pnpm i18n:gen <code> "<Language>"`.
