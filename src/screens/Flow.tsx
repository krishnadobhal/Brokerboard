import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../api";
import type { ClusterInfo, Snapshot } from "../api";
import { getSettings, setSettings, useSettings } from "../settings";
import { SettingsButton } from "./Settings";
import ClusterSwitch, { type SwitchProps } from "../ClusterSwitch";
import { barPct, curvePath, edges as buildEdges, filterSnapshot, fmt, fmtRate, isConnectionLost, level } from "../flow";

interface Props {
  info: ClusterInfo;
  onDisconnect: () => void;
  onOpenPartition: (topic: string, partition: number) => void;
  /** called with every polled snapshot, so other screens can reuse it instead of polling again */
  onSnapshot?: (s: Snapshot) => void;
}
type Hover = { kind: "topic" | "group"; id: string } | null;

const ANIM_MS = 220; // keep in sync with .extra in base.css
const PREVIEW = 5; // partitions shown per topic until "Show all"

export default function Flow({ info, onDisconnect, onOpenPartition, onSnapshot, onSwitched, onAddCluster }: Props & SwitchProps) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const st = useSettings();
  const { hideInternal, pollSec } = st;
  const lagT = { warn: st.lagWarn, bad: st.lagBad };
  const [tick, setTick] = useState(0); // bumped by Refresh when polling is off
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [closing, setClosing] = useState<Set<string>>(new Set()); // collapsed but still mounted while the close animation runs
  const [hover, setHover] = useState<Hover>(null);
  const [geo, setGeo] = useState<{ w: number; h: number; d: Record<string, string> }>({ w: 0, h: 0, d: {} });
  const stage = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    const poll = () =>
      api.snapshot(hideInternal).then(
        (s) => alive && (setSnap(s), onSnapshot?.(s), setError("")),
        (e) => alive && setError(String(e)),
      );
    poll();
    const timer = pollSec ? setInterval(poll, pollSec * 1000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [hideInternal, pollSec, tick]);

  const view = snap && filterSnapshot(snap, query);
  const edges = view ? buildEdges(view, lagT) : [];
  const key = (topic: string, group: string) => `${topic}\n${group}`;

  // Measure card edges relative to the stage; redo on data change and when the stage resizes.
  const measure = () => {
    const el = stage.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const rects = new Map<string, DOMRect>();
    el.querySelectorAll<HTMLElement>(".card").forEach((c) => rects.set(`${c.dataset.kind}:${c.dataset.id}`, c.getBoundingClientRect()));
    const count = (f: (e: (typeof edges)[number]) => string) => {
      const n: Record<string, number> = {};
      edges.forEach((e) => (n[f(e)] = (n[f(e)] ?? 0) + 1));
      return n;
    };
    const fromN = count((e) => e.topic), toN = count((e) => e.group);
    const fromI: Record<string, number> = {}, toI: Record<string, number> = {};
    const d: Record<string, string> = {};
    for (const e of edges) {
      const a = rects.get(`topic:${e.topic}`), b = rects.get(`group:${e.group}`);
      if (!a || !b) continue;
      fromI[e.topic] = (fromI[e.topic] ?? 0) + 1;
      toI[e.group] = (toI[e.group] ?? 0) + 1;
      const y1 = a.top - box.top + (a.height * fromI[e.topic]) / (fromN[e.topic] + 1);
      const y2 = b.top - box.top + (b.height * toI[e.group]) / (toN[e.group] + 1);
      d[key(e.topic, e.group)] = curvePath(a.right - box.left, y1, b.left - box.left, y2);
    }
    setGeo({ w: box.width, h: box.height, d });
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;

  useLayoutEffect(measure, [snap, query, expanded, closing]);
  // Card height changes while the rows animate, so keep the curves glued to the cards for the duration.
  useEffect(() => {
    let id = 0;
    const end = performance.now() + ANIM_MS + 50;
    const frame = () => {
      measureRef.current();
      if (performance.now() < end) id = requestAnimationFrame(frame);
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [expanded]);
  const toggle = (name: string) => {
    const flip = (cur: Set<string>, on: boolean) => {
      const n = new Set(cur);
      on ? n.add(name) : n.delete(name);
      return n;
    };
    if (expanded.has(name) && !getSettings().animations) setExpanded((c) => flip(c, false));
    else if (expanded.has(name)) {
      setExpanded((c) => flip(c, false));
      setClosing((c) => flip(c, true));
      setTimeout(() => setClosing((c) => flip(c, false)), ANIM_MS);
    } else {
      setClosing((c) => flip(c, false));
      setExpanded((c) => flip(c, true));
    }
  };
  useEffect(() => {
    const el = stage.current;
    const run = () => measureRef.current();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(run);
    ro?.observe(el!);
    document.fonts?.ready.then(run);
    return () => ro?.disconnect();
  }, []);

  const connected = (kind: "topic" | "group", id: string) =>
    hover !== null && (hover.kind === kind ? hover.id === id : edges.some((e) => (kind === "topic" ? e.topic === id && e.group === hover.id : e.group === id && e.topic === hover.id)));
  const cardClass = (kind: "topic" | "group", id: string) =>
    `card ${kind}${hover && !connected(kind, id) ? " dim" : ""}`;
  const hoverProps = (kind: "topic" | "group", id: string) => ({
    "data-kind": kind,
    "data-id": id,
    onMouseEnter: () => setHover({ kind, id }),
    onMouseLeave: () => setHover(null),
  });
  const edgeClass = (e: (typeof edges)[number]) => {
    const on = hover && (hover.kind === "topic" ? hover.id === e.topic : hover.id === e.group);
    return `edge ${e.level}${hover ? (on ? " on" : " dim") : ""}`;
  };

  return (
    <>
      <header className="top">
        <div className="brand">
          <Mark />
          Kafka Visualizer
        </div>
        <ClusterSwitch info={info} onSwitched={onSwitched} onAddCluster={onAddCluster} />
        <input
          className="search"
          type="search"
          spellCheck={false}
          placeholder="Search topics and groups"
          aria-label="Search topics and groups"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="toggle">
          <input type="checkbox" checked={hideInternal} onChange={(e) => setSettings({ hideInternal: e.target.checked })} />
          Hide internal topics
        </label>
        {pollSec ? (
          <span className="pill live">
            <i />
            Live · every {pollSec}s
          </span>
        ) : (
          <button className="btn" onClick={() => setTick((n) => n + 1)}>
            Refresh
          </button>
        )}
        <SettingsButton />
        <button className="btn" onClick={onDisconnect}>
          Disconnect
        </button>
      </header>
      {error && (
        <div className="banner" role="alert">
          {isConnectionLost(error) ? `Connection lost, retrying… (${error})` : error}
        </div>
      )}
      <div className="heads">
        <span>Topics · write rate · partition offsets</span>
        <span />
        <span>Consumer groups · lag</span>
      </div>
      <main className="stage" ref={stage}>
        <section className="col">
          {!snap && !error && [0, 1, 2, 3].map((i) => <span key={i} className="sk" style={{ height: 96, borderRadius: "var(--radius)" }} />)}
          {view?.topics.map((t) => {
            const max = Math.max(...t.partitions.map((p) => p.high));
            const open = expanded.has(t.name);
            const mounted = open || closing.has(t.name);
            const row = (p: (typeof t.partitions)[number]) => (
              <li key={p.id} onClick={() => onOpenPartition(t.name, p.id)}>
                <span className="pid">P{p.id}</span>
                <span className="bar">
                  <i style={{ width: `${barPct(p.high, max)}%` }} />
                </span>
                <span className="off">{fmt(p.high)}</span>
              </li>
            );
            return (
              <article key={t.name} className={cardClass("topic", t.name)} {...hoverProps("topic", t.name)}>
                <header>
                  <h3>{t.name}</h3>
                  <span className="rate">
                    <b>{fmtRate(t.rate)}</b> msg/s
                  </span>
                </header>
                <ul className="parts">
                  {t.partitions.slice(0, PREVIEW).map(row)}
                </ul>
                {mounted && (
                  <div className={`extra${open ? "" : " closing"}`}>
                    <ul className="parts">{t.partitions.slice(PREVIEW).map(row)}</ul>
                  </div>
                )}
                {t.partitions.length > PREVIEW && (
                  <button className="more" onClick={() => toggle(t.name)}>
                    {open ? "Show fewer" : `Show all ${t.partitions.length} partitions`}
                  </button>
                )}
              </article>
            );
          })}
        </section>
        <svg className="edges" viewBox={`0 0 ${geo.w} ${geo.h}`} aria-hidden="true">
          {edges.map((e) => (
            <path key={key(e.topic, e.group)} className={edgeClass(e)} d={geo.d[key(e.topic, e.group)] ?? ""} strokeWidth={e.width.toFixed(1)} />
          ))}
        </svg>
        <section className="col groups">
          {!snap && !error && [0, 1, 2].map((i) => <span key={i} className="sk" style={{ height: 120, borderRadius: "var(--radius)" }} />)}
          {view?.groups.map((g) => {
            const total = Object.values(g.lag).reduce((a, b) => a + b, 0);
            return (
              <article key={g.id} className={cardClass("group", g.id)} {...hoverProps("group", g.id)}>
                <header>
                  <h3>{g.id}</h3>
                  <span className={`state ${g.state}`}>{g.state}</span>
                </header>
                <p className="meta">
                  {g.members} member{g.members === 1 ? "" : "s"} · <b className={level(total, lagT)}>{fmt(total)}</b> behind
                </p>
                <ul className="lags">
                  {Object.entries(g.lag).map(([topic, lag]) => (
                    <li key={topic} className={level(lag, lagT)}>
                      <span className="dot" />
                      <span className="t">{topic}</span>
                      <b>{fmt(lag)}</b>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </section>
      </main>
      {!snap && !error && <p className="sr-only" role="status">Loading cluster…</p>}
      {snap && !snap.topics.length && <p className="empty loading">No topics in this cluster</p>}
      {snap && snap.topics.length > 0 && !view!.topics.length && !view!.groups.length && (
        <p className="empty loading">No topics or groups match</p>
      )}
      <footer className="legend">
        <span className="ok"><i />caught up</span>
        <span className="warn"><i />behind</span>
        <span className="bad"><i />backed up</span>
        <span>line thickness = write rate · click a partition to read its messages</span>
      </footer>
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
