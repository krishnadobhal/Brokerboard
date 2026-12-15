// Typed wrappers over the Tauri commands. Types mirror the Rust JSON (camelCase).
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getAllowWritesCache, setAllowWritesCache } from "./writes";

export type Security = "plaintext" | "ssl" | "saslPlaintext" | "saslSsl";
export type Mechanism = "plain" | "scramSha256" | "scramSha512";

export interface SavedCluster {
  id: string; // "" for a cluster that has not been saved yet
  name: string;
  bootstrapServers: string;
  security: Security;
  mechanism?: Mechanism;
  username?: string;
}

export interface ClusterInfo {
  cluster: string;
  brokers: number;
}

export interface Broker {
  id: number;
  host: string;
  port: number;
}

export interface Partition {
  id: number;
  low: number;
  high: number;
  leader: number;
  replicas: number[];
  isr: number[];
  underReplicated: boolean;
  rate: number;
}
export interface Topic {
  name: string;
  internal: boolean;
  rate: number;
  partitions: Partition[];
}
export interface GroupPartition {
  topic: string;
  partition: number;
  committed: number | null;
  lag: number;
}
export interface GroupMember {
  id: string;
  clientId: string;
  host: string;
  assignment: { topic: string; partition: number }[];
}
export interface Group {
  id: string;
  state: string;
  members: number;
  lag: Record<string, number>;
  partitions: GroupPartition[];
  memberList: GroupMember[];
  assignor: string;
}
export interface Snapshot {
  cluster: string;
  brokers: number;
  brokerList: Broker[];
  topics: Topic[];
  groups: Group[];
}

export interface MessageRow {
  type: "message";
  offset: number;
  timestampMs: number | null;
  key: string | null;
  value: string;
  kind: "json" | "text" | "bytes";
  size: number;
  headers: { key: string; value: string }[];
}
export type Row = MessageRow | { type: "gap"; from: number; to: number };
export interface MessagePage {
  rows: Row[];
}

export const listClusters = () => invoke<SavedCluster[]>("list_clusters");
/** `password` undefined = keep the stored one. */
export const saveCluster = (cluster: Omit<SavedCluster, "id"> & { id?: string }, password?: string) =>
  invoke<SavedCluster>("save_cluster", password ? { cluster, password } : { cluster });
export const deleteCluster = (id: string) => invoke<void>("delete_cluster", { id });
export const connect = (id: string, requestTimeoutSecs?: number, connectTimeoutSecs?: number) =>
  invoke<ClusterInfo>("connect", { id, requestTimeoutSecs, connectTimeoutSecs });
export const clearPasswords = () => invoke<number>("clear_passwords");
export const connectDemo = () => invoke<ClusterInfo>("connect_demo");
export const disconnect = () => invoke<void>("disconnect");
export const snapshot = (hideInternal: boolean) => invoke<Snapshot>("snapshot", { hideInternal });
export type TopicFilter = { query: string; broker: number | null; onlyUrp: boolean };
/** Cluster-screen filtering happens in the backend, on the last polled snapshot. */
export const clusterTopics = (filter: TopicFilter) => invoke<Topic[]>("cluster_topics", { filter });
export type KeyAs = "text" | "int32" | "int64" | "uuid";
/** `query` filters the page's messages by key/value/headers in the backend; `keyAs` decodes keys (omitted for the default text). */
export const readMessages = (topic: string, partition: number, from: number, limit: number, query = "", keyAs: KeyAs = "text") =>
  invoke<MessagePage>("read_messages", {
    topic, partition, from, limit,
    ...(query.trim() ? { query } : {}),
    ...(keyAs !== "text" ? { keyAs } : {}),
  });
/** Flow search, in the backend, over the last polled snapshot. */
export const searchSnapshot = (query: string, hideInternal: boolean) => invoke<Snapshot>("search_snapshot", { query, hideInternal });
export type ConfigOrigin = "topic" | "broker" | "static" | "default" | "unknown";
/** `value` is null for sensitive entries: the backend never sends them. */
export interface TopicConfig { name: string; value: string | null; source: ConfigOrigin; sensitive: boolean }
/** One DescribeConfigs request; changes nothing. */
export const topicConfigs = (topic: string) => invoke<TopicConfig[]>("topic_configs", { topic });
/** The app-wide Allow writes flag, stored in the backend (default OFF). */
export const getAllowWrites = () => invoke<boolean>("get_allow_writes");
export const setAllowWrites = (allow: boolean) => invoke<void>("set_allow_writes", { allow });
/** Startup: copy the backend flag into the UI cache; a failed read means off. */
export const loadAllowWrites = () => getAllowWrites().then(setAllowWritesCache, () => setAllowWritesCache(false));
/** Settings toggle: store in the backend first, update the UI cache only if that worked. */
export const changeAllowWrites = (allow: boolean) => setAllowWrites(allow).then(() => setAllowWritesCache(allow));
/** Every write goes through here: refuses unless Allow writes is on, whatever the UI shows (the Rust commands check too). */
const write = <T>(cmd: string, args: Record<string, unknown>) =>
  getAllowWritesCache() ? invoke<T>(cmd, args) : Promise.reject(new Error("Writes are disabled. Turn on Allow writes in Settings."));
/** Write. `key` null = keyless. */
export const produce = (topic: string, partition: number | null, key: string | null, headers: [string, string][], payload: string) =>
  write<{ partition: number; offset: number }>("produce", { topic, partition, key, headers, payload });
