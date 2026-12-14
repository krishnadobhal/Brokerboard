# Chat agents: Phase 0 spike results

Spike run 2026-12-10 on Windows 11, node 24.14.0, with the user's own logins. Script kept locally (dummy streamable-HTTP MCP server with bearer token, one tool `ping`; spawns the agent over stdio in an empty temp cwd; logs every message; answers agent requests).

## Summary

| Agent | Command (Windows) | Works | HTTP MCP | Login | Notes |
|---|---|---|---|---|---|
| Claude | `node <...>/@agentclientprotocol/claude-agent-acp/dist/index.js` or `npx -y @agentclientprotocol/claude-agent-acp@0.116.0` (needs `shell:true` / `cmd /c` for `.cmd`) | Y | Y | Existing Claude Code login, no env vars | Tool name `mcp__brokerboard__ping`. Adapter loads the user's settings, hooks, plugins, MCP servers. |
| Codex | `node <...>/@agentclientprotocol/codex-acp/dist/index.js` or `npx -y @agentclientprotocol/codex-acp@2.13.0` | Y (with a model the account allows) | Y | Existing Codex login (`authMethods`: `api-key`, `chat-gpt`), no `authenticate` call needed | Permission request has no title or tool name, match by `toolCallId`. User's config default model failed on this account. |
| Antigravity | `agy.exe acp` (native binary, no shell needed) | Y | Y (not advertised) | Existing agy login (`authMethods`: `oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`) | No `mcpCapabilities` in initialize, but HTTP entry worked. Asked no permission for the MCP tool in `default` mode. |

All three: `session/cancel` mid-turn returns `stopReason: "cancelled"` within about 50 ms and the process stays alive; closing stdin exits the process with code 0 (about 5 s window tested); `sessionCapabilities.close` advertised by all three. Idle `session/cancel` (no prompt running) does not exit the process.

Windows spawn: Node 24 refuses `.cmd` without a shell (`spawn EINVAL`). `shell:true` works for both `codex-acp.cmd` and `npx` (Node prints DEP0190). The adapters are plain Node scripts, so `node <path>` needs no shell. `@zed-industries/codex-acp@0.16.0` is deprecated in favour of `@agentclientprotocol/codex-acp`; not run. `@zed-industries/claude-code-acp@0.16.2` is the older Claude adapter; not run.

## Launch

The app runs the installed adapter (`claude-agent-acp` / `codex-acp`, `npm i -g @agentclientprotocol/<name>`) when it is on PATH and the command in Settings is still the pinned `npx -y ...` preset; otherwise the preset itself. `npx` re-downloads on a cold cache, and a half-written cache folder (`%LOCALAPPDATA%\npm-cache\_npx\<hash>` without `package.json`) fails with `ENOENT` before `initialize`: delete that folder. The start error shows the agent's last stderr lines, so this is visible.

## Claude

