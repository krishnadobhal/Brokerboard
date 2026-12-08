import { useState } from "react";

export type Screen = { kind: "messages"; topic: string; partition: number; at?: number }; // `at`: bookmark offset to open, never persisted

/** History stack for the screens above the Flow/Cluster/Topics view: Back pops it, so it retraces every step. */
export function useNav() {
  const [stack, setStack] = useState<Screen[]>([]);
  return {
    screen: stack.at(-1) ?? null,
    push: (s: Screen) => setStack((st) => [...st, s]),
    replace: (s: Screen) => setStack((st) => [...st.slice(0, -1), s]), // partition tabs: no new history entry
    back: () => setStack((st) => st.slice(0, -1)),
    reset: (s?: Screen) => setStack(s ? [s] : []), // entering from Flow/Cluster/Sidebar starts a fresh history
  };
}
