import { useState } from "react";
import { Modal } from "./Modal";
import { FormField } from "./FormField";
import { fieldClass, TextField } from "./TextField";
import { Button } from "./Button";
import * as api from"../lib/api";
import { Dropdown } from "./Dropdown";
import { t, useLocale } from"../lib/i18n";
import { deleteTemplate, jsonError, parseHeaders, renderer, saveTemplate, userVars, useTemplates } from"../utils/templates";


/** Compose a message (optionally from a saved template), fill its `{{variables}}`, and send it to one partition. */
export default function ProduceDialog({ topic, partition, onClose }: { topic: string; partition: number; onClose: () => void }) {
  useLocale();
  const templates = useTemplates();
  const [id, setId] = useState(""); // "" = a new, unsaved message
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [headers, setHeaders] = useState("");
  const [payload, setPayload] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = (next: string) => {
    const tpl = templates.find((x) => x.id === next);
    setId(tpl?.id ?? "");
    setName(tpl?.name ?? "");
    setKey(tpl?.key ?? "");
    setHeaders(tpl?.headers ?? "");
    setPayload(tpl?.payload ?? "");
    setResult(null);
  };
  const save = () => {
    const nid = id || crypto.randomUUID();
    saveTemplate({ id: nid, name: name.trim(), key, headers, payload });
    setId(nid);
  };

  const vars = userVars(key, headers, payload);
  const jsonErr = jsonError(renderer(values)(payload)); // judge what would be sent, so `{{random_int}}` can stand for a number
  const send = async () => {
    const fill = renderer(values);
    setBusy(true);
    try {
      const k = fill(key);
      const r = await api.produce(topic, partition, k === "" ? null : k, parseHeaders(fill(headers)), fill(payload));
      setResult({ ok: true, text: t("produce.sent", { partition: r.partition, offset: r.offset }) });
    } catch (e) {
      setResult({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal label={t("produce.title")} onClose={onClose} className="w-[min(640px,calc(92vw/var(--zoom,1)))] max-h-[min(860px,calc(90vh/var(--zoom,1)))] open:flex open:flex-col">
      <div className="flex justify-between items-center p-[18px_24px_4px]">
        <h2 className="text-3xl font-semibold">{t("produce.title")}</h2>
        <button className="[border:0] [background:none] text-muted text-4xl cursor-pointer" aria-label={t("produce.close")} onClick={onClose}>
          ×
        </button>
      </div>
      <div className="flex-1 overflow-auto p-[8px_24px_16px] flex flex-col gap-[12px]">
        <div className="flex items-end gap-[8px]">
          <div className="flex flex-col gap-[4px] text-sm text-muted flex-1">
            <Dropdown label={t("produce.template")} value={id} options={[{ value: "", label: t("produce.new") }, ...templates.map((x) => ({ value: x.id, label: x.name }))]} onChange={load} />
          </div>
          <Button disabled={!name.trim()} onClick={save}>{t("produce.save")}</Button>
          <Button disabled={!id} onClick={() => (deleteTemplate(id), load(""))}>{t("produce.delete")}</Button>
        </div>
        <FormField stacked label={t("produce.name")}>
          <TextField mono value={name} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <FormField stacked label={t("produce.key")}>
          <TextField mono value={key} onChange={(e) => setKey(e.target.value)} />
        </FormField>
        <FormField stacked label={t("produce.headers")}>
          <textarea className={fieldClass(false, true)} rows={2} value={headers} onChange={(e) => setHeaders(e.target.value)} />
        </FormField>
        <FormField stacked label={t("produce.payload")}>
          <textarea className={fieldClass(false, true)} rows={8} value={payload} onChange={(e) => setPayload(e.target.value)} />
        </FormField>
        <small className="text-muted">{t("produce.builtins")}</small>
        {vars.length > 0 && (
          <fieldset className="flex flex-col gap-[8px] [border:0] p-0 m-0">
            <legend className="text-sm text-muted">{t("produce.vars")}</legend>
            {vars.map((v) => (
              <TextField key={v} mono placeholder={v} aria-label={t("produce.var", { name: v })} value={values[v] ?? ""} onChange={(e) => setValues({ ...values, [v]: e.target.value })} />
            ))}
          </fieldset>
        )}
        {(jsonErr || result) && (
          <p role={jsonErr || !result?.ok ? "alert" : "status"} className={jsonErr || !result?.ok ? "text-bad" : "text-muted"}>
            {jsonErr ? t("produce.invalidJson", { error: jsonErr }) : result!.text}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
        <Button disabled={busy || jsonErr !== null} onClick={send}>{t("produce.send", { partition })}</Button>
      </div>
    </Modal>
  );
}
