import { useState } from "react";
import * as api from "./api";
import type { ClusterInfo } from "./api";
import Connect from "./screens/Connect";
import Flow from "./screens/Flow";

export default function App() {
  const [connected, setConnected] = useState<ClusterInfo | null>(null);
  const [open, setOpen] = useState<{ topic: string; partition: number } | null>(null);
  if (!connected) return <Connect onConnected={setConnected} />;
  // Phase 4 replaces this stub with the messages page. Flow stays mounted (hidden) so polling and hover state survive Back.
  return (
    <>
      <div hidden={!!open}>
        <Flow
          info={connected}
          onDisconnect={() => {
            api.disconnect().catch(() => {});
            setConnected(null);
            setOpen(null);
          }}
          onOpenPartition={(topic, partition) => setOpen({ topic, partition })}
        />
      </div>
      {open && (
        <main className="placeholder">
          <button className="btn" onClick={() => setOpen(null)}>
            Back
          </button>
          <p>
            messages for {open.topic}/P{open.partition}
          </p>
        </main>
      )}
    </>
  );
}
