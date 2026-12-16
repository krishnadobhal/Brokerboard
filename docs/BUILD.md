# Build guide

Windows 11. Output is an NSIS installer (`currentUser`, no admin needed). macOS gets a universal DMG built in CI.

## Prerequisites
- Node 24, pnpm 11, git
- Rust stable, MSVC toolchain (`winget install Rustlang.Rustup`). Ensure `%USERPROFILE%\.cargo\bin` is on PATH.
- CMake 4.x and Visual Studio 2022 Build Tools with the C++ workload (needed to compile `rdkafka`).
- Docker only for the load test.

## Steps
1. `pnpm install`
2. Verify before building:
   - `npx tsc --noEmit`
   - `pnpm test`
   - `cd src-tauri && cargo test > ..\cargo.log 2>&1` (redirect: linker warnings flood the console)
3. Run in dev: `pnpm tauri dev`. Use the Demo button on the connect screen if you have no broker.
4. Release build: `pnpm tauri build`.
   - `prebuild` regenerates `src/licenses.json` (`scripts/gen-licenses.mjs`).
   - `tsc -b && vite build` bundles the frontend into `dist/`.
   - Cargo builds the app, then the installer lands in `src-tauri/target/release/bundle/nsis/`.
5. `pnpm check:dist` must pass: fonts are bundled, no Google Fonts URLs, at least one `.woff2` in `dist/`.
6. Optional: load test, see `loadtest/README.md` (`cargo test --release --test all load -- --ignored --nocapture`, then the manual fps check).

## Release
1. Bump the version in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and `src-tauri/tauri.conf.json`. Merge to `master`.
2. Create the release and tag: `gh release create vX.Y.Z --target master --title "Brokerboard vX.Y.Z" --notes-file <notes>`.
3. Attach the installers by running both workflows with the tag: `gh workflow run windows-installer.yml -f tag=vX.Y.Z` (NSIS `.exe`) and `gh workflow run macos-dmg.yml -f tag=vX.Y.Z` (universal `.dmg`, not notarized).

## Test clusters

**Built-in demo (no Kafka needed).** On the connect screen click **Open demo cluster**. It serves fake topics, groups, lag and messages from memory (`src-tauri/src/reader.rs`) and is the fastest way to check UI changes. The cluster switcher also lists "demo".

**Real local broker (Docker).** Needs Docker Desktop running.
1. `./loadtest/topics.ps1` (macOS/Linux: `./loadtest/topics.sh`). Starts a single-node Kafka on `localhost:9092` and creates small topics (`orders`, `payments`, `events`, `clicks`, `audit`, `notifications`, one empty) with consumer groups caught up, partly behind, spanning two topics, and barely started.
2. In the app, add a cluster: bootstrap `localhost:9092`, security PLAINTEXT, then connect.
3. For volume: `./loadtest/fill.ps1` (topic `load`, 6 partitions, 3M messages, group `load-lagging` half behind).
4. Live traffic: `./loadtest/write.ps1 -Rate 1000 -Seconds 60` (`./loadtest/write.sh 1000 60`). Flow should show about that msg/s, and Messages live tail should keep advancing.
5. Stop: `docker compose -f loadtest/docker-compose.yml down` (delete `loadtest/data` to reclaim ~1 GB).

Details and pass criteria: `loadtest/README.md`.

## Conventions when changing code
- Bug fix: write the failing test first, then the change, then rerun the suite. Other changes need no new test.
- Follow `AGENT.md`, `docs/FRONTEND.md` and `docs/BACKEND.md`.
- Writes to Kafka are off by default. The only writes are produce, delete group and reset offsets, behind Settings > Allow writes (default OFF). Deleting a group removes that group's committed offsets; a reset moves them (the group must be Empty).

## Troubleshooting
- `cargo` not found: add `%USERPROFILE%\.cargo\bin` to PATH.
- `rdkafka` build fails: check CMake and the VS C++ tools are installed.
- Buttons show a default border: Tailwind preflight is not imported, add `border-0`.

## Git hooks
`pnpm install` sets `core.hooksPath` to `.githooks` (the `prepare` script). Run `git config core.hooksPath .githooks` once if you skipped install.
- `pre-commit`: `tsc --noEmit` and `vitest related --run` on the staged `src/` files.
- `pre-push`: `cargo test` in `src-tauri` (log in `cargo-test.log`), plus `tsc --noEmit` and the full `vitest run` when `src/` changed against the upstream branch.
- Skip once with `--no-verify` only when you have a reason, and say so.
