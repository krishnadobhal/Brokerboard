# Backend guidelines

Rust, Tauri 2 commands, `rdkafka`. Code in `src-tauri/src`, tests in `src-tauri/tests`.

## Reuse first
- Search before writing: `grep` for the fn, type, trait or const. Reuse or extend it, never duplicate.
- Kafka access goes through the `ClusterReader` trait (`reader.rs`). A new call needs a trait method, a fake-cluster implementation, a real `RdkafkaReader` implementation (`kafka.rs`) and a test.
- Reuse existing helpers and timeouts (`RdkafkaReader::with_timeouts`). No magic numbers.
- Secrets only through the `Secrets` trait in `store.rs` (OS keychain, `MemSecrets` in tests). Never in settings, files or logs.
- Commands in `lib.rs` stay thin: parse args, call a module function, map the error. Logic lives in the module so it can be tested without Tauri.
- Reuse the existing error type and conversions. Return `Result`, no `unwrap` or `expect` on command paths.
- No new crate if std or an installed crate does it.

## Rules
- Writes are off by default; the only writes are the explicit user-initiated `produce`, `delete_group` and `reset_offsets`, all behind the app-wide `allow_writes` flag (default OFF, `app.json` in the app data dir via `store::allow_writes` / `set_allow_writes`, commands `get_allow_writes` / `set_allow_writes`). `produce`, `delete_group` and `reset_offsets` call `require_writes` and refuse with an English error when it is off, so writes are blocked even if the frontend is bypassed (the frontend `write()` helper checks too): no other commit or topic changes. A test greps `src-tauri/src` for write APIs (only `BaseProducer` is allowed). The exemptions, allowed in `kafka.rs` only, are `delete_groups` (the opt-in `delete_group` trait method; the broker may refuse, e.g. a non-empty group; the error is returned unchanged) and `.commit(` / `CommitMode` (the opt-in `commit_offsets` trait method behind `reset_offsets`). `reset_offsets_preview` is read-only and needs no switch. `reset_offsets` refuses a group that is not Empty (`{group}: NonEmptyGroup ...`), recomputes the plan itself (`reset.rs`, never trusts client offsets) and reports each partition separately (`ResetOutcome.error` is `{group}: {code}`). The chat assistant never resets offsets. `reset_offsets` also carries the `connection` id its preview returned (a fresh id per `open`) and refuses if the connection changed, even to a same-named cluster. `commit_offsets` gets one `timeout` for the whole reset; partitions not committed by then report `timed out`. Known limit: the commit is not conditional on the offsets the preview saw, so a retry of an older partial reset can overwrite a newer reset of the same partition. The Empty check and the recomputed plan are the guard; a real fence would need a broker-side precondition.
- Do not add fields to `ConnConfig`: tests construct it literally. Pass extra options as command arguments or builder methods.
- Cap anything the UI can request (see `MAX_PAGE` in `lib.rs`).
- New command: add it to `generate_handler!` and a typed wrapper in `src/lib/api.ts`.

## Chat assistant (`src-tauri/src/chat/`)
Interface: `docs/chat/contract.md`. Agent notes: `docs/chat/agents.md`.
- `acp.rs` spawns the user's agent (Claude or Codex) over ACP stdio in a temp cwd; `mcp.rs` serves read-only Kafka tools on `127.0.0.1` with a per-chat bearer token; `sandbox.rs` decides permission requests (strict: only the `brokerboard` server and a registered tool); `tools/*.rs` are the tools; `history.rs` keeps lag samples for `lag_trend`.
- Tools are plain `fn(&ToolCtx, Value) -> Result<Value, ToolError>` run through `spawn_blocking` with a timeout. Add one in `tools/` and register it in `tools::register`; every tool must be `readOnlyHint` and not look like a write (a test enforces both).
- No write path: never use `write()`, `require_writes` or the Kafka write APIs here. `tests/all/data_layer.rs` greps `src/` recursively for them.
- Message payloads only flow when the per-chat toggle is on (cap 50 messages of 4 KB). `offset_at_time` is metadata, gated by the Settings switch (`tool_disabled`).
- Chats end on cluster switch, disconnect and app exit; the whole agent process tree is killed.

## Seek and partition search (`src-tauri/src/search.rs`, read-only)
- `scan()` reads one partition newest-first in `WINDOW` (500) offset windows, filters with `filter_rows`, and emits `SearchEvent` (`Matches`, `Progress`, `Done { reason: Stop, next }`). Caps: `MAX_MATCHES` 200, `MAX_SCANNED` 200_000, `BUDGET_SECS` 60, bundled in `Caps` (default from the constants, tests shrink them). `Stop` = Finished, MatchCap, ScanCap, Budget, Cancelled; `next` is the offset to resume from (pass as `before`).
- `Envelope` tags each event with the job id. Commands: `seek_time` (first offset at or after a timestamp), `search_start` (returns the job id, emits `search-event`), `search_cancel`. `SearchState` holds the running jobs and their cancel flags.
- `connect`, `connect_demo` and `disconnect` cancel all searches (`cancel_all`).

## Tests
- Test first. Integration tests in `src-tauri/tests` (`app.rs`, `data_layer.rs`), load tests are `#[ignore]` (`load.rs`, `scale.rs`).
- Run `cargo test` in `src-tauri`. Add `%USERPROFILE%\.cargo\bin` to PATH and redirect output to a file: linker warnings flood the console.
