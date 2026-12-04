import { useState } from "react";
import * as api from "./api";
import type { ClusterInfo } from "./api";
import Connect from "./screens/Connect";
import Main from "./screens/Main";

export default function App() {
  const [connected, setConnected] = useState<ClusterInfo | null>(null);
  if (!connected) return <Connect onConnected={setConnected} />;
  return (
    <Main
      info={connected}
      onDisconnect={() => {
        api.disconnect().catch(() => {});
        setConnected(null);
      }}
    />
  );
}
