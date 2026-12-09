// App-wide Allow writes switch. The source of truth is the backend store (the Rust `produce` and
// `delete_group` refuse when it is off); this is the cached copy the UI and `write()` read. Unknown = off.
import { useSyncExternalStore } from "react";

let on = false;
const subs = new Set<() => void>();

export const getAllowWritesCache = () => on;
export const setAllowWritesCache = (v: boolean) => {
  if (v === on) return;
  on = v;
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
export const useAllowWrites = () => useSyncExternalStore(subscribe, getAllowWritesCache);
