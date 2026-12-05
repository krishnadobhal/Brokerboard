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
    <span className="pill switch inline-flex items-center gap-[8px] px-[12px] py-[5px] rounded-pill [border:var(--pill-border)] bg-panel text-muted text-[13px]">
      cluster
      <select className="[font-family:inherit] [font-size:inherit] [font-style:inherit] [line-height:inherit] [font-weight:600] text-text bg-transparent [border:0] rounded-[4px] p-[0_2px] cursor-pointer hover:bg-track focus-visible:bg-track" aria-label="Cluster" value={current} disabled={busy} onChange={(e) => pick(e.target.value)}>
        {!current && <option className="bg-panel text-text" value="">{info.cluster}</option>}
        {list.map((c) => (
          <option className="bg-panel text-text" key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
        <option className="bg-panel text-text" value="demo">demo</option>
        <option className="bg-panel text-text" value="+add">Add cluster…</option>
      </select>
      · {info.brokers} {info.brokers === 1 ? "broker" : "brokers"}
      {error && (
        <b className="bad font-semibold max-w-[240px] overflow-hidden text-ellipsis whitespace-nowrap" role="alert" title={error}>
          {error}
        </b>
      )}
    </span>
  );
}
