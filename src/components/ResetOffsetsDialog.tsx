import { useEffect, useMemo, useRef, useState } from "react";
import { pageZoom } from "./Dropdown";
import { Modal } from "./Modal";
import { FormField } from "./FormField";
import { TextField } from "./TextField";
import { Button } from "./Button";
import { ErrorText } from "./ErrorText";
import { Dropdown } from "./Dropdown";
import { Seg } from "./Seg";
import { Calendar } from "./Calendar";
import { Table, Th, Td } from "./Table";
import * as api from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { groupRefusal, type GroupRefusal } from "../utils/groupErrors";
import { fmt } from "../utils/flow";
import { fmtTime } from "../utils/messages";

const KEYS: Record<GroupRefusal, LocaleKey> = {
  writesOff: "writes.off",
  nonEmpty: "groupReset.errNonEmpty",
  notFound: "groupReset.errNotFound",
  auth: "groupReset.errAuth",
  coordinator: "groupReset.errCoordinator",
};
/** User-facing text for a backend error: a known broker refusal gets its own message, anything else the raw English text. */
const errText = (raw: string) => {
  const r = groupRefusal(raw);
  return r ? t(KEYS[r]) : t("groupReset.errUnknown", { error: raw });
};
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Kind = api.ResetMode["kind"];
const ALL = "all";

