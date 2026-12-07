import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import * as api from "../lib/api";
import type { ClusterInfo, MessageRow, Row, Snapshot } from "../lib/api";
import { fmt, fmtRate } from "../utils/flow";
import { exportRows, gapText, groupsFor, fmtSize, fmtTime, isPending, keyText, layout, mergeTail, startFrom, toGo, valueText } from "../utils/messages";
import { useSettings, type Settings as S } from "../lib/settings";
import { t, useLocale } from "../lib/i18n";
import { SettingsButton } from "./Settings";
import ReplayDialog from "../components/ReplayDialog";
import ProduceDialog from "../components/ProduceDialog";
import SavedBar, { BookmarkToggle } from "./SavedBar";
import type { Bookmark } from "../utils/saved";
import ClusterSwitch, { type SwitchProps } from "../components/ClusterSwitch";

interface Props {
  info: ClusterInfo;
  topic: string;
  partition: number;
  /** latest snapshot from the Flow screen's poll */
  snap: Snapshot | null;
  onBack: () => void;
  onPartition: (p: number) => void;
  /** open this offset (selected, page starting there) once the partition is known */
  at?: number;
  /** a bookmark in another topic/partition was chosen: App switches the open partition */
  onOpen?: (o: { topic: string; partition: number; at: number }) => void;
}

const PREVIEW = 200;
const HIGHLIGHT_MAX = 50_000;

// Whole class strings per state (never fragments) so Tailwind sees every utility. Each row/dot/tab state is one literal.
const TAB_CLASS = {
  on: "tab px-[14px] py-[6px] [border:1px_solid_var(--accent)] rounded-pill bg-accent text-on-accent font-ui font-semibold text-base leading-[normal] cursor-pointer focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:outline-offset-2",
  off: "tab px-[14px] py-[6px] [border:var(--pill-border)] rounded-pill bg-panel text-muted font-ui font-semibold text-base leading-[normal] cursor-pointer focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:outline-offset-2",
};
// hover stays 7% accent; a selected row keeps 15% on hover too (old `.msg.on` came after `.msg:hover`)
const MSG_OFF = "msg grid grid-cols-[24px_84px_112px_104px_minmax(0,1fr)_54px_var(--gw,92px)] items-center gap-[12px] px-[16px] h-[40px] text-base cursor-pointer [border-bottom:1px_solid_color-mix(in_srgb,var(--muted)_14%,transparent)] hover:[background:color-mix(in_srgb,var(--accent)_7%,transparent)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:-outline-offset-2";
const MSG_ON = "msg grid grid-cols-[24px_84px_112px_104px_minmax(0,1fr)_54px_var(--gw,92px)] items-center gap-[12px] px-[16px] h-[40px] text-base cursor-pointer [border-bottom:1px_solid_color-mix(in_srgb,var(--muted)_14%,transparent)] [background:color-mix(in_srgb,var(--accent)_15%,transparent)] hover:[background:color-mix(in_srgb,var(--accent)_15%,transparent)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:-outline-offset-2";
const DOT_TODO = "w-[18px] h-[18px] rounded-[50%] grid place-items-center [font:700_var(--fs-3xs)_var(--ui)] [border:1.5px_solid_var(--warn)] text-warn";
const DOT_DONE = "done w-[18px] h-[18px] rounded-[50%] grid place-items-center [font:700_var(--fs-3xs)_var(--ui)] [border:1.5px_solid_var(--ok)] bg-ok text-bg";

function download(rows: Row[], format: S["exportFormat"], name: string) {
  const type = format === "json" ? "application/json" : "text/csv";
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([exportRows(rows, format)], { type })), download: `${name}.${format}` });
  a.click();
  URL.revokeObjectURL(a.href);
}

const lastEnd = (rows: Row[]) => {
  const r = rows[rows.length - 1];
  return r.type === "gap" ? r.to : r.offset;
};

