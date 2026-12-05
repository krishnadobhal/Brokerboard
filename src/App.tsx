import { useState } from "react";
import * as api from "./api";
import type { ClusterInfo, Snapshot } from "./api";
import Connect from "./screens/Connect";
import Flow from "./screens/Flow";
import Messages from "./screens/Messages";

export default function App() {
  const [connected, setConnected] = useState<ClusterInfo | null>(null);
  const [open, setOpen] = useState<{ topic: string; partition: number } | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  if (!connected) return <Connect onConnected={setConnected} />;
  // Flow stays mounted (hidden) so its 2 s poll keeps feeding the messages page and hover state survives Back.
  return (
    <>
      <div hidden={!!open}>
        <Flow
          info={connected}
          onDisconnect={() => {
            api.disconnect().catch(() => {});
            setConnected(null);
            setOpen(null);
            setSnap(null);
          }}
          onSnapshot={setSnap}
          onOpenPartition={(topic, partition) => setOpen({ topic, partition })}
        />
      </div>
      {open && (
        <Messages
          key={open.topic}
          info={connected}
          topic={open.topic}
          partition={open.partition}
          snap={snap}
          onBack={() => setOpen(null)}
          onPartition={(partition) => setOpen({ ...open, partition })}
        />
      )}
    </>
  );
}
