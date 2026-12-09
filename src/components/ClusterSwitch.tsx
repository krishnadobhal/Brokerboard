import { useEffect, useState } from "react";
import * as api from"../lib/api";
import { Dropdown } from "./Dropdown";
import type { ClusterInfo, SavedCluster } from"../lib/api";
import { getSettings } from"../lib/settings";
import { t, useLocale } from"../lib/i18n";
import { toastError } from "../lib/toast";

export interface SwitchProps {
  onSwitched?: (info: ClusterInfo) => void;
  onAddCluster?: () => void;
}

/** Top-bar cluster pill: a native select to jump to another saved cluster, the demo, or the add form. */
export default function ClusterSwitch({ info, onSwitched, onAddCluster }: SwitchProps & { info: ClusterInfo }) {
  useLocale();
  const [list, setList] = useState<SavedCluster[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => void api.listClusters().then((l) => setList(Array.isArray(l) ? l : []), (e) => toastError({ title: t("toast.listClustersFailed"), description: String(e) })), []);

  // ponytail: ClusterInfo carries the saved name, not the id; duplicate names pick the first match
  const current = info.cluster === "demo" ? "demo" : (list.find((c) => c.name === info.cluster)?.id ?? "");

  async function pick(id: string) {
    if (id === "+add") return onAddCluster?.();
    setBusy(true);
    setError("");
    try {
      const { requestTimeoutSec: r, connectTimeoutSec: c } = getSettings();
      const next = await (id === "demo" ? api.connectDemo() : api.connect(id, r, c));
      if (id !== "demo") try { localStorage.setItem("kv.lastCluster", id); } catch { /* storage blocked */ }
      onSwitched?.(next);
    } catch (e) {
      setError(String(e));
      toastError({ title: t("toast.switchFailed"), description: String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="pill switch inline-flex items-center gap-[8px] px-[12px] py-[5px] rounded-pill bg-track text-muted text-base">
      {t("cluster.label")}
      <Dropdown
        bare
        label={t("cluster.select")}
        value={current}
        disabled={busy}
        onChange={pick}
        options={[
          ...(!current ? [{ value: "", label: info.cluster }] : []),
          ...list.map((c) => ({ value: c.id, label: c.name })),
          { value: "demo", label: t("cluster.demo") },
          { value: "+add", label: t("cluster.addCluster") },
        ]}
      />
      · {info.brokers} {info.brokers === 1 ? t("cluster.brokerOne") : t("cluster.brokerOther")}
      {error && (
        <b className="bad font-semibold max-w-[240px] overflow-hidden text-ellipsis whitespace-nowrap" role="alert" title={error}>
          {error}
        </b>
      )}
    </span>
  );
}