export default function Messages({ info, topic, partition, snap, onBack, onPartition, at, onOpen, onSwitched, onAddCluster }: Props & SwitchProps) {
  useLocale();
  const st = useSettings();
  const stRef = useRef(st);
  stRef.current = st;
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [goto, setGoto] = useState("");
  const [tail, setTail] = useState(false);
  const [producing, setProducing] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const lastChecked = useRef<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  const topicInfo = snap?.topics.find((t) => t.name === topic);
  const part = topicInfo?.partitions.find((p) => p.id === partition);
  const partRef = useRef(part);
  partRef.current = part;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const hover = useRef(false);
  const busy = useRef(false);
  const seq = useRef(0); // bumped on every (re)load so stale replies are dropped
  const nextFrom = useRef(0); // where tail continues when no rows are loaded
  const stick = useRef(true); // keep the newest rows in view
  const box = useRef<HTMLDivElement>(null);

  const load = (from: number, toBottom: boolean) => {
    const mine = ++seq.current;
    nextFrom.current = from;
    stick.current = toBottom;
    api.readMessages(topic, partition, from, stRef.current.pageSize, filterRef.current, stRef.current.keyAs).then(
      (p) => {
        if (mine !== seq.current) return;
        setRows(p.rows);
        setError("");
        if (!toBottom && box.current) box.current.scrollTop = 0;
      },
      (e) => mine === seq.current && setError(String(e)),
    );
  };

  // Default page: the latest 200. Waits for the first snapshot that knows this partition; later polls do not reload.
  const known = !!part;
  useEffect(() => {
    const p = partRef.current;
    if (!p) return;
    setRows([]);
    setSelected(at ?? null);
    setChecked(new Set());
    if (at === undefined) load(startFrom(p, st.startAt, st.startN, st.pageSize), true);
    else load(Math.max(at, p.low), false);
    return () => void seq.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic, partition, known]);

  // Re-query the backend when the filter or key decoding changes (debounced); reloads the page around the first loaded row.
  const firstFilter = useRef(true);
  useEffect(() => {
    if (firstFilter.current) return void (firstFilter.current = false);
    const p = partRef.current;
    if (!p) return;
    const timer = setTimeout(() => load(Math.max(p.low, startFrom(p, st.startAt, st.startN, st.pageSize)), true), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, st.keyAs]);

  // Live tail: every second read what follows the last loaded offset. Shows at most TAIL_CAP new rows per tick.
  useEffect(() => {
    if (!tail) return;
    const timer = setInterval(() => {
      // Hover only pauses once you have scrolled away from the bottom; while pinned, new rows should keep arriving.
      if ((hover.current && !stick.current) || busy.current) return;
      const next = rowsRef.current.length ? lastEnd(rowsRef.current) + 1 : nextFrom.current;
      const p = partRef.current;
      // Further behind than a tick can read: jump to the latest page instead of replaying old rows at TAIL_CAP per second.
      if (p && stick.current && p.high - next > stRef.current.tailRows) {
        load(Math.max(p.low, p.high - stRef.current.pageSize), true);
        return;
      }
      const mine = seq.current;
      busy.current = true;
      api
        .readMessages(topic, partition, next, stRef.current.tailRows, filterRef.current, stRef.current.keyAs)
        .then(
          (p) => {
            if (mine !== seq.current) return;
            setRows((r) => mergeTail(r, p.rows, { max: stRef.current.maxRows, cap: stRef.current.tailRows }));
            setError("");
          },
          (e) => mine === seq.current && setError(String(e)),
        )
        .finally(() => (busy.current = false));
    }, st.tailMs);
    return () => clearInterval(timer);
  }, [tail, topic, partition, st.tailMs]);

  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [rows]);

  const submitGoto = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(goto.replace(/[,_\s]/g, ""));
    if (goto.trim() === "" || !Number.isInteger(n) || n < 0) return;
    load(Math.max(n, part?.low ?? 0), false);
    setSelected(null);
  };

  const openBookmark = (b: Bookmark) => {
    if (b.topic !== topic || b.partition !== partition) return onOpen?.({ topic: b.topic, partition: b.partition, at: b.offset });
    load(Math.max(b.offset, part?.low ?? 0), false);
    setSelected(b.offset);
  };

  const groups = groupsFor(snap, topic, partition);
  const shown = rows; // already filtered by the backend
  const items = layout(shown, groups);
  const sel = rows.find((r): r is MessageRow => r.type === "message" && r.offset === selected) ?? null;
  const toReplay = checked.size ? rows.filter((r): r is MessageRow => r.type === "message" && checked.has(r.offset)) : sel ? [sel] : [];
  // shift-click checks every displayed message between the last-clicked box and this one
  const check = (offset: number, shift: boolean) => {
    const offs = shown.filter((r): r is MessageRow => r.type === "message").map((r) => r.offset);
    const a = offs.indexOf(lastChecked.current ?? -1);
    const b = offs.indexOf(offset);
    const span = shift && a >= 0 ? offs.slice(Math.min(a, b), Math.max(a, b) + 1) : [offset];
    setChecked((c) => {
      const n = new Set(c);
      const on = !c.has(offset) || span.length > 1;
      span.forEach((o) => (on ? n.add(o) : n.delete(o)));
      return n;
    });
    lastChecked.current = offset;
  };
  const ids = topicInfo?.partitions.map((p) => p.id) ?? [partition];

  return (
    <>
      <header className="top flex items-center gap-[16px] py-[14px] px-[28px] [border-bottom:var(--bar-border)]">
        <ClusterSwitch info={info} onSwitched={onSwitched} onAddCluster={onAddCluster} />
        <span className="pill live inline-flex items-center gap-[8px] px-[12px] py-[5px] rounded-pill [border:var(--pill-border)] bg-panel text-muted text-base !ml-auto">
          <i className="inline-block w-[8px] h-[8px] rounded-[50%] bg-ok animate-[pulse_2s_ease-out_infinite] motion-reduce:animate-none" />
          {t("msg.liveEvery", { sec: st.pollSec || t("msg.none") })}
        </span>
        <SettingsButton />
      </header>
      <nav className="crumbs flex items-center gap-[8px] pt-[18px] px-[28px] text-muted text-base" aria-label={t("msg.breadcrumbAria")}>
        <Button className="!mr-[8px] !px-[10px] !py-[3px]" onClick={onBack}>
          {t("msg.back")}
        </Button>
        <button className="crumb p-0 border-0 [background:none] [font:inherit] text-muted cursor-pointer hover:text-text hover:underline focus-visible:text-text focus-visible:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:outline-offset-2" onClick={onBack}>
          {info.cluster}
        </button>
        <span>/</span>
        <button className="crumb p-0 border-0 [background:none] [font:inherit] text-muted cursor-pointer hover:text-text hover:underline focus-visible:text-text focus-visible:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:outline-offset-2" onClick={onBack}>
          {topic}
        </button>
        <span>/</span>
        <b className="text-text font-semibold">{t("msg.partShort", { n: partition })}</b>
      </nav>
      <div className="ptitle flex flex-wrap items-end justify-between gap-[20px] pt-[12px] px-[28px]">
        <h1 className="!font-ui !font-semibold !leading-[1.2] !text-5xl ![letter-spacing:var(--h3-track)]">
          {topic} <span className="text-muted font-medium">{t("msg.partitionTitle", { n: partition })}</span>
        </h1>
        <div className="tabs flex gap-[6px]" role="tablist">
          {ids.map((id) => (
            <button key={id} className={TAB_CLASS[id === partition ? "on" : "off"]} role="tab" aria-selected={id === partition} onClick={() => onPartition(id)}>
              {t("msg.partShort", { n: id })}
            </button>
          ))}
        </div>
      </div>
      <div className="facts flex flex-wrap gap-[28px] pt-[12px] px-[28px] text-base text-muted" aria-label={t("msg.factsAria")}>
        {part ? (
          <>
            <span>
              {t("msg.offsets")}<b className="text-text font-mono font-medium !ml-[6px]">{t("msg.offsetsRange", { from: fmt(part.low), to: fmt(part.high) })}</b>
            </span>
            <span>
              {t("msg.retained")}<b className="text-text font-mono font-medium !ml-[6px]">{t("msg.msgCount", { n: fmt(part.high - part.low) })}</b>
            </span>
            <span>
              {t("msg.leader")}<b className="text-text font-mono font-medium !ml-[6px]">{t("msg.brokerRef", { id: part.leader })}</b>
            </span>
            <span>
              {t("msg.writeRate")}<b className="text-text font-mono font-medium !ml-[6px]">{t("msg.rateUnit", { rate: fmtRate(part.rate) })}</b>
            </span>
          </>
        ) : (
          <span>{t("msg.waitingSnapshot")}</span>
        )}
      </div>
      <main className="pbody grid grid-cols-[minmax(0,1fr)_430px] [@media(max-width:1000px)]:grid-cols-[1fr] gap-[20px] pt-[18px] px-[28px] pb-[28px] items-start">
        <section
          className="tablebox bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)] overflow-hidden"
          aria-label={t("msg.messagesAria")}
          style={{ "--gw": `${Math.max(92, 23 * groups.length - 5)}px` } as React.CSSProperties}
          onMouseEnter={() => (hover.current = true)}
          onMouseLeave={() => (hover.current = false)}
        >
          <form className="tools flex items-center gap-[10px] py-[12px] px-[14px] [border-bottom:var(--bar-border)]" onSubmit={submitGoto}>
            <input className="search w-[220px] px-[12px] py-[6px] rounded-pill [border:var(--pill-border)] bg-panel text-text [font:inherit] placeholder:text-muted focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 flex-1 !w-auto min-w-0" placeholder={t("msg.filterPlaceholder")} aria-label={t("msg.filterAria")}value={filter} onChange={(e) => setFilter(e.target.value)} />
            <SavedBar filter={filter} setFilter={setFilter} onOpenBookmark={openBookmark} />
            <input className="search w-[220px] px-[12px] py-[6px] rounded-pill [border:var(--pill-border)] bg-panel text-text [font:inherit] placeholder:text-muted focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 flex-none !w-[140px] !font-mono" placeholder={t("msg.gotoPlaceholder")} aria-label={t("msg.gotoAria")}inputMode="numeric" value={goto} onChange={(e) => setGoto(e.target.value)} />
            <button type="submit" hidden /> {/* without a submit button, Enter does nothing: the form has two text inputs */}
            <Button type="button" disabled={!rows.length} onClick={() => download(rows, st.exportFormat, `${topic}-p${partition}`)}>
              {t("msg.export", { format: st.exportFormat.toUpperCase() })}
            </Button>
            <Button type="button" onClick={() => setProducing(true)}>
              {t("produce.button")}
            </Button>
            <Button type="button" disabled={!toReplay.length} onClick={() => setReplaying(true)}>
              {t("replay.button")}
            </Button>
            <label className="tail inline-flex items-center gap-[8px] text-base text-text whitespace-nowrap cursor-pointer">
              <input type="checkbox" className="sr peer absolute w-[1px] h-[1px] opacity-0" checked={tail} onChange={(e) => setTail(e.target.checked)} />
              <span className="sw w-[34px] h-[20px] rounded-[99px] bg-track relative [transition:background_0.15s] peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-solid peer-focus-visible:outline-accent peer-focus-visible:outline-offset-2 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:w-[16px] after:h-[16px] after:rounded-[50%] after:bg-on-accent after:[box-shadow:0_1px_2px_var(--knob-shadow)] after:[transition:transform_0.15s] peer-checked:after:[transform:translateX(14px)]" />
              {t("msg.liveTail")}
            </label>
          </form>
          {producing && <ProduceDialog topic={topic} partition={partition} onClose={() => setProducing(false)} />}
          {replaying && <ReplayDialog topics={snap?.topics.map((x) => x.name) ?? []} partition={partition} messages={toReplay} onClose={() => setReplaying(false)} />}
          {error && (
            <p className="error pad px-[16px] py-[12px] text-bad text-base [overflow-wrap:anywhere]" role="alert">
              {error}
            </p>
          )}
          <div className="rows max-h-[calc(100vh_-_380px)] min-h-[280px] overflow-auto" ref={box} onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
            <div className="th grid grid-cols-[24px_84px_112px_104px_minmax(0,1fr)_54px_var(--gw,92px)] items-center gap-[12px] px-[16px] sticky top-0 z-[1] h-[34px] bg-panel [font:var(--label-font)] text-muted [border-bottom:var(--bar-border)]">
              <span />
              <span>{t("msg.colOffset")}</span>
              <span>{t("msg.colTime")}</span>
              <span>{t("msg.colKey")}</span>
              <span>{t("msg.colValue")}</span>
              <span>{t("msg.colSize")}</span>
              <span>{t("msg.colGroups")}</span>
            </div>
            <ul className="list-none p-0">
              {items.map((it) =>
                it.kind === "divider" ? (
                  <li key={`d-${it.group}`} className="mark flex items-center gap-[12px] h-[30px] px-[16px] font-mono font-semibold text-xs leading-[normal] text-ok [background:color-mix(in_srgb,var(--ok)_9%,transparent)] after:content-[''] after:h-[1px] after:flex-1 after:bg-ok after:opacity-50">
                    {t("msg.groupHere", { group: it.group })}{it.committed !== null && ` · ${t("msg.committed", { n: fmt(it.committed) })}`}
                  </li>
                ) : it.row.type === "gap" ? (
                  <li key={`g-${it.row.from}`} className="gap flex items-center gap-[12px] h-[30px] px-[16px] font-mono font-normal text-xs leading-[normal] text-muted [border-bottom:1px_dashed_color-mix(in_srgb,var(--muted)_30%,transparent)]">
                    {gapText(it.row)}
                  </li>
                ) : (
                  <Fragment key={it.row.offset}>
                    <MessageLine m={it.row} groups={groups} view={st.valueView} binaryAs={st.binaryAs} time={st.timeFormat} on={it.row.offset === selected} onSelect={setSelected} checked={checked.has(it.row.offset)} onCheck={check} />
                  </Fragment>
                ),
              )}
            </ul>
            {rows.length === 0 && !error && known && <p className="empty pad px-[16px] py-[12px] text-muted">{t("msg.noMessages")}</p>}
            {rows.length === 0 && !error && !known && (
              <div aria-busy="true">
                <p className="sr-only absolute w-[1px] h-[1px] overflow-hidden [clip-path:inset(50%)] whitespace-nowrap" role="status">{t("msg.loading")}</p>
                {Array.from({ length: 12 }, (_, i) => (
                  <div key={i} className={MSG_OFF} style={{ cursor: "default" }}>
                    {[0, 1, 2, 3, 4, 5, 6].map((c) => <span key={c} className="sk block rounded-[8px] [background:linear-gradient(90deg,var(--track)_25%,var(--chip)_50%,var(--track)_75%)_0_0_/_200%_100%] animate-[sk_1.4s_linear_infinite]" style={{ height: 14, width: c === 4 ? `${50 + ((i * 37) % 45)}%` : "70%" }} />)}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="more block w-[calc(100%+32px)] ![margin:12px_-16px_-14px] py-[8px] px-0 [background:none] border-b-0 border-l-0 border-r-0 [border-top:var(--card-border)] rounded-[0_0_var(--radius)_var(--radius)] text-muted font-ui font-medium text-xs leading-[normal] [transition:background_0.15s,color_0.15s] hover:bg-track hover:text-text !flex !justify-between !items-center !gap-[16px] !px-[16px] !py-[12px] !text-base ![border-top:var(--bar-border)]">
            <span>
              {t("msg.showing", { count: fmt(shown.filter((r) => r.type === "message").length), total: fmt(part ? part.high - part.low : rows.length) })}
              {filter.trim() ? ` ${t("msg.filtered")}` : ""}
            </span>
            <span>
              {groups.map((g) => `${g.group[0]} ${g.group}`).join(" · ")}
              {groups.length > 0 && t("msg.dotsLegend")}
            </span>
          </div>
        </section>
        <aside className="insp sticky top-[52px] bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)] px-[18px] py-[16px] grid grid-cols-[minmax(0,1fr)] gap-[14px] max-h-[calc(100vh_-_250px)] overflow-auto [@media(max-width:1000px)]:static" aria-label={t("msg.detailAria")} aria-live="polite">
          {sel && <BookmarkToggle topic={topic} partition={partition} offset={sel.offset} />}
          {sel ? <Detail m={sel} view={st.valueView} binaryAs={st.binaryAs} time={st.timeFormat} partition={partition} low={part?.low ?? 0} groups={groups} /> : <p className="empty text-muted">{t("msg.selectHint")}</p>}
        </aside>
      </main>
    </>
  );
}

function MessageLine({ m, groups, on, onSelect, checked, onCheck, view, binaryAs, time }: { view: S["valueView"]; binaryAs: S["binaryAs"]; time: S["timeFormat"]; m: MessageRow; groups: ReturnType<typeof groupsFor>; on: boolean; onSelect: (o: number) => void; checked: boolean; onCheck: (o: number, shift: boolean) => void }) {
  useLocale();
  const go = () => onSelect(m.offset);
  const v = valueText(m, view, binaryAs).text;
  const preview = m.kind === "bytes" && view !== "hex" && binaryAs === "base64" ? t("msg.bytesPreview", { v }) : v;
  return (
    <li
      className={on ? MSG_ON : MSG_OFF}
      tabIndex={0}
      onClick={go}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        }
      }}
    >
      <input
        type="checkbox"
        aria-label={t("replay.select", { offset: m.offset })}
        checked={checked}
        onChange={() => {}}
        onClick={(e) => (e.stopPropagation(), onCheck(m.offset, e.shiftKey))}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <span className="o font-mono tabular-nums">{fmt(m.offset)}</span>
      <span className="ts font-mono tabular-nums text-muted">{fmtTime(m.timestampMs, false, time)}</span>
      <span className="k font-mono tabular-nums overflow-hidden text-ellipsis whitespace-nowrap">{keyText(m.key, view)}</span>
      <span className="v text-muted whitespace-nowrap overflow-hidden text-ellipsis font-mono text-sm">{preview.slice(0, PREVIEW)}</span>
      <span className="sz font-mono tabular-nums text-muted text-right">{fmtSize(m.size)}</span>
      <span className="dots flex gap-[5px]" role="img" aria-label={t("msg.groupStatusAria")}>
        {groups.map((g) => {
          const done = !isPending(m.offset, g.committed);
          return (
            <i key={g.group} className={done ? DOT_DONE : DOT_TODO} title={t(done ? "msg.dotConsumed" : "msg.dotPending", { group: g.group })}>
              {g.group[0]}
            </i>
          );
        })}
      </span>
    </li>
  );
}

function Detail({ m, partition, low, groups, view, binaryAs, time }: { view: S["valueView"]; binaryAs: S["binaryAs"]; time: S["timeFormat"]; m: MessageRow; partition: number; low: number; groups: ReturnType<typeof groupsFor> }) {
  useLocale();
  const { text, json } = valueText(m, view, binaryAs);
  const label = view === "hex" ? t("msg.valueHex") : m.kind === "json" ? t("msg.value") : m.kind === "text" ? t("msg.valueText") : t("msg.valueBytes", { enc: binaryAs === "utf8" ? "utf-8" : "base64" });
  return (
    <>
      <h2 className="font-ui font-semibold text-xl leading-[1.2]">{t("msg.offsetTitle", { n: fmt(m.offset) })}</h2>
      <dl className="grid grid-cols-[78px_1fr] gap-[6px_12px] text-base">
        <dt className="text-muted">{t("msg.colKey")}</dt>
        <dd className="font-mono [overflow-wrap:anywhere]">{m.key === null ? t("msg.noKey") : keyText(m.key, view)}</dd>
        <dt className="text-muted">{t("msg.colTime")}</dt>
        <dd className="font-mono [overflow-wrap:anywhere]">{fmtTime(m.timestampMs, true, time === "relative" ? "local" : time)}</dd>
        <dt className="text-muted">{t("msg.colSize")}</dt>
        <dd className="font-mono [overflow-wrap:anywhere]">{fmtSize(m.size)}</dd>
        <dt className="text-muted">{t("msg.partition")}</dt>
        <dd className="font-mono [overflow-wrap:anywhere]">{t("msg.partShort", { n: partition })}</dd>
      </dl>
      <div>
        <h4 className="[font:var(--label-font)] text-muted !mb-[6px]">{t("msg.headers")}</h4>
        {m.headers.length ? (
          <dl className="grid grid-cols-[78px_1fr] gap-[6px_12px] text-base">
            {m.headers.map((h, i) => (
              <Fragment key={i}>
                <dt className="text-muted">{h.key}</dt>
                <dd className="font-mono [overflow-wrap:anywhere]">{h.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : (
          <p className="empty text-muted">{t("msg.noHeaders")}</p>
        )}
      </div>
      <div>
        <h4 className="[font:var(--label-font)] text-muted !mb-[6px]">{label}</h4>
        <pre className="font-mono text-base leading-[1.6] px-[14px] py-[12px] [border-radius:calc(var(--radius)_-_4px)] [background:color-mix(in_srgb,var(--muted)_10%,var(--panel))] overflow-auto max-h-[240px]">{json && text.length <= HIGHLIGHT_MAX ? <Json text={text} /> : text}</pre>
      </div>
      {groups.length > 0 && (
        <div>
          <h4 className="[font:var(--label-font)] text-muted !mb-[6px]">{t("msg.consumerGroups")}</h4>
          <ul className="gstat list-none p-0 grid gap-[7px] text-base">
            {groups.map((g) => {
              const n = toGo(m.offset, g.committed, low);
              return (
                <li key={g.group} className={n === 0 ? "ok grid grid-cols-[1fr_auto] gap-[8px]" : "warn grid grid-cols-[1fr_auto] gap-[8px]"}>
                  <span>{g.group}</span>
                  <b className="font-mono font-medium [color:var(--c)]">{n === 0 ? t("msg.consumed") : t("msg.toGo", { n: fmt(n) })}</b>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <button className="copy justify-self-start px-[12px] py-[6px] [border:var(--pill-border)] rounded-pill bg-transparent text-text font-ui font-semibold text-base leading-[normal] cursor-pointer hover:border-accent" onClick={() => navigator.clipboard?.writeText(m.value).catch(() => {})}>
        {t("msg.copyValue")}
      </button>
    </>
  );
}

// strings (keys when followed by a colon), numbers and literals; everything else passes through as text
const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
function Json({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(
      <span key={m.index} className={m[1] ? (m[2] ? "jk text-accent" : "js text-ok") : "jn text-warn"}>
        {m[1] ?? m[3] ?? m[4]}
      </span>,
    );
    if (m[2]) out.push(m[2]);
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}
