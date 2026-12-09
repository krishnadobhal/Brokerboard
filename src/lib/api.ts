// Typed wrappers over the Tauri commands. Types mirror the Rust JSON (camelCase).
import { invoke } from "@tauri-apps/api/core";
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
