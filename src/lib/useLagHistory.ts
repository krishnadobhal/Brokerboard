import { useState } from "react";
import type { Snapshot } from "./api";
import { appendLag, appendPartLag, type LagHistory } from "../utils/lag";

export interface LagHistories { groups: LagHistory; parts: LagHistory }
const EMPTY: LagHistories = { groups: {}, parts: {} };

/** Keeps per-group and per-partition lag samples from successive snapshots. Call it in App so history survives view changes. */
export function useLagHistory(snap: Snapshot | null): LagHistories {
  const [prev, setPrev] = useState<Snapshot | null>(null);
  const [hist, setHist] = useState(EMPTY);
  if (prev !== snap) {
    setPrev(snap);
    setHist((h) => (snap ? { groups: appendLag(h.groups, snap.groups), parts: appendPartLag(h.parts, snap.groups) } : EMPTY));
  }
  return hist;
}