/** Move a group's committed offsets for one topic. Read-only preview first; the write only runs from the final button, after the group name is typed. */
export default function ResetOffsetsDialog({ cluster, group, topic, partitions, onDone, onClose }: { cluster: string; group: string; topic: string; partitions: number[]; onDone: () => void; onClose: () => void }) {
  useLocale();
  const [kind, setKind] = useState<Kind>("earliest");
  const [tsMs, setTsMs] = useState<number | null>(null);
  const [scope, setScope] = useState(ALL);
  const [cal, setCal] = useState<{ left: number; top: number } | null>(null);
  const [nonce, setNonce] = useState(0); // bump to re-check the preview
  const [plan, setPlan] = useState<api.ResetPreview | null>(null);
  const [planErr, setPlanErr] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Map<number, api.ResetOutcome> | null>(null);
  const sent = useRef<api.ResetMode>({ kind: "earliest" });
  const sentConn = useRef<number | null>(null); // the connection the first write used; retries keep it even if the preview is cleared
  const timeBtn = useRef<HTMLButtonElement>(null);

  const mode: api.ResetMode | null = kind === "time" ? (tsMs === null ? null : { kind, tsMs }) : { kind };
  // the parent builds a new array on every snapshot poll; key on the values so the preview is not restarted each time
  const partsKey = partitions.join(",");
  const picked = useMemo(() => (scope === ALL ? partsKey.split(",").filter(Boolean).map(Number) : [Number(scope)]), [scope, partsKey]);
  const modeKey = JSON.stringify(mode);

  useEffect(() => {
    setPlan(null);
    setPlanErr("");
    if (!mode) return;
    let live = true; // drop the answer of a superseded request
    api.resetOffsetsPreview(cluster, group, topic, picked, mode).then(
      (p) => live && setPlan(p),
      (e) => live && setPlanErr(msg(e)),
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- modeKey stands for mode
  }, [cluster, group, topic, picked, modeKey, nonce]);

  useEffect(() => {
    if (!cal) return;
    const out = (e: MouseEvent) => {
      const n = e.target;
      if (!timeBtn.current?.contains(n as Node) && !(n instanceof Element && n.closest('[role="dialog"]'))) setCal(null);
    };
    document.addEventListener("mousedown", out);
    return () => document.removeEventListener("mousedown", out);
  }, [cal]);

  const run = async (ps: number[], m: api.ResetMode) => {
    setBusy(true);
    setErr("");
    sent.current = m;
    sentConn.current ??= plan!.connection;
    try {
      const out = await api.resetOffsets(cluster, sentConn.current, group, topic, ps, m);
      setDone((d) => new Map([...(d ?? []), ...out.map((o) => [o.partition, o] as const)]));
    } catch (e) {
      setErr(errText(msg(e)));
    }
    setBusy(false);
  };

  const results = done ? [...done.values()].sort((a, b) => a.partition - b.partition) : null;
  const failed = results?.filter((o) => o.error) ?? [];
  const active = plan !== null && plan.groupState !== "Empty";
  const total = plan?.rows.reduce((s, r) => ({ rep: s.rep + r.replayed, skip: s.skip + r.skipped }), { rep: 0, skip: 0 });
  const close = busy ? () => {} : results ? onDone : onClose; // no dismissing while the write runs: the result would be lost

  return (
    <Modal label={t("groupReset.title")} onClose={close} className="w-[min(540px,calc(92vw/var(--zoom,1)))] max-h-[min(860px,calc(90vh/var(--zoom,1)))] open:flex open:flex-col">
      <div className="flex-1 overflow-auto p-[18px_24px] flex flex-col gap-[12px]">
        <div>
          <h2 className="text-3xl font-semibold">{t("groupReset.title")}</h2>
          <p className="text-base text-muted">{t("groupReset.subtitle", { group, topic, partitions: t(partitions.length === 1 ? "consumers.partitionOne" : "consumers.partitionOther", { n: fmt(partitions.length) }) })}</p>
        </div>

        {results ? (
          <>
            <Table flat head={<><Th>{t("lag.partition")}</Th><Th>{t("groupReset.newOffset")}</Th><Th>{t("groupReset.result")}</Th></>}>
              {results.map((o) => (
                <tr key={o.partition}>
                  <Td>{o.partition}</Td>
                  <Td>{o.error ? "—" : fmt(o.newOffset)}</Td>
                  <Td className={o.error ? "text-bad !font-ui" : "text-ok !font-ui"}>{o.error ? errText(o.error) : t("groupReset.resultOk")}</Td>
                </tr>
              ))}
            </Table>
            {failed.length ? (
              <ErrorText>{t("groupReset.summaryPartial", { done: fmt(results.length - failed.length), total: fmt(results.length) })}</ErrorText>
            ) : (
              <p className="text-base text-ok">{t("groupReset.summaryAll", { total: fmt(results.length) })}</p>
            )}
            {err && <ErrorText>{err}</ErrorText>}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-[16px]">
              <FormField stacked label={t("groupReset.mode")}>
                <Seg label={t("groupReset.mode")} value={kind} onChange={setKind} opts={[["earliest", t("groupReset.modeEarliest")], ["latest", t("groupReset.modeLatest")], ["time", t("groupReset.modeTime")]]} />
              </FormField>
              {partitions.length > 1 && (
                <FormField stacked label={t("groupReset.partitions")}>
                  <Dropdown label={t("groupReset.partitions")} value={scope} onChange={setScope} options={[{ value: ALL, label: t("groupReset.partitionsAll", { n: fmt(partitions.length) }) }, ...partitions.map((p) => ({ value: String(p), label: t("flow.partitionShort", { id: p }) }))]} />
                </FormField>
              )}
            </div>
            {kind === "time" && (
              <>
                <Button ref={timeBtn} className="self-start font-mono tabular-nums" onClick={() => { const r = timeBtn.current!.getBoundingClientRect(); const z = pageZoom(); setCal(cal ? null : { left: r.left / z, top: (r.bottom + 4) / z }); }}>
                  {tsMs === null ? t("groupReset.pickTime") : fmtTime(tsMs, true, "local")}
                </Button>
                {cal && <Calendar at={cal} value={tsMs ?? undefined} onApply={(ms) => (setTsMs(ms), setCal(null))} onClose={() => setCal(null)} />}
              </>
            )}

            <div className="flex flex-col gap-[8px]" aria-label={t("groupReset.preview")}>
              {!mode ? (
                <p className="text-base text-muted">{t("groupReset.pickTimeFirst")}</p>
              ) : planErr ? (
                <ErrorText>{t("groupReset.errPreview", { error: planErr })}</ErrorText>
              ) : !plan ? (
                <p className="text-base text-muted">{t("groupReset.previewLoading")}</p>
              ) : (
                <>
                  <Table flat head={<><Th>{t("lag.partition")}</Th><Th>{t("groupReset.current")}</Th><Th>{t("groupReset.newOffset")}</Th><Th>{t("groupReset.change")}</Th></>}>
                    {plan.rows.map((r) => (
                      <tr key={r.partition}>
                        <Td>{r.partition}</Td>
                        <Td>{r.current === null ? "—" : fmt(r.current)}</Td>
                        <Td>
                          {fmt(r.new)}
                          {r.clamped && <span className="ml-[6px] px-[6px] rounded-pill text-xs text-warn [border:var(--pill-border)] !font-ui">{t("groupReset.clamped")}</span>}
                        </Td>
                        <Td className={`!font-ui ${r.replayed ? "text-warn" : r.skipped ? "text-ok" : "text-muted"}`}>
                          {r.replayed ? t("groupReset.replayed", { n: fmt(r.replayed) }) : r.skipped ? t("groupReset.skipped", { n: fmt(r.skipped) }) : t("groupReset.noChange")}
                        </Td>
                      </tr>
                    ))}
                  </Table>
                  {!active && total && <p className="text-base text-muted">{t("groupReset.sumReplayed", { n: fmt(total.rep) })} · {t("groupReset.sumSkipped", { n: fmt(total.skip) })}</p>}
                </>
              )}
              {active && (
                <div className="flex items-center gap-[12px]">
                  <ErrorText>{t("groupReset.errActive", { n: fmt(plan.members) })}</ErrorText>
                  <Button onClick={() => setNonce((n) => n + 1)}>{t("groupReset.checkAgain")}</Button>
                </div>
              )}
            </div>

            {plan && !active && (
              <FormField stacked label={t("groupReset.type", { group })}>
                <TextField mono value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
              </FormField>
            )}
            {err && <ErrorText>{err}</ErrorText>}
          </>
        )}
      </div>
      <div className="flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
        {results ? (
          <>
            {failed.length > 0 && <Button variant="danger" disabled={busy} onClick={() => run(failed.map((o) => o.partition), sent.current)}>{t("groupReset.retry")}</Button>}
            <Button variant={failed.length ? "default" : "primary"} disabled={busy} onClick={onDone}>{t("groupReset.close")}</Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={onClose}>{t("groupReset.cancel")}</Button>
            {plan && !active && mode && (
              <Button variant="danger" disabled={busy || typed !== group || picked.length === 0} onClick={() => run(picked, mode)}>{t("groupReset.confirm")}</Button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