/** Write. Deletes a consumer group from `cluster` (the backend refuses if another is active); the broker refuses while it has members (NonEmptyGroup). */
export const deleteGroup = (cluster: string, group: string) => write<void>("delete_group", { cluster, group });

/** Where a reset moves the offsets: `time` is the first offset at or after `tsMs` (local epoch ms). */
export type ResetMode = { kind: "earliest" } | { kind: "latest" } | { kind: "time"; tsMs: number };
/** One partition of a reset plan. `replayed` and `skipped` are message counts; `clamped` = the target was outside the log and was pulled in. */
export interface PlanRow { partition: number; current: number | null; new: number; clamped: boolean; delta: number | null; replayed: number; skipped: number }
export interface ResetPreview { groupState: string; members: number; rows: PlanRow[]; /** id of the connection the preview came from, sent back with the reset */ connection: number }
/** `error` is "{group}: {code}" when that partition's commit failed. */
export interface ResetOutcome { partition: number; newOffset: number; error: string | null }
/** Read-only (not a write): the group's state and what a reset would change. */
export const resetOffsetsPreview = (cluster: string, group: string, topic: string, partitions: number[], mode: ResetMode) =>
  invoke<ResetPreview>("reset_offsets_preview", { cluster, group, topic, partitions, mode });
/** Write. Moves the committed offsets of `group` on `topic`; the backend refuses a group with active members and recomputes the plan itself. One outcome per partition. */
export const resetOffsets = (cluster: string, connection: number, group: string, topic: string, partitions: number[], mode: ResetMode) =>
  write<ResetOutcome[]>("reset_offsets", { cluster, connection, group, topic, partitions, mode });

// Chat assistant (read-only, not a write): contract in docs/chat/contract.md.
export type ChatErrorCode = "agent_not_found" | "agent_start_failed" | "agent_auth_required" | "agent_crashed" | "agent_timeout" | "not_connected" | "cluster_mismatch" | "chat_not_found" | "busy" | "internal";
export type ChatContext = { screen: "flow" | "topics" | "consumers" | "messages" | "settings"; topic?: string; group?: string; partition?: number };
/** One dropdown the agent offers: `model` or `effort`, with the agent's own option values. */
export type ChatSelector = { category: "model" | "effort"; id: string; current: string; options: { value: string; name: string }[] };
export type ChatEvent =
  | { kind: "status"; state: "starting" | "ready" | "busy" | "idle" }
  | { kind: "config"; selectors: ChatSelector[] }
  | { kind: "delta"; text: string }
  | { kind: "tool"; id: string; name: string; state: "running" | "done" | "failed" }
  | { kind: "done"; stopReason: "end_turn" | "cancelled" }
  | { kind: "error"; code: ChatErrorCode; message: string }
  | { kind: "ended"; reason: "user" | "cluster_switch" | "disconnect" | "exit" | "crashed" | "cancel_timeout" };
export type ChatEventMsg = { chatId: string } & ChatEvent;
export const chatStart = (cluster: string, agent: "claude" | "codex", command: string, offsetAtTime: boolean) =>
  invoke<{ chatId: string }>("chat_start", { cluster, agent, command, offsetAtTime });
/** Start the agent now so its model and effort lists arrive as a `config` event; `model` and `effort` are the saved choices ("" = default). */
export const chatPrepare = (chatId: string, model: string, effort: string) => invoke<void>("chat_prepare", { chatId, model: model || null, effort: effort || null });
export const chatSetConfig = (chatId: string, category: ChatSelector["category"], value: string) => invoke<void>("chat_set_config", { chatId, category, value });
export const chatSend = (chatId: string, text: string, context: ChatContext) => invoke<void>("chat_send", { chatId, text, context });
export const chatCancel = (chatId: string) => invoke<void>("chat_cancel", { chatId });
export const chatPayloads = (chatId: string, on: boolean) => invoke<void>("chat_payloads", { chatId, on });
export const chatEnd = (chatId: string) => invoke<void>("chat_end", { chatId });
export const onChatEvent = (cb: (e: ChatEventMsg) => void): Promise<UnlistenFn> => listen<ChatEventMsg>("chat-event", (e) => cb(e.payload));

// ---- seek and partition search (read-only: no write()) ----
export type SearchStop = "finished" | "matchCap" | "scanCap" | "budget" | "cancelled" | "failed";
export type SearchEvent =
  | { type: "matches"; rows: Row[] }
  | { type: "progress"; scanned: number; matches: number }
  | { type: "done"; reason: SearchStop; next: number | null };
export type SearchEnvelope = { jobId: string } & SearchEvent;
/** First offset at or after the time; null when no message is that new. */
export const seekTime = (topic: string, partition: number, tsMs: number) => invoke<number | null>("seek_time", { topic, partition, tsMs });
/** Newest-first scan of one partition; resolves to the job id. `before` resumes below an offset. */
export const searchStart = (topic: string, partition: number, query: string, keyAs: KeyAs = "text", before?: number) =>
  invoke<string>("search_start", { topic, partition, query, ...(keyAs !== "text" ? { keyAs } : {}), ...(before != null ? { before } : {}) });
export const searchCancel = (jobId: string) => invoke<void>("search_cancel", { jobId });
export const onSearchEvent = (cb: (e: SearchEnvelope) => void): Promise<UnlistenFn> => listen<SearchEnvelope>("search-event", (e) => cb(e.payload));
