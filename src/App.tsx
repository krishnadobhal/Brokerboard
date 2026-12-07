import { useEffect, useRef, useState } from "react";
import * as api from "./lib/api";
import type { ClusterInfo, Snapshot } from "./lib/api";
import TitleBar from "./components/TitleBar";
import Connect from "./screens/Connect";
import Flow from "./screens/Flow";
import Cluster from "./screens/Cluster";
import Sidebar, { type View } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import Messages from "./screens/Messages";
import { getSettings } from "./lib/settings";
import { useLocale } from "./lib/i18n";

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
type Open = { topic: string; partition: number; at?: number }; // `at`: bookmark offset to open, never persisted
const lastOpen = (): Open | null => {
  try { const v = JSON.parse(ls.get("kv.last") ?? "null"); return typeof v?.topic === "string" && Number.isInteger(v.partition) ? v : null; } catch { return null; }
};

export default function App() {
  useLocale();
  const [connected, setConnected] = useState<ClusterInfo | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [view, setView] = useState<View>("flow");
  const [adding, setAdding] = useState(false);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const first = useRef(true);
  const go = (o: Open | null) => (setOpen(o), o && getSettings().rememberLast && ls.set("kv.last", JSON.stringify({ topic: o.topic, partition: o.partition })));
  const connect = (info: ClusterInfo) => (setConnected(info), setOpen(getSettings().rememberLast ? lastOpen() : null));
  useEffect(() => {
    if (!first.current) return;
    first.current = false; // only at launch, never after Disconnect
    const { autoConnect: a, requestTimeoutSec: r, connectTimeoutSec: c } = getSettings();
    const id = a === "last" ? ls.get("kv.lastCluster") : a;
    if (id) api.connect(id, r, c).then(connect, () => {});
  }, []);
  const disconnect = () => {
    api.disconnect().catch(() => {});
    setConnected(null);
    setOpen(null);
    setSnap(null);
  };
  const switchProps = {
    onSwitched: (info: ClusterInfo) => (setSnap(null), setOpen(null), setConnected(info)),
    onAddCluster: () => (setAdding(true), disconnect()),
  };
  if (!connected) return <><TitleBar /><Connect onConnected={(i) => (setAdding(false), connect(i))} startAdding={adding} /></>;
  // Flow stays mounted (hidden) so its 2 s poll keeps feeding the messages page and hover state survives Back.
  return (
    <>
      <TitleBar />
      <Sidebar view={view} onView={(v) => (setOpen(null), setView(v))} />
      <div className="pl-[48px]">
      <TopBar info={connected} {...switchProps}>
      <div hidden={!!open || view !== "flow"}>
        <Flow
          key={connected.cluster}
          active={!open && view === "flow"}
          onDisconnect={() => (setAdding(false), disconnect())}
          onSnapshot={setSnap}
          onOpenPartition={(topic, partition) => go({ topic, partition })}
        />
      </div>
      {!open && view === "cluster" && snap && <Cluster snap={snap} onOpenPartition={(topic, partition) => go({ topic, partition })} />}
      {open && (
        <Messages
          key={open.topic}
          info={connected}
          topic={open.topic}
          partition={open.partition}
          at={open.at}
          snap={snap}
          onBack={() => go(null)}
          onPartition={(partition) => go({ topic: open.topic, partition })}
          onOpen={go}
        />
      )}
      </TopBar>
      </div>
    </>
  );
}
