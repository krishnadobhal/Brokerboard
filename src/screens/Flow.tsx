import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import type { ClusterInfo, Snapshot } from "../lib/api";
import { getSettings, setSettings, useSettings } from "../lib/settings";
import { SettingsButton } from "./Settings";
import ClusterSwitch, { type SwitchProps } from "../components/ClusterSwitch";
import { barPct, curvePath, edges as buildEdges, filterSnapshot, fmt, fmtRate, isConnectionLost, level } from "../utils/flow";
import { t, useLocale } from "../lib/i18n";
import LagPanel from "../components/LagPanel";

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
const CARD = "[transition:opacity_0.2s,border-color_0.2s] px-[16px] py-[14px] bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)] hover:[border-color:var(--card-hover)]";
const EDGE = "fill-none [stroke:var(--c)] [stroke-linecap:round] [transition:stroke-opacity_0.2s]";
const LEVEL_TEXT = { ok: "text-ok", warn: "text-warn", bad: "text-bad" } as const;

export default function Flow({ info, onDisconnect, onOpenPartition, onSnapshot, onSwitched, onAddCluster }: Props & SwitchProps) {
  useLocale();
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
    `card ${kind}${hover && !connected(kind, id) ? " dim [opacity:0.35]" : ""} ${CARD}`;
  const hoverProps = (kind: "topic" | "group", id: string) => ({
    "data-kind": kind,
    "data-id": id,
    onMouseEnter: () => setHover({ kind, id }),
    onMouseLeave: () => setHover(null),
  });
  const edgeClass = (e: (typeof edges)[number]) => {
    const on = hover && (hover.kind === "topic" ? hover.id === e.topic : hover.id === e.group);
    const opacity = !hover ? "[stroke-opacity:0.55]" : on ? "[stroke-opacity:1]" : "[stroke-opacity:0.12]";
    return `edge ${e.level}${hover ? (on ? " on" : " dim") : ""} ${EDGE} ${opacity}`;
  };

  return (
    <>
      <header className="top flex items-center gap-[16px] py-[14px] px-[28px] [border-bottom:var(--bar-border)]">
        <ClusterSwitch info={info} onSwitched={onSwitched} onAddCluster={onAddCluster} />
        <input
          className="search w-[220px] px-[12px] py-[6px] rounded-pill [border:var(--pill-border)] bg-panel text-text [font:inherit] placeholder:text-muted focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2"
          type="search"
          spellCheck={false}
          placeholder={t("flow.searchPlaceholder")}
          aria-label={t("flow.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="toggle inline-flex items-center gap-[6px] text-muted text-base">
          <input type="checkbox" className="cb" checked={hideInternal} onChange={(e) => setSettings({ hideInternal: e.target.checked })} />
          {t("flow.hideInternal")}
        </label>
        {pollSec ? (
          <span className="pill live inline-flex items-center gap-[8px] px-[12px] py-[5px] rounded-pill [border:var(--pill-border)] bg-panel text-muted text-base !ml-auto">
            <i className="inline-block w-[8px] h-[8px] rounded-[50%] bg-ok animate-[pulse_2s_ease-out_infinite] motion-reduce:animate-none" />
            {t("flow.liveEvery", { sec: pollSec })}
          </span>
        ) : (
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setTick((n) => n + 1)}>
            {t("common.refresh")}
          </button>
        )}
        <SettingsButton />
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={onDisconnect}>
          {t("common.disconnect")}
        </button>
      </header>
      {error && (
        <div className="banner py-[8px] px-[28px] text-base [overflow-wrap:anywhere] text-bad [background:color-mix(in_srgb,var(--bad)_10%,var(--bg))] [border-bottom:1px_solid_color-mix(in_srgb,var(--bad)_30%,transparent)]" role="alert">
          {isConnectionLost(error) ? t("flow.connLost", { error }) : error}
        </div>
      )}
      <div className="heads grid grid-cols-[380px_1fr_340px] pt-[18px] px-[28px] [font:var(--label-font)] text-muted">
        <span>{t("flow.legendTopics")}</span>
        <span />
        <span className="col-start-3">{t("flow.legendGroups")}</span>
      </div>
      <main className="stage relative min-h-[620px] grid grid-cols-[380px_1fr_340px] pt-[14px] px-[28px] pb-[20px] items-center" ref={stage}>
        <section className="col flex flex-col gap-[18px] relative z-[1]">
          {!snap && !error && [0, 1, 2, 3].map((i) => <span key={i} className="sk block rounded-[8px] [background:linear-gradient(90deg,var(--track)_25%,var(--chip)_50%,var(--track)_75%)_0_0_/_200%_100%] animate-[sk_1.4s_linear_infinite]" style={{ height: 96, borderRadius: "var(--radius)" }} />)}
          {view?.topics.map((topic) => {
            const max = Math.max(...topic.partitions.map((p) => p.high));
            const open = expanded.has(topic.name);
            const mounted = open || closing.has(topic.name);
            const row = (p: (typeof topic.partitions)[number]) => (
              <li key={p.id} className="grid grid-cols-[26px_1fr_66px] items-center gap-[10px] text-xs cursor-pointer group/row" onClick={() => onOpenPartition(topic.name, p.id)}>
                <span className="pid font-mono tabular-nums text-muted group-hover/row:text-text">{t("flow.partitionShort", { id: p.id })}</span>
                <span className="bar block h-[4px] bg-track rounded-[99px] overflow-hidden">
                  <i className="block h-full bg-text rounded-[99px]" style={{ width: `${barPct(p.high, max)}%` }} />
                </span>
                <span className="off text-right font-mono tabular-nums">{fmt(p.high)}</span>
              </li>
            );
            return (
              <article key={topic.name} className={cardClass("topic", topic.name)} {...hoverProps("topic", topic.name)}>
                <header className="flex items-baseline justify-between gap-[10px]">
                  <h3>{topic.name}</h3>
                  <span className="rate font-mono tabular-nums text-muted text-xs">
                    <b className="text-text text-lg font-normal">{fmtRate(topic.rate)}</b> {t("flow.msgPerSec")}
                  </span>
                </header>
                <ul className="parts list-none p-0 grid gap-[7px] !mt-[10px]">
                  {topic.partitions.slice(0, PREVIEW).map(row)}
                </ul>
                {mounted && (
                  <div className={open ? "extra grid grid-rows-[1fr] animate-[extra-open_220ms_ease-out]" : "extra closing grid grid-rows-[0fr] animate-[extra-close_220ms_ease-in]"}>
                    <ul className="parts list-none p-0 grid gap-[7px] min-h-0 overflow-hidden pt-[7px]">{topic.partitions.slice(PREVIEW).map(row)}</ul>
                  </div>
                )}
                {topic.partitions.length > PREVIEW && (
                  <button className="more block w-[calc(100%+32px)] ![margin:12px_-16px_-14px] py-[8px] px-0 [background:none] border-b-0 border-l-0 border-r-0 [border-top:var(--card-border)] rounded-[0_0_var(--radius)_var(--radius)] text-muted font-ui font-medium text-xs leading-[normal] cursor-pointer [transition:background_0.15s,color_0.15s] hover:bg-track hover:text-text focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-[-2px]" onClick={() => toggle(topic.name)}>
                    {open ? t("flow.showFewer") : t("flow.showAll", { n: topic.partitions.length })}
                  </button>
                )}
              </article>
            );
          })}
        </section>
        <svg className="edges absolute inset-0 w-full h-full pointer-events-none overflow-visible" viewBox={`0 0 ${geo.w} ${geo.h}`} aria-hidden="true">
          {edges.map((e) => (
            <path key={key(e.topic, e.group)} className={edgeClass(e)} d={geo.d[key(e.topic, e.group)] ?? ""} strokeWidth={e.width.toFixed(1)} />
          ))}
        </svg>
        <section className="col groups flex flex-col gap-[18px] relative z-[1] col-start-3">
          {!snap && !error && [0, 1, 2].map((i) => <span key={i} className="sk block rounded-[8px] [background:linear-gradient(90deg,var(--track)_25%,var(--chip)_50%,var(--track)_75%)_0_0_/_200%_100%] animate-[sk_1.4s_linear_infinite]" style={{ height: 120, borderRadius: "var(--radius)" }} />)}
          {view?.groups.map((g) => {
            const total = Object.values(g.lag).reduce((a, b) => a + b, 0);
            const totalLevel = level(total, lagT);
            return (
              <article key={g.id} className={cardClass("group", g.id)} {...hoverProps("group", g.id)}>
                <header className="flex items-baseline justify-between gap-[10px]">
                  <h3>{g.id}</h3>
                  <span className={`state ${g.state} text-2xs px-[9px] py-[2px] rounded-[99px] font-semibold whitespace-nowrap ${g.state === "Empty" ? "bg-chip-off text-muted" : "bg-chip text-chip-text"}`}>{g.state}</span>
                </header>
                <p className="meta text-muted text-sm !mt-[3px]">
                  {t(g.members === 1 ? "flow.memberOne" : "flow.memberOther", { n: g.members })} · <b className={`${totalLevel} ${LEVEL_TEXT[totalLevel]} font-mono tabular-nums`}>{fmt(total)}</b> {t("flow.behind")}
                </p>
                <ul className="lags list-none p-0 grid gap-[5px] text-base !mt-[10px]">
                  {Object.entries(g.lag).map(([topic, lag]) => (
                    <li key={topic} className={`${level(lag, lagT)} grid grid-cols-[10px_1fr_auto] gap-[9px] items-center`}>
                      <span className="dot w-[8px] h-[8px] rounded-[50%] [background:var(--c)]" />
                      <span className="t text-muted">{topic}</span>
                      <b className="[color:var(--c)] font-normal font-mono tabular-nums">{fmt(lag)}</b>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </section>
      </main>
      {!snap && !error && <p className="sr-only absolute w-[1px] h-[1px] overflow-hidden [clip-path:inset(50%)] whitespace-nowrap" role="status">{t("flow.loading")}</p>}
      {snap && !snap.topics.length && <p className="empty loading px-[28px] text-muted">{t("flow.noTopics")}</p>}
      {snap && snap.topics.length > 0 && !view!.topics.length && !view!.groups.length && (
        <p className="empty loading px-[28px] text-muted">{t("flow.noMatch")}</p>
      )}
      {snap && <LagPanel snap={snap} />}
      <footer className="legend flex gap-[22px] px-[28px] pb-[18px] text-muted text-sm">
        <span className="ok inline-flex items-center gap-[8px]"><i className="inline-block w-[9px] h-[9px] rounded-[50%] [background:var(--c)]" />{t("flow.caughtUp")}</span>
        <span className="warn inline-flex items-center gap-[8px]"><i className="inline-block w-[9px] h-[9px] rounded-[50%] [background:var(--c)]" />{t("flow.behind")}</span>
        <span className="bad inline-flex items-center gap-[8px] !text-muted"><i className="inline-block w-[9px] h-[9px] rounded-[50%] [background:var(--c)]" />{t("flow.backedUp")}</span>
        <span className="inline-flex items-center gap-[8px]">{t("flow.legendHint")}</span>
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
