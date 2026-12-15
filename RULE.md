# Rules

- Styling: Tailwind v4 utilities, **preflight is not imported**, so buttons and inputs keep browser borders: add `border-0` when you want none. `base.css` is unlayered and beats utilities.
- Colours and font sizes are tokens in `src/styles/base.css` (`--bg`, `--accent`, `--fs-*` ...). Colours are rewritten at runtime by `applyAppearance`. No hard-coded colours or `text-[Npx]`: use `text-base`, `text-xs` etc.
- Animations must respect the Animations setting (`html[data-anim="off"]` disables them in `base.css`).
- Do not add fields to `ConnConfig`: tests build it literally. Timeouts go through `RdkafkaReader::with_timeouts`.
- jsdom has no `matchMedia` or `showModal`: Settings is a `div role=dialog`, guard `matchMedia`. In tests choose Dropdown options with `pick()` from `src/utils/test-utils.ts`.
- Writes: Brokerboard keeps writes off by default. Every write to Kafka (produce, replay, delete group, reset offsets, any future one) must go through the `write()` helper in `src/lib/api.ts`, which refuses unless Allow writes is on (default OFF; stored in the backend store `app.json`, not localStorage, cached in `src/lib/writes.ts`), and its UI must be hidden when the switch is off. The Rust command for a new write must also call `require_writes` in `lib.rs`. Never add a write that bypasses either.
- Passwords live in the OS keychain only, never in settings or localStorage.
- Rust file layout: keep one file per job (`kafka.rs`, `reader.rs`, `store.rs`, `model.rs`, `lib.rs`). Shared helpers go in `src-tauri/src/util/`, one file per topic (e.g. `util/time.rs`, `util/id.rs`), declared in `util/mod.rs`. No dumping everything in one file. A helper used by only one file stays in that file. Split a big file only past ~800 lines or when it mixes two jobs, into a folder named for the feature (e.g. `commands/cluster.rs`).
- Don't commit unless asked.
- Ask before deciding. Before implementing anything, ask the user about every decision, one question each: design, architecture, naming, dependencies, data shape, UI behaviour, scope. Give 2-4 options, the pros and cons of each, and a recommendation, wait for the answer, then build. Never pick silently, even when one option looks obvious.
