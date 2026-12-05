import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../api";
import type { ClusterInfo, MessageRow, Row, Snapshot } from "../api";
import { fmt, fmtRate } from "../flow";
import { exportRows, gapText, groupsFor, fmtSize, fmtTime, isPending, keyText, layout, matches, mergeTail, startFrom, toGo, valueText } from "../messages";
import { useSettings, type Settings as S } from "../settings";
import { SettingsButton } from "./Settings";
import ClusterSwitch, { type SwitchProps } from "../ClusterSwitch";
import { Mark } from "./Flow";
import "../styles/messages.css";

interface Props {
  info: ClusterInfo;
  topic: string;
  partition: number;
  /** latest snapshot from the Flow screen's poll */
  snap: Snapshot | null;
  onBack: () => void;
  onPartition: (p: number) => void;
}

const PREVIEW = 200;
const HIGHLIGHT_MAX = 50_000;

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

export default function Messages({ info, topic, partition, snap, onBack, onPartition, onSwitched, onAddCluster }: Props & SwitchProps) {
  const st = useSettings();
  const stRef = useRef(st);
  stRef.current = st;
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [goto, setGoto] = useState("");
  const [tail, setTail] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);

  const topicInfo = snap?.topics.find((t) => t.name === topic);
  const part = topicInfo?.partitions.find((p) => p.id === partition);
  const partRef = useRef(part);
  partRef.current = part;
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
    api.readMessages(topic, partition, from, stRef.current.pageSize).then(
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
    setSelected(null);
    load(startFrom(p, st.startAt, st.startN, st.pageSize), true);
    return () => void seq.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic, partition, known]);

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
        .readMessages(topic, partition, next, stRef.current.tailRows)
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

  const groups = groupsFor(snap, topic, partition);
  const shown = rows.filter((r) => matches(r, filter));
  const items = layout(shown, groups);
  const sel = rows.find((r): r is MessageRow => r.type === "message" && r.offset === selected) ?? null;
  const ids = topicInfo?.partitions.map((p) => p.id) ?? [partition];

  return (
    <>
      <header className="top">
        <div className="brand">
          <Mark />
          Kafka Visualizer
        </div>
        <ClusterSwitch info={info} onSwitched={onSwitched} onAddCluster={onAddCluster} />
        <span className="pill live">
          <i />
          Live · every {st.pollSec || "–"}s
        </span>
        <SettingsButton />
      </header>
      <nav className="crumbs" aria-label="Breadcrumb">
        <button className="btn" onClick={onBack}>
          ← Back
        </button>
        <button className="crumb" onClick={onBack}>
          {info.cluster}
        </button>
        <span>/</span>
        <button className="crumb" onClick={onBack}>
          {topic}
        </button>
        <span>/</span>
        <b>P{partition}</b>
      </nav>
      <div className="ptitle">
        <h1>
          {topic} <span>/ partition {partition}</span>
        </h1>
        <div className="tabs" role="tablist">
          {ids.map((id) => (
            <button key={id} className={`tab${id === partition ? " on" : ""}`} role="tab" aria-selected={id === partition} onClick={() => onPartition(id)}>
              P{id}
            </button>
          ))}
        </div>
      </div>
      <div className="facts" aria-label="Partition facts">
        {part ? (
          <>
            <span>
              Offsets<b>{fmt(part.low)} to {fmt(part.high)}</b>
            </span>
            <span>
              Retained<b>{fmt(part.high - part.low)} msgs</b>
            </span>
            <span>
              Leader<b>broker {part.leader}</b>
            </span>
            <span>
              Write rate<b>{fmtRate(part.rate)} msg/s</b>
            </span>
          </>
        ) : (
          <span>Waiting for the first snapshot…</span>
        )}
      </div>
      <main className="pbody">
        <section
          className="tablebox"
          aria-label="Messages"
          style={{ "--gw": `${Math.max(92, 23 * groups.length - 5)}px` } as React.CSSProperties}
          onMouseEnter={() => (hover.current = true)}
          onMouseLeave={() => (hover.current = false)}
        >
          <form className="tools" onSubmit={submitGoto}>
            <input className="search" placeholder="Filter by key or text" aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <input className="search off-in" placeholder="Go to offset" aria-label="Go to offset" inputMode="numeric" value={goto} onChange={(e) => setGoto(e.target.value)} />
            <button type="submit" hidden /> {/* without a submit button, Enter does nothing: the form has two text inputs */}
            <button type="button" className="btn" disabled={!rows.length} onClick={() => download(rows, st.exportFormat, `${topic}-p${partition}`)}>
              Export {st.exportFormat.toUpperCase()}
            </button>
            <label className="tail">
              <input type="checkbox" className="sr" checked={tail} onChange={(e) => setTail(e.target.checked)} />
              <span className="sw" />
              Live tail
            </label>
          </form>
          {error && (
            <p className="error pad" role="alert">
              {error}
            </p>
          )}
          <div className="rows" ref={box} onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
            <div className="th">
              <span>Offset</span>
              <span>Time</span>
              <span>Key</span>
              <span>Value</span>
              <span>Size</span>
              <span>Groups</span>
            </div>
            <ul>
              {items.map((it) =>
                it.kind === "divider" ? (
                  <li key={`d-${it.group}`} className="mark">
                    {it.group} is here{it.committed !== null && ` · committed ${fmt(it.committed)}`}
                  </li>
                ) : it.row.type === "gap" ? (
                  <li key={`g-${it.row.from}`} className="gap">
                    {gapText(it.row)}
                  </li>
                ) : (
                  <Fragment key={it.row.offset}>
                    <MessageLine m={it.row} groups={groups} view={st.valueView} binaryAs={st.binaryAs} time={st.timeFormat} on={it.row.offset === selected} onSelect={setSelected} />
                  </Fragment>
                ),
              )}
            </ul>
            {rows.length === 0 && !error && known && <p className="empty pad">No messages at or after this offset.</p>}
            {rows.length === 0 && !error && !known && (
              <div aria-busy="true">
                <p className="sr-only" role="status">Loading…</p>
                {Array.from({ length: 12 }, (_, i) => (
                  <div key={i} className="msg" style={{ cursor: "default" }}>
                    {[0, 1, 2, 3, 4, 5].map((c) => <span key={c} className="sk" style={{ height: 14, width: c === 3 ? `${50 + ((i * 37) % 45)}%` : "70%" }} />)}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="more">
            <span>
              Showing {fmt(shown.filter((r) => r.type === "message").length)} of {fmt(part ? part.high - part.low : rows.length)}
              {filter.trim() ? " (filtered)" : ""}
            </span>
            <span>
              {groups.map((g) => `${g.group[0]} ${g.group}`).join(" · ")}
              {groups.length > 0 && ". Filled = consumed, outlined = pending"}
            </span>
          </div>
        </section>
        <aside className="insp" aria-label="Message detail" aria-live="polite">
          {sel ? <Detail m={sel} view={st.valueView} binaryAs={st.binaryAs} time={st.timeFormat} partition={partition} low={part?.low ?? 0} groups={groups} /> : <p className="empty">Select a message to inspect it.</p>}
        </aside>
      </main>
    </>
  );
}

function MessageLine({ m, groups, on, onSelect, view, binaryAs, time }: { view: S["valueView"]; binaryAs: S["binaryAs"]; time: S["timeFormat"]; m: MessageRow; groups: ReturnType<typeof groupsFor>; on: boolean; onSelect: (o: number) => void }) {
  const go = () => onSelect(m.offset);
  const v = valueText(m, view, binaryAs).text;
  const preview = m.kind === "bytes" && view !== "hex" && binaryAs === "base64" ? `bytes ${v}` : v;
  return (
    <li
      className={`msg${on ? " on" : ""}`}
      tabIndex={0}
      onClick={go}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        }
      }}
    >
      <span className="o">{fmt(m.offset)}</span>
      <span className="ts">{fmtTime(m.timestampMs, false, time)}</span>
      <span className="k">{keyText(m.key, view)}</span>
      <span className="v">{preview.slice(0, PREVIEW)}</span>
      <span className="sz">{fmtSize(m.size)}</span>
      <span className="dots" role="img" aria-label="consumer group status">
        {groups.map((g) => {
          const done = !isPending(m.offset, g.committed);
          return (
            <i key={g.group} className={done ? "done" : ""} title={`${g.group}: ${done ? "consumed" : "pending"}`}>
              {g.group[0]}
            </i>
          );
        })}
      </span>
    </li>
  );
}

function Detail({ m, partition, low, groups, view, binaryAs, time }: { view: S["valueView"]; binaryAs: S["binaryAs"]; time: S["timeFormat"]; m: MessageRow; partition: number; low: number; groups: ReturnType<typeof groupsFor> }) {
  const { text, json } = valueText(m, view, binaryAs);
  const label = view === "hex" ? "Value (hex)" : m.kind === "json" ? "Value" : m.kind === "text" ? "Value (text)" : `Value (bytes, ${binaryAs === "utf8" ? "utf-8" : "base64"})`;
  return (
    <>
      <h2>Offset {fmt(m.offset)}</h2>
      <dl>
        <dt>Key</dt>
        <dd>{m.key === null ? "(none)" : keyText(m.key, view)}</dd>
        <dt>Time</dt>
        <dd>{fmtTime(m.timestampMs, true, time === "relative" ? "local" : time)}</dd>
        <dt>Size</dt>
        <dd>{fmtSize(m.size)}</dd>
        <dt>Partition</dt>
        <dd>P{partition}</dd>
      </dl>
      <div>
        <h4>Headers</h4>
        {m.headers.length ? (
          <dl>
            {m.headers.map((h, i) => (
              <Fragment key={i}>
                <dt>{h.key}</dt>
                <dd>{h.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : (
          <p className="empty">none</p>
        )}
      </div>
      <div>
        <h4>{label}</h4>
        <pre>{json && text.length <= HIGHLIGHT_MAX ? <Json text={text} /> : text}</pre>
      </div>
      {groups.length > 0 && (
        <div>
          <h4>Consumer groups</h4>
          <ul className="gstat">
            {groups.map((g) => {
              const n = toGo(m.offset, g.committed, low);
              return (
                <li key={g.group} className={n === 0 ? "ok" : "warn"}>
                  <span>{g.group}</span>
                  <b>{n === 0 ? "consumed" : `${fmt(n)} to go`}</b>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <button className="copy" onClick={() => navigator.clipboard?.writeText(m.value).catch(() => {})}>
        Copy value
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
      <span key={m.index} className={m[1] ? (m[2] ? "jk" : "js") : "jn"}>
        {m[1] ?? m[3] ?? m[4]}
      </span>,
    );
    if (m[2]) out.push(m[2]);
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}
