import { useEffect, useState } from "react";
import * as api from "../api";
import type { ClusterInfo, Snapshot } from "../api";

// Placeholder: phase 3 replaces this with the flow diagram.
export default function Main({ info, onDisconnect }: { info: ClusterInfo; onDisconnect: () => void }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api.snapshot(false).then(setSnap, (e) => setError(String(e)));
  }, []);

  return (
    <>
      <header className="top">
        <div className="brand">
          <Mark />
          Kafka Visualizer
        </div>
        <span className="pill">
          cluster <b>{info.cluster}</b> · {info.brokers} brokers
        </span>
        <button className="btn live" onClick={onDisconnect}>
          Disconnect
        </button>
      </header>
      <main className="placeholder">
        {error ? <p className="error" role="alert">{error}</p> : snap ? <p>{snap.topics.length} topics · {snap.groups.length} groups</p> : <p className="empty">Loading…</p>}
        <p className="empty">The flow diagram arrives in the next phase.</p>
      </main>
    </>
  );
}

export function Mark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <circle cx="5" cy="12" r="2" />
      <circle cx="19" cy="6" r="2" />
      <circle cx="19" cy="18" r="2" />
      <path d="M7 12h4c2 0 3-6 6-6M7 12h4c2 0 3 6 6 6" />
    </svg>
  );
}
