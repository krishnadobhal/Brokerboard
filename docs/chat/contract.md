# Chat assistant: contract

The interface between the Rust backend, the frontend and the agent. Backend and frontend build against this file. A change here needs the lead's OK (and the user's, if it is a new decision).

Settled with the user:
- Permission matching is strict: allow a `session/request_permission` only when it names server `brokerboard` and a tool in our registry. Everything else is rejected.
- Direct deps `axum` 0.8 and `tokio` (features `net`, `process`, `io-util`, `signal`, `rt-multi-thread`, `macros`); `rust-version = "1.88"`. Bearer auth is a small axum layer.

## 1. Tauri commands (camelCase args from JS, as the other commands)

All return `Result<T, ChatError>`. The chat has no write path: none of these touch `require_writes` or `write()`.

| Command | Args | Returns | Notes |
|---|---|---|---|
| `chat_start` | `cluster: string, agent: AgentId, command: string, offsetAtTime?: boolean` | `{ chatId: string }` | Cheap: validates and registers a chat. Spawns nothing. `command` empty or equal to the pinned preset means automatic: the installed adapter (`claude-agent-acp` / `codex-acp`) if it is on PATH, else the pinned `npx` command; any other command is used as written. A start failure appends the last ~300 characters of the agent's stderr to the error message. Refused with `cluster_mismatch` if `cluster` is not the connected one (same guard as `delete_group`), `not_connected` if nothing is connected. |
| `chat_prepare` | `chatId, model?: string, effort?: string` | `()` | Starts the MCP server and the agent now (the first `chat_send` would otherwise), so the model and effort lists arrive as a `config` event. `model` and `effort` are the saved choices (the agent's own option values): applied after `session/new` when the agent offers them, ignored when it does not. The UI calls it when the Chat screen is first shown and after New chat. |
| `chat_set_config` | `chatId, category: "model" \| "effort", value: string` | `()` | `session/set_config_option` on the running agent; the answer is a `config` event, a refusal an `error` event. `busy` while a prompt runs, `internal` if the agent has not started. |
| `chat_send` | `chatId, text: string, context: ChatContext` | `()` | First send of a chat lazily starts the MCP server and the agent. Returns once the prompt is accepted; output arrives as events. One prompt at a time per chat (`busy` otherwise). |
| `chat_cancel` | `chatId` | `()` | Sends `session/cancel`. |
| `chat_payloads` | `chatId, on: boolean` | `()` | The per-chat "include message payloads" toggle. Default off. Reset by `chat_start`. |
| `chat_end` | `chatId` | `()` | Stops the agent, MCP server, deletes the temp dir. Idempotent. |

Also: the backend ends every chat on cluster switch, disconnect and app exit (`RunEvent::Exit`). It emits `{kind:"ended", reason}` first.

```ts
type AgentId = "claude" | "codex";
type ChatContext = { screen: "flow" | "topics" | "consumers" | "messages" | "settings"; topic?: string; group?: string; partition?: number };
type ChatError = { code: ChatErrorCode; message: string }; // message is English, for logs. The UI maps `code` to i18n keys.
```

`context` is names only. The backend turns it into one line prepended to the prompt.

## 2. Event

One Tauri event name: `chat-event`. Payload is `{ chatId: string } & ChatEvent`, in order per chat.

```ts
type ChatEvent =
  | { kind: "status"; state: "starting" | "ready" | "busy" | "idle" }
  | { kind: "config"; selectors: { category: "model" | "effort"; id: string; current: string; options: { value: string; name: string }[] }[] } // the agent's model and effort dropdowns (its `config_options` with category model / thought_level, groups flattened); sent when it is ready and after each change
  | { kind: "delta"; text: string }                       // assistant text chunk, append to the current answer
  | { kind: "tool"; id: string; name: string; state: "running" | "done" | "failed" } // name = our tool name, e.g. "list_groups"
  | { kind: "done"; stopReason: "end_turn" | "cancelled" }
  | { kind: "error"; code: ChatErrorCode; message: string }  // turn failed; the chat may still be usable (see retry)
  | { kind: "ended"; reason: "user" | "cluster_switch" | "disconnect" | "exit" | "crashed" | "cancel_timeout" };
```

Frontend helper in `api.ts`: `onChatEvent(cb): Promise<UnlistenFn>`. Not in `write()`.

## 3. Error codes

Backend (Rust, English `message`; the frontend maps `code` → `chat.error.<code>`):

`agent_not_found`, `agent_start_failed`, `agent_auth_required`, `agent_crashed`, `agent_timeout`, `not_connected`, `cluster_mismatch`, `chat_not_found`, `busy`, `internal`.

Tool errors (inside tool results, shown to the agent, not the user): `not_started` (the agent started early via `chat_prepare`; its tools refuse until the first `chat_send`), `payloads_disabled`, `tool_disabled`, `unknown_topic`, `unknown_group`, `invalid_input`, `timeout`, `reader_error`.

Retry: the UI shows Retry for `agent_timeout`, `agent_crashed`, `agent_start_failed`; a link to Settings for `agent_not_found`, `agent_auth_required`, `agent_start_failed`.

## 4. MCP server

- `rmcp` streamable HTTP, `127.0.0.1`, random port, path `/mcp`, random 32-byte hex bearer per chat. Missing or wrong `Authorization: Bearer <token>` gets `401`.
- Server name in `mcpServers` is `brokerboard`. The entry is HTTP with the bearer header (shape per the spike result in `agents.md`).
- Every tool has annotation `readOnlyHint: true`. The registry is one function, `registry() -> Vec<ToolDef>`, and a test asserts every name is on the allow-list in section 6 and none looks like a write.
- Blocking `ClusterReader` calls go through `spawn_blocking` with a timeout (default 10 s, messages 20 s).

## 5. Common tool shapes

```ts
type Entity = { link: string };              // brokerboard://topic/NAME or brokerboard://group/ID (names percent-encoded)
type Page<T> = { items: T[]; total: number; truncated: boolean; asOf: string /* ISO time of the snapshot */ };
// list inputs: { limit?: number /* default 25, max 100 */; offset?: number }
type ToolError = { error: { code: string; message: string; suggestions?: string[] } };
```

Rules: sorting and filtering in Rust; never raw bytes; sensitive configs dropped; unknown topic or group returns `ToolError` with close-name `suggestions`.

## 6. Tools (16, all read-only)

`T` = topic name, `G` = group id. Output fields are camelCase. `…` = also `asOf`.

| Tool | Input | Output |
|---|---|---|
| `cluster_overview` | none | `{ topics, partitions, groups, underReplicated, groupsByState: {state:n}, totalLag, topLagging: [{group, lag, link}] (5), … }` |
| `list_brokers` | none | `Page<{ id, host, leaders, replicas, underReplicated }>` |
| `find_problems` | `{ limit?, offset? }` | `Page<{ kind: "under_replicated"\|"leaderless"\|"empty_topic"\|"idle_topic"\|"no_consumers"\|"hot_partition"\|"group_dead_with_lag"\|"group_empty_with_lag"\|"rates_unknown" (only before the second poll; link is ""), subject, detail, link }>` |
| `list_topics` | `{ name?, includeInternal?, underReplicated?, minRate?, sort?: "rate"\|"size"\|"partitions"\|"name", limit?, offset? }` | `Page<{ name, partitions, replicationFactor, size, rate, underReplicated, link }>` |
| `describe_topic` | `{ topic }` | `{ name, link, partitions: [{ id, low, high, leader, replicas, isr, rate, retained }], leaderSkew, hotPartitionRatio, … }` |
| `topic_configs` | `{ topic }` | `{ topic, entries: [{ name, value, isDefault }] }` non-default first; sensitive values absent |
| `topic_consumers` | `{ topic }` | `Page<{ group, state, lag, link }>` |
| `list_groups` | `{ state?, name?, sort?: "lag"\|"name"\|"members", limit?, offset? }` | `Page<{ id, state, members, lag, link }>` |
| `describe_group` | `{ group }` | `{ id, link, state, assignor, members: [{ clientId, host, partitions: [{topic, partition}] }], partitions: [{ topic, partition, committed, end, lag }], drainEstimate: string \| "unknown", … }` |
| `group_lag` | `{ group, top?: number /* default 10 */ }` | `{ group, lagByTopic: [{topic, lag}], topPartitions: [{topic, partition, lag}], … }` |
| `find_members` | `{ clientId?, host? }` (one required) | `Page<{ group, clientId, host, partitions: [{topic, partition}], link }>` |
| `lag_trend` | `{ group, topic?, partition? }` | `{ samples: [{ at, lag }], slopePerMin: number \| null, note?: "no history yet" }` |
| `read_messages` | `{ topic, partition, offset?, count?: number /* max 50 */ }` | `{ messages: [Msg], … }` |
| `search_messages` | `{ topic, partition?, text, in?: "key"\|"value"\|"header", keyAs?: "text"\|"int32"\|"int64"\|"uuid", count? }` | `{ matches: [Msg], scanned: number, partial: boolean, … }` scans at most 5,000 per partition; stops 2 s before the 20 s timeout and returns `partial: true` |
| `offset_at_time` | `{ topic, time: string /* ISO */ }` | `{ topic, offsets: [{ partition, offset }], … }` |
| `sample_topic` | `{ topic, count?: number /* max 50 */ }` | `{ messages: [Msg], … }` latest across partitions |

`Msg = { partition, offset, timestamp, key, value, headers: [{name, value}], truncated: boolean }`. `key` and `value` are text, cut at 4 KB with `truncated: true`. `read_messages`, `search_messages` and `sample_topic` return `payloads_disabled` unless the chat toggle is on. `offset_at_time` returns offsets only, so it needs no toggle (the Settings switch "Allow offset_at_time", passed as `offsetAtTime` to `chat_start`, default on, gates it: off returns `tool_disabled`, "the user turned this tool off in Settings"). One message call at a time.

## 7. Agent client behaviour (sandbox)

- `initialize`: `protocolVersion 1`, `fs.readTextFile=false`, `fs.writeTextFile=false`, `terminal=false`.
- Agent-initiated `fs/*`, `terminal/*` and any unknown request: JSON-RPC error (`-32602` for fs, `-32601` otherwise). Never leave a request unanswered.
- `session/request_permission`: pick the option by `kind` (`allow_once`, else `allow*`) only for our tools (section above); otherwise `reject_once` / `reject*`; no matching option → `cancelled`.
- cwd is a fresh empty temp dir; child env is minimal (login vars per `agents.md`).
- Cancel: `session/cancel`, then kill the process tree after 5 s. Never replay an accepted prompt.
