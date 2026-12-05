import { useSyncExternalStore } from "react";

export interface Bookmark { id: string; name: string; topic: string; partition: number; offset: number }
export interface Query { id: string; name: string; filter: string }

const str = (v: unknown): v is string => typeof v === "string";
const nat = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";
const base = (v: Record<string, unknown>) => str(v.id) && str(v.name) && v.name.trim() !== "";

/** A persisted list in localStorage[key]: junk entries are dropped on load, like `sanitize` in settings.ts. */
function store<T extends { id: string; name: string }>(key: string, valid: (v: Record<string, unknown>) => boolean) {
  const load = (): T[] => {
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? "null");
      return Array.isArray(raw) ? raw.filter((v): v is T => rec(v) && base(v) && valid(v)) : [];
    } catch {
      return [];
    }
  };
  let list = load();
  const subs = new Set<() => void>();
  const commit = (next: T[]) => {
    list = next;
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {} // storage unavailable: still works for this session
    subs.forEach((f) => f());
  };
  const get = () => list;
  return {
    get,
    use: () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), get),
    add: (item: Omit<T, "id">) => {
      const id = crypto.randomUUID();
      commit([...list, { ...item, id } as T]);
      return id;
    },
    rename: (id: string, name: string) => name.trim() && commit(list.map((x) => (x.id === id ? { ...x, name: name.trim() } : x))),
    remove: (id: string) => commit(list.filter((x) => x.id !== id)),
    reload: () => ((list = load()), subs.forEach((f) => f())),
    reset: () => {
      try {
        localStorage.removeItem(key);
      } catch {}
      list = [];
      subs.forEach((f) => f());
    },
  };
}

export const bookmarks = store<Bookmark>("kv.bookmarks", (v) => str(v.topic) && nat(v.partition) && nat(v.offset));
export const queries = store<Query>("kv.queries", (v) => str(v.filter));
export const resetSaved = () => (bookmarks.reset(), queries.reset());
