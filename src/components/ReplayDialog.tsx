import { useEffect, useRef, useState } from "react";
import { Modal } from "./Modal";
import { FormField } from "./FormField";
import { TextField } from "./TextField";
import { Button } from "./Button";
import { Dropdown } from "./Dropdown";
import * as api from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import { toast } from "../lib/toast";

/** Re-send messages to another topic: choose target, key and header handling, confirm, then send one by one in offset order. */
export default function ReplayDialog({ topics, partition, messages, onClose }: { topics: string[]; partition: number; messages: api.MessageRow[]; onClose: () => void }) {
  useLocale();
  const [target, setTarget] = useState("");
  const [keyMode, setKeyMode] = useState("keep");
  const [newKey, setNewKey] = useState("");
  const [headerMode, setHeaderMode] = useState("keep");
  const [stage, setStage] = useState<"form" | "confirm" | "run">("form");
  const [done, setDone] = useState(0);
  const [ok, setOk] = useState(0);
  const [fails, setFails] = useState<string[]>([]);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const sorted = [...messages].sort((a, b) => a.offset - b.offset);
  const n = sorted.length;

  const run = async () => {
    setStage("run");
    let sent = 0;
    for (const m of sorted) {
      if (!alive.current) return;
      try {
        if (m.kind === "bytes") throw t("replay.binary");
        const key = keyMode === "override" ? newKey : m.key;
        const headers: [string, string][] = headerMode === "keep" ? m.headers.map((h) => [h.key, h.value]) : [];
        // ponytail: partition null = Kafka picks (by key); matching the source partition needs equal partition counts
        await api.produce(target, null, key === "" ? null : key, headers, m.value);
        sent++;
        if (alive.current) setOk((x) => x + 1);
      } catch (e) {
        if (alive.current) setFails((f) => [...f, `P${partition}@${m.offset}: ${e}`]);
      }
      if (alive.current) setDone((x) => x + 1);
    }
    const n = sorted.length;
    if (sent === n) toast.success({ title: t("toast.replayDone", { ok: sent, n }) });
    else toast.warning({ title: t("toast.replayFailed", { failed: n - sent, n }) });
  };

  return (
    <Modal label={t("replay.title")} onClose={onClose} className="w-[min(520px,calc(92vw/var(--zoom,1)))] max-h-[min(700px,calc(90vh/var(--zoom,1)))] open:flex open:flex-col">
      <div className="flex justify-between items-center p-[18px_24px_4px]">
        <h2 className="text-3xl font-semibold">{t("replay.title")}</h2>
        <button className="[border:0] [background:none] text-muted text-4xl cursor-pointer" aria-label={t("replay.close")} onClick={onClose}>
          ×
        </button>
      </div>
      <div className="flex-1 overflow-auto p-[8px_24px_16px] flex flex-col gap-[12px]">
        {stage === "form" && (
          <>
            <Dropdown label={t("replay.target")} value={target} options={[{ value: "", label: t("replay.choose") }, ...topics.map((x) => ({ value: x, label: x }))]} onChange={setTarget} />
            <Dropdown label={t("replay.key")} value={keyMode} options={[{ value: "keep", label: t("replay.keep") }, { value: "override", label: t("replay.override") }]} onChange={setKeyMode} />
            {keyMode === "override" && (
              <FormField stacked label={t("replay.newKey")}>
                <TextField mono value={newKey} onChange={(e) => setNewKey(e.target.value)} />
              </FormField>
            )}
            <Dropdown label={t("replay.headers")} value={headerMode} options={[{ value: "keep", label: t("replay.keep") }, { value: "drop", label: t("replay.drop") }]} onChange={setHeaderMode} />
          </>
        )}
        {stage === "confirm" && <p>{t(n === 1 ? "replay.confirmOne" : "replay.confirm", { n, topic: target })}</p>}
        {stage === "run" && (
          <>
            <p role="status">{t("replay.progress", { ok, n })}</p>
            {fails.length > 0 && (
              <ul role="alert" className="text-bad mono font-mono text-sm">
                {fails.map((f) => <li key={f}>{f}</li>)}
              </ul>
            )}
          </>
        )}
      </div>
      <div className="flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
        {stage === "form" && <Button disabled={!target} onClick={() => setStage("confirm")}>{t("replay.review")}</Button>}
        {stage === "confirm" && (
          <>
            <Button onClick={() => setStage("form")}>{t("replay.back")}</Button>
            <Button variant="primary" onClick={run}>{t("replay.send")}</Button>
          </>
        )}
        {stage === "run" && <Button disabled={done < n} onClick={onClose}>{t("replay.close")}</Button>}
      </div>
    </Modal>
  );
}
