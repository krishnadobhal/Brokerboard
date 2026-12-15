import { useState } from "react";
import { Modal } from "./Modal";
import { FormField } from "./FormField";
import { TextField } from "./TextField";
import { Button } from "./Button";
import { ErrorText } from "./ErrorText";
import * as api from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { groupRefusal, type GroupRefusal } from "../utils/groupErrors";

const DELETE_KEYS: Record<GroupRefusal, LocaleKey> = {
  writesOff: "writes.off",
  nonEmpty: "groupDelete.errNonEmpty",
  notFound: "groupDelete.errNotFound",
  auth: "groupDelete.errAuth",
  coordinator: "groupDelete.errCoordinator",
};
/** i18n key for a broker refusal we know, null for anything else. */
export const deleteErrorKey = (e: string): LocaleKey | null => {
  const r = groupRefusal(e);
  return r && DELETE_KEYS[r];
};

/** Confirm deleting a consumer group: Delete stays disabled until the exact group name is typed. */
export default function DeleteGroupDialog({ cluster, group, onDeleted, onClose }: { cluster: string; group: string; onDeleted: () => void; onClose: () => void }) {
  useLocale();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    setBusy(true);
    setErr("");
    try {
      await api.deleteGroup(cluster, group);
      onDeleted();
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      const key = deleteErrorKey(raw);
      setErr(key ? t(key) : t("groupDelete.errUnknown", { error: raw }));
      setBusy(false);
    }
  };
  return (
    <Modal label={t("groupDelete.title")} onClose={onClose} className="w-[min(480px,calc(92vw/var(--zoom,1)))]">
      <div className="p-[18px_24px] flex flex-col gap-[12px]">
        <h2 className="text-3xl font-semibold">{t("groupDelete.title")}</h2>
        <p className="text-base">{t("groupDelete.warn", { group })}</p>
        <FormField stacked label={t("groupDelete.type", { group })}>
          <TextField mono value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </FormField>
        {err && <ErrorText>{err}</ErrorText>}
      </div>
      <div className="flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
        <Button onClick={onClose}>{t("groupDelete.cancel")}</Button>
        <Button variant="danger" disabled={busy || typed !== group} onClick={run}>{t("groupDelete.confirm")}</Button>
      </div>
    </Modal>
  );
}
