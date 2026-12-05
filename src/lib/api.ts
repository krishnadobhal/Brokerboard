// Typed wrappers over the Tauri commands. Types mirror the Rust JSON (camelCase).
import { invoke } from "@tauri-apps/api/core";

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

export interface Partition {
  id: number;
  low: number;
  high: number;
  leader: number;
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
export interface Group {
  id: string;
  state: string;
  members: number;
  lag: Record<string, number>;
  partitions: GroupPartition[];
}
export interface Snapshot {
  cluster: string;
  brokers: number;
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
export const readMessages = (topic: string, partition: number, from: number, limit: number) =>
  invoke<MessagePage>("read_messages", { topic, partition, from, limit });
/** The one write. `key` null = keyless. */
export const produce = (topic: string, partition: number | null, key: string | null, headers: [string, string][], payload: string) =>
  invoke<{ partition: number; offset: number }>("produce", { topic, partition, key, headers, payload });
