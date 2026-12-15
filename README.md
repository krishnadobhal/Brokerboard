<div align="center">

# Brokerboard

**A Kafka viewer for your desktop. Writes are off by default: it only writes if you turn on Allow writes in Settings and start the action yourself.**

Connect to a cluster and see which topics are being written to, which consumer groups are keeping up,
and what the messages actually look like. Flow view, cluster and topic details, message inspector with seek and search, live tail, a read-only chat assistant and a built-in demo cluster.

[Install](#install) · [Getting started](#getting-started) · [Chat assistant](#chat-assistant) · [How it works](#how-it-works) ·
[Build guide](docs/BUILD.md) · [Frontend](docs/FRONTEND.md) · [Backend](docs/BACKEND.md)

[![Latest release](https://img.shields.io/github/v/release/krishnadobhal/Brokerboard)](https://github.com/krishnadobhal/Brokerboard/releases/latest)
![Platform: Windows and macOS](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB)
![React 19](https://img.shields.io/badge/React-19-61DAFB)
![Writes off by default](https://img.shields.io/badge/Kafka%20writes-off%20by%20default-brightgreen)
![No telemetry](https://img.shields.io/badge/telemetry-none-brightgreen)
![100% local](https://img.shields.io/badge/100%25-local-8A63D2)

<img src="docs/img/demo.gif" alt="Brokerboard 25-second tour: Flow, messages with inspector, brokers, topics, consumers, settings themes and the chat assistant" width="900">

</div>

## Install

Download from the [latest release](https://github.com/krishnadobhal/Brokerboard/releases/latest): the Windows installer (`Brokerboard_x.y.z_x64-setup.exe`) or the macOS disk image (`Brokerboard_x.y.z_universal.dmg`, Apple silicon and Intel). The DMG is not notarized, so on first launch right-click the app and choose Open. No broker handy? Click **Open demo cluster** on the first screen.

To build from source instead, see [Getting started](#getting-started).

## What it does

- **Flow view**: topics on the left, consumer groups on the right, joined by curves. Line thickness is the topic's write rate. Colour is the group's lag: green caught up, amber behind, red backed up.
- **Cluster view**: brokers with the partitions each one leads and replicates, and under-replicated partitions, filterable by broker.
- **Topics view**: every topic with its partitions and its config, where the values changed from the default are marked.
- **Consumers view**: the one place for consumer group details and delete (with Allow writes on); open it from the sidebar.
- **Messages view**: click a partition to read its messages. Filter by key or text, jump to an offset or to a point in time, search a whole partition for text, turn on live tail, and inspect headers, pretty-printed JSON values and per-group "consumed / pending" status for each message.
- **Produce and replay** a message from the Messages view, only with Allow writes on (it is off by default).
- **Chat assistant**: ask a Claude or Codex agent about the connected cluster. It can only read; see [Chat assistant](#chat-assistant).
- **Live refresh** every 2 s, search across topics and groups, and a "hide internal topics" toggle.
- **Saved clusters** with passwords kept in the OS keychain, never on disk or in localStorage.
- **Themes**: light, dark and custom palettes, plus an animations switch.
- **Demo cluster** built in, so you can try it without a broker.
- **Update check** in Settings > About, on demand only: one request to GitHub for the latest version number.
- No telemetry, no background network calls from Brokerboard itself, fonts are bundled.

| Messages | Light theme |
|---|---|
| ![Messages view](docs/img/messages-dark.png) | ![Flow view, light theme](docs/img/flow-light.png) |

## Chat assistant

A sidebar view (and the assistant button in the title bar) where you ask questions about the connected cluster, for example "which group is falling behind?". It is read-only: Brokerboard starts an agent you already have installed, Claude or Codex, over the Agent Client Protocol, and gives it a small set of read-only tools (topics, groups, lag, offsets, messages). It never gets a write tool, and shell and foreign tools are refused.

- **Agent**: needs a login for that agent, and either Node (the agent is started with `npx`, the first start downloads it) or the adapter installed globally (`npm i -g @agentclientprotocol/codex-acp` or `@agentclientprotocol/claude-agent-acp`), which is used when it is on PATH and starts faster. Turn the assistant on or off, pick the default agent and edit its command in Settings > Assistant.
- **Provider, model and effort**: one picker at the top right. Model and effort come from the agent itself and are remembered per provider. Changing them applies to the running chat; changing the provider starts a new chat, after asking if the chat has messages.
- **Message payloads are off by default.** Message keys and values are sent to your agent's provider only if you turn on the switch in the chat header (per chat; the default is in Settings > Assistant). The agent's tools only start answering after you send your first prompt.
- The agent can link to topics and groups, and suggests a follow-up prompt when you pause. One prompt runs at a time, and Stop cancels it.

Design notes: [docs/chat/contract.md](docs/chat/contract.md).

## How it works

A Tauri 2 shell hosts a React 19 UI in a webview. The UI never talks to Kafka: it calls Rust commands through a single module (`src/lib/api.ts`), and the Rust side reads the cluster with `rdkafka` through a `ClusterReader` trait. A fake in-memory implementation of the same trait powers the demo cluster and the tests.

```mermaid
flowchart LR
    subgraph UI["Webview (React 19 + Vite + Tailwind v4)"]
        A[App.tsx] --> C[Connect]
        A --> F[Flow]
        A --> M[Messages]
        A --> CH[Chat]
        A --> S[Settings]
        F & M & C & CH --> API["api.ts<br/>(only caller of invoke)"]
        PURE["flow.ts / messages.ts<br/>pure logic"] -.-> F
        PURE -.-> M
    end

    subgraph RUST["Rust backend (Tauri 2)"]
        CMD["lib.rs<br/>tauri commands"]
        STORE["store.rs<br/>saved clusters"]
        TRAIT{{"ClusterReader trait<br/>reader.rs"}}
        KAFKA["kafka.rs<br/>RdkafkaReader"]
        DEMO["FakeReader<br/>demo cluster"]
        CMD --> STORE
        CMD --> TRAIT
        TRAIT --> KAFKA
        TRAIT --> DEMO
        CHAT["chat/<br/>ACP client + read-only MCP server"]
        CMD --> CHAT
        CHAT --> TRAIT
    end

    AGENT[("Claude or Codex agent<br/>local process")]
    CHAT <--> AGENT

    KC[("OS keychain<br/>passwords")]
    BROKER[("Kafka cluster<br/>writes off by default")]

    API -- "invoke" --> CMD
    STORE --> KC
    KAFKA -- "metadata, offsets,<br/>group lag, fetch" --> BROKER
```

### Polling and rendering a snapshot

```mermaid
sequenceDiagram
    participant UI as Flow screen
    participant API as api.ts
    participant R as lib.rs
    participant K as Kafka

    UI->>API: connect(cluster)
    API->>R: invoke connect
    R->>K: open admin + consumer clients
    K-->>R: cluster info
    loop every 2 s
        UI->>API: snapshot(hideInternal)
        API->>R: invoke snapshot
        R->>K: topics, watermarks, group offsets
        K-->>R: raw data
        R-->>UI: Snapshot (topics, rates, groups, lag)
        UI->>UI: flow.ts edges(): level + stroke width
    end
    UI->>API: readMessages(topic, partition, offset)
    API->>R: invoke read_messages
    R->>K: assign + fetch page
    R-->>UI: MessagePage (rows, headers, group status)
```

Thresholds are the defaults in `src/utils/flow.ts` and can be changed in Settings.

## Getting started

Prerequisites: Windows 11 (macOS builds come from CI, see [docs/BUILD.md](docs/BUILD.md)), Node 24, pnpm 11, Rust stable (MSVC), CMake 4 and Visual Studio 2022 Build Tools with the C++ workload (needed to compile `rdkafka`). Full details in [docs/BUILD.md](docs/BUILD.md).

```sh
pnpm install
pnpm tauri dev        # run the app; click "Open demo cluster" if you have no broker
pnpm tauri build      # NSIS installer in src-tauri/target/release/bundle/nsis/
```

To try it against a real broker, start the Docker test cluster with `./loadtest/topics.ps1`, then add a cluster at `localhost:9092` (PLAINTEXT).

## Development

| Task | Command |
|---|---|
| Frontend tests | `pnpm test` |
| Typecheck | `npx tsc --noEmit` |
| Rust tests | `cd src-tauri && cargo test` |
| Verify bundle | `pnpm build && pnpm check:dist` |

Git hooks (set up by `pnpm install`) run typecheck and tests on commit, and `cargo test` as well on push.

## Project layout

```
src/                  React app
  App.tsx             connect, then Flow and Chat (kept mounted), Messages and the rest
  screens/            Connect, Flow, Cluster, Topics, Topic, Consumers, Messages, Chat, Settings
  api.ts              the only place that calls Tauri invoke
  flow.ts messages.ts pure logic (tested)
  settings.ts themes.ts  settings store and palettes
src-tauri/src/
  lib.rs              Tauri commands
  kafka.rs            real reader (rdkafka)
  reader.rs           ClusterReader trait + demo cluster
  store.rs            saved clusters, keychain secrets
  model.rs            shared types
  chat/               assistant: ACP client, read-only MCP server, sandbox
loadtest/             Docker Kafka, fill and write scripts, fps check
docs/                 BUILD, FRONTEND, BACKEND guides, chat/ assistant contract
```

Contributor rules (test-first, reuse first, styling tokens) are in [AGENTS.md](AGENTS.md).

## Languages

English, Deutsch, Español, Français, हिन्दी, Italiano, 日本語, 한국어, Polski, Português (Brasil), Русский, Türkçe, Українська, Tiếng Việt, 简体中文, 繁體中文. Pick one in Settings > Appearance > Language; it applies live.

Add a language: create `src/locales/<code>.json`, register it in `packLoaders`, `localePacks` and `localeChoices` in `src/locales/index.ts`, then run `pnpm i18n:gen <code> "<Language>"` (needs the `claude` CLI). `pnpm i18n:check` verifies every pack.

## Privacy

Personal-use software. It makes no network calls except to the Kafka brokers you configure and, only when you press Check for updates, one request to GitHub for the latest version number. If you use the chat assistant, the agent you started talks to its own provider; what it reads from your cluster (metadata always, message payloads only if you turn them on) goes there. It collects no telemetry, and stores passwords only in the OS keychain. Third-party licenses are listed in Settings, About.