- Adapter: `@agentclientprotocol/claude-agent-acp@0.116.0` (agentInfo title "Claude Agent"). It bundles its own Claude Code runtime (server saw `claude-code/2.1.337`), not the installed `claude.exe`.
- `authMethods: []`, no authenticate. First token 7.6 to 10.5 s (cold start, `sdk-initialize` about 5 s).
- initialize `agentCapabilities` (trimmed):
```json
{"promptCapabilities":{"image":true,"embeddedContext":true},
 "mcpCapabilities":{"http":true,"sse":true,"acp":true},
 "loadSession":true,
 "sessionCapabilities":{"additionalDirectories":{},"close":{},"delete":{},"fork":{},"list":{},"options":{},"resume":{},"status":{},"title":{}}}
```
- `session/new` result had `modes` (current `auto` from the user's settings, plus `default`, `acceptEdits`, `plan`, `bypassPermissions`) and `configOptions`. In `auto` no permission request was sent. After `session/set_mode {modeId:"default"}` a request was sent (below).
- Server log: `server/discover`, `initialize`, `notifications/initialized`, GET `/mcp`, `tools/list`, `tools/call`, all with `Authorization: Bearer` accepted.
- Claude first used `ToolSearch` (select `mcp__brokerboard__ping`) because the tool was deferred, then called it. Expect a `ToolSearch` tool call before ours.
- Permission request (default mode):
```json
{"toolCall":{"toolCallId":"toolu_...","name":"mcp__brokerboard__ping","title":"brokerboard: ping","kind":"other","rawInput":{},
  "_meta":{"claudeCode":{"toolName":"mcp__brokerboard__ping","mcpServer":{"name":"brokerboard","source":"dynamic"}}}},
 "options":[{"optionId":"allow-once","kind":"allow_once"},{"optionId":"allow-with-updates","kind":"allow_always"},{"optionId":"reject","kind":"reject_once"}]}
```
  Strict matcher: `toolCall._meta.claudeCode.mcpServer.name == "brokerboard"` and `toolCall._meta.claudeCode.toolName == "mcp__brokerboard__<tool>"`. Allowed with `allow_once`; the tool then ran.
- Other agent-initiated requests (fs, terminal, other): none.
- Surprise: the adapter runs the user's SessionStart hooks and plugins (claude-mem); their warnings leaked into the assistant text.

## Codex

- Adapter: `@agentclientprotocol/codex-acp@2.13.0` (agentInfo "Codex"). It drives the locally installed Codex login; which `codex` binary it uses was not checked.
- Logged in already; `authMethods: ["api-key","chat-gpt"]`, no `authenticate` needed.
- First attempt failed: the user's configured default model `gpt-6.1-sol` is "not supported when using Codex with a ChatGPT account" (reply text, `stopReason: end_turn`, no error code). Model had to be set with `session/set_model {sessionId, modelId:"gpt-6-luna[medium]"}`. `session/set_config_option {configId:"model", value}` returned `Invalid params` (arguments probably wrong shape, not investigated).
- First token 3 s (the error text) / 9 s (real turn).
- `agentCapabilities` (trimmed):
```json
{"promptCapabilities":{"embeddedContext":true,"image":true},
 "mcpCapabilities":{"acp":true,"http":true,"sse":false},
 "loadSession":true,
 "sessionCapabilities":{"resume":{},"list":{},"close":{},"delete":{},"fork":{},"options":{},"title":{},"additionalDirectories":{},"systemPrompt":{}}}
```
- Modes: `read-only`, `workspace-write`, `agent` (Auto review, default), `agent-full-access`.
- Tool call update that precedes the permission request:
```json
{"sessionUpdate":"tool_call","toolCallId":"exec-...","kind":"execute","title":"brokerboard: ping","status":"in_progress",
 "rawInput":{"server":"brokerboard","tool":"ping","arguments":{}},"_meta":{"is_mcp_tool_call":true}}
```
- Permission request (read-only mode):
```json
{"toolCall":{"toolCallId":"exec-...","kind":"execute","status":"pending"},
 "_meta":{"is_mcp_tool_approval":true},
 "options":[{"optionId":"allow_once","kind":"allow_once"},{"optionId":"allow_session","kind":"allow_always"},{"optionId":"allow_always","kind":"allow_always"},{"optionId":"cancel","kind":"reject_once"}]}
```
  The request has no title, no server, no tool. A strict matcher must remember the earlier `tool_call` by `toolCallId` and check `rawInput.server == "brokerboard"` and `_meta.is_mcp_tool_call`. My first spike matcher looked only at the request and rejected it, so the tool call was cancelled ("user cancelled MCP tool call"); the second run (matching through `toolCallId`) allowed it and `ping` ran. `kind` is `execute`, same as a shell, so do not treat `execute` alone as safe.
- Other agent-initiated requests: none. Server log shows bearer accepted.
- Surprise: the Codex agent also picked up the user's Claude-mem/Claude Code context (reply mentioned it); config and memory from the user's home leak in.

## Antigravity

- Command: `agy.exe acp` (agy 1.5.0, agentInfo "Antigravity ACP Server"). Native binary: spawns directly. Flags of interest: `--dangerously-skip-permissions`, `--add-dir`, `--app-data-dir`, `--gemini-dir`.
- Logged in already (tier "Antigravity Starter Quota"); `authMethods: ["oauth-personal","oauth-business","gemini-api-key","agent-platform"]`; no authenticate needed.
- First token 14.5 s. Models offered: `gemini-4-hydrogen-{low,medium,high,xhigh}` (default high).
- `agentCapabilities` (trimmed; note it has no `mcpCapabilities`, and duplicates fields in snake_case):
```json
{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},
 "sessionCapabilities":{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{}},
 "_meta":{"antigravity":{"tier":true,"systemPrompt":{"append":true}}}}
```
- HTTP `mcpServers` entry was accepted and used despite no advertised capability. Server log: `server/discover`, `initialize`, `notifications/initialized`, probes for `/.well-known/oauth-protected-resource` (unauthenticated, got 401), `tools/list`, `tools/call`; UA `Go-http-client/1.1`, bearer accepted. It also writes a `ping.json` schema file into the user's `~/.gemini/antigravity-cli/mcp/brokerboard/`.
- Tool name `mcp_brokerboard_ping`; tool_call update: `{"title":"Run mcp_brokerboard_ping","kind":"other","name":"mcp_brokerboard_ping","rawInput":{"toolSummary":"..."}}`. No `session/request_permission` was sent in `default` mode ("Ask before edits and commands"), so permissions for MCP tools are not gated by ACP. Matching on `name == "mcp_brokerboard_<tool>"` is the only hook. Not tested: what it does for shell or file tools (mode `accept-edits` / `plan` exist; `plan` mode wrote an `implementation_plan.md` instead of calling the tool).
- Other agent-initiated requests: none.
- Known risk from OpenMausBot notes (R1 section 8): ACP may list fewer models than the CLI. Observed here: only `gemini-4-hydrogen` variants.

## Not tested

- Permission requests for non-MCP tools (shell, file write) for any agent: with fs and terminal client capabilities off, none was requested in these runs.
- `session/load` and resume.
- Secrets: bearer token lines were produced by the spike and are not in this document.
