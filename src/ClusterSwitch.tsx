import { useEffect, useState } from "react";
import * as api from "./api";
import type { ClusterInfo, SavedCluster } from "./api";
import { getSettings } from "./settings";

export interface SwitchProps {
  onSwitched?: (info: ClusterInfo) => void;
  onAddCluster?: () => void;
}

/** Top-bar cluster pill: a native select to jump to another saved cluster, the demo, or the add form. */
export default function ClusterSwitch({ info, onSwitched, onAddCluster }: SwitchProps & { info: ClusterInfo }) {
  const [list, setList] = useState<SavedCluster[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => void api.listClusters().then((l) => setList(Array.isArray(l) ? l : []), () => {}), []);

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
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="pill switch">
      cluster
      <select aria-label="Cluster" value={current} disabled={busy} onChange={(e) => pick(e.target.value)}>
        {!current && <option value="">{info.cluster}</option>}
        {list.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
        <option value="demo">demo</option>
        <option value="+add">Add cluster…</option>
      </select>
      · {info.brokers} {info.brokers === 1 ? "broker" : "brokers"}
      {error && (
        <b className="bad" role="alert" title={error}>
          {error}
        </b>
      )}
    </span>
  );
}
