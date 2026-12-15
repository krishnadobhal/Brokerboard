import { useEffect, useRef, useState } from "react";
import * as api from "./lib/api";
import type { ChatContext, ClusterInfo, Snapshot } from "./lib/api";
import TitleBar from "./components/TitleBar";
import Connect from "./screens/Connect";
import Flow from "./screens/Flow";
import Cluster from "./screens/Cluster";
import Sidebar, { type View } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import Messages from "./screens/Messages";
import Topics from "./screens/Topics";
import Consumers from "./screens/Consumers";
import { useLagHistory } from "./lib/useLagHistory";
import { getSettings, useSettings } from "./lib/settings";
import Chat from "./screens/Chat";
import { t, useLocale } from "./lib/i18n";
import { toastError } from "./lib/toast";
import { useNav } from "./lib/nav";

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
type Open = { topic: string; partition: number };
const lastOpen = (): Open | null => {
  try { const v = JSON.parse(ls.get("kv.last") ?? "null"); return typeof v?.topic === "string" && Number.isInteger(v.partition) ? v : null; } catch { return null; }
};

export default function App() {
  useLocale();
  const [connected, setConnected] = useState<ClusterInfo | null>(null);
  const nav = useNav();
  const { assistantEnabled } = useSettings();
  const open = nav.screen;
  const [view, setView] = useState<View>("flow");
  const [picked, setPicked] = useState<string | null>(null); // topic chosen in the Topics view, survives a trip to Messages
  const [pickedGroup, setPickedGroup] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState<{ cluster: string; ctx: ChatContext } | null>(null); // the screen Chat was opened from (and its cluster); its context stays while Chat shows
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const hist = useLagHistory(snap);
  const first = useRef(true);
  const live = useRef<string | null>(null); // cluster on screen now; a reload started earlier must not overwrite it
  live.current = connected?.cluster ?? null;
  useEffect(() => void api.loadAllowWrites(), []);
  const here: ChatContext = open ? { screen: "messages", topic: open.topic, partition: open.partition } : view === "topics" ? { screen: "topics", topic: picked ?? undefined } : view === "consumers" ? { screen: "consumers", group: pickedGroup ?? undefined } : { screen: "flow" };
  const showChat = () => (view !== "chat" && setFrom({ cluster: connected?.cluster ?? "", ctx: here }), nav.reset(), setView("chat"));
  useEffect(() => { if (!assistantEnabled && view === "chat") setView("flow"); }, [assistantEnabled, view]); // Chat is gone: land on a screen that exists
  const openTopic = (topic: string) => (nav.reset(), setPicked(topic), setView("topics"));
  const openPartition = (topic: string, partition: number) => nav.reset({ kind: "messages", topic, partition });
  useEffect(() => {
    if (open && getSettings().rememberLast) ls.set("kv.last", JSON.stringify({ topic: open.topic, partition: open.partition }));
  }, [open?.topic, open?.partition]);
  const connect = (info: ClusterInfo) => {
    const last = getSettings().rememberLast ? lastOpen() : null;
    setConnected(info);
    nav.reset(last ? { kind: "messages", ...last } : undefined);
  };
  useEffect(() => {
    if (!first.current) return;
    first.current = false; // only at launch, never after Disconnect
    const { autoConnect: a, requestTimeoutSec: r, connectTimeoutSec: c } = getSettings();
    const id = a === "last" ? ls.get("kv.lastCluster") : a;
    if (id) api.connect(id, r, c).then(connect, (e) => toastError({ title: t("toast.autoConnectFailed"), description: String(e) }));
  }, []);
  const disconnect = () => {
    api.disconnect().catch((e) => toastError({ title: t("toast.disconnectFailed"), description: String(e) }));
    setConnected(null);
    nav.reset();
    setPicked(null);
    setPickedGroup(null);
    setSnap(null);
  };
  const switchProps = {
    onSwitched: (info: ClusterInfo) => (setSnap(null), nav.reset(), setPicked(null), setPickedGroup(null), setConnected(info)),
    onAddCluster: () => (setAdding(true), disconnect()),
  };
  if (!connected) return <><TitleBar /><Connect onConnected={(i) => (setAdding(false), connect(i))} startAdding={adding} /></>;
  // Flow stays mounted (hidden) so its 2 s poll keeps feeding the messages page and hover state survives Back.
  return (
    <>
      <TitleBar onAssistant={assistantEnabled ? showChat : undefined} />
      {assistantEnabled && (
        <Chat
          key={connected.cluster}
          cluster={connected.cluster}
          hidden={!!open || view !== "chat"}
          context={view === "chat" && from?.cluster === connected.cluster ? from.ctx : here}
          onLink={(l) => (l.kind === "topic" ? openTopic(l.name) : (nav.reset(), setPickedGroup(l.id), setView("consumers")))}
        />
      )}
      <Sidebar chat={assistantEnabled} view={view} onView={(v) => (v === "chat" ? showChat() : (nav.reset(), setView(v)))} />
      <div className="pl-[48px]">
      <TopBar info={connected} {...switchProps}>
      <div hidden={!!open || view !== "flow"}>
        <Flow
          key={connected.cluster}
          active={!open && view === "flow"}
          onDisconnect={() => (setAdding(false), disconnect())}
          onSnapshot={setSnap}
          onOpenPartition={openPartition}
          onOpenTopic={openTopic}
        />
      </div>
      {!open && view === "cluster" && snap && <Cluster snap={snap} onOpenPartition={openPartition} onOpenTopic={openTopic} />}
      {!open && view === "topics" && snap && <Topics snap={snap} selected={picked} onSelect={setPicked} onPartition={(partition) => picked && nav.push({ kind: "messages", topic: picked, partition })} onGroup={(id) => (nav.reset(), setPickedGroup(id), setView("consumers"))} />}
      {!open && view === "consumers" && snap && <Consumers snap={snap} hist={hist} selected={pickedGroup} onSelect={setPickedGroup} onReload={() => api.snapshot(getSettings().hideInternal).then((s) => s.cluster === live.current && setSnap(s), () => {})} onOpen={(topic, partition, committed) => nav.push({ kind: "messages", topic, partition, at: committed ?? undefined })} />}
      {open && (
        <Messages
          key={open.topic}
          info={connected}
          topic={open.topic}
          partition={open.partition}
          at={open.at}
          snap={snap}
          onBack={nav.back}
          onPartition={(partition) => nav.replace({ kind: "messages", topic: open.topic, partition })}
          onOpen={(o) => nav.push({ kind: "messages", ...o })}
        />
      )}
      </TopBar>
      </div>
    </>
  );
}
