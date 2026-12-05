import { useEffect, useState } from "react";
import * as api from "../api";
import { getSettings } from "../settings";
import { SettingsButton } from "./Settings";
import type { ClusterInfo, Mechanism, SavedCluster, Security } from "../api";

const SECURITY_LABEL: Record<Security, string> = { plaintext: "Plaintext", ssl: "SSL", saslPlaintext: "SASL Plaintext", saslSsl: "SASL SSL" };
const MECHANISM_LABEL: Record<Mechanism, string> = { plain: "PLAIN", scramSha256: "SCRAM-SHA-256", scramSha512: "SCRAM-SHA-512" };
const isSasl = (s: Security) => s === "saslPlaintext" || s === "saslSsl";
const brokerOk = (s: string) => /^[^\s:,]+:\d{1,5}$/.test(s.trim());

interface Draft {
  id: string;
  name: string;
  brokers: string[]; // one host:port per row; saved as a comma-joined bootstrapServers
  security: Security;
  mechanism: Mechanism;
  username: string;
  password: string;
}

const blank: Draft = { id: "", name: "", brokers: [""], security: "plaintext", mechanism: "plain", username: "", password: "" };

function ClusterForm({ draft: initial, onSaved, onCancel }: { draft: Draft; onSaved: () => void; onCancel: () => void }) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editing = d.id !== "";
  const sasl = isSasl(d.security);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const filled = d.brokers.map((b) => b.trim()).filter(Boolean);
  const serversBad = filled.some((b) => !brokerOk(b));
  const valid = d.name.trim() !== "" && filled.length > 0 && !serversBad;
  // a pasted "a:9092, b:9092" becomes one row per entry
  const setBroker = (i: number, v: string) => set("brokers", d.brokers.flatMap((b, j) => (j === i ? v.split(",").map((x) => x.trim()) : [b])));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError("");
    const cluster = {
      ...(editing && { id: d.id }),
      name: d.name.trim(),
      bootstrapServers: filled.join(","),
      security: d.security,
      ...(sasl && { mechanism: d.mechanism, username: d.username.trim() }),
    };
    try {
      await api.saveCluster(cluster, sasl ? d.password : undefined);
      onSaved();
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  }

  return (
    <form className="card form grid gap-[14px] px-[16px] py-[14px] bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)]" onSubmit={save}>
      <h3>{editing ? "Edit cluster" : "Add cluster"}</h3>
      <label className="block [font:var(--label-font)] text-muted">
        Name
        <input className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-[14px] block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="prod-eu-1" autoFocus />
      </label>
      <div className="f" role="group" aria-labelledby="brokers-label">
        <span id="brokers-label" className="brokers-label block [font:var(--label-font)] text-muted">Bootstrap servers</span>
        {d.brokers.map((b, i) => (
          <div className="row broker flex items-center gap-[8px] !mb-[6px]" key={i}>
            <input
              className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-[14px] mono block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 flex-1"
              aria-label={`Broker ${i + 1}`}
              value={b}
              onChange={(e) => setBroker(i, e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              placeholder="broker:9092"
            />
            {d.brokers.length > 1 && (
              <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" type="button" aria-label={`Remove broker ${i + 1}`} onClick={() => set("brokers", d.brokers.filter((_, j) => j !== i))}>
                ×
              </button>
            )}
          </div>
        ))}
        {serversBad && <small className="bad">Use host:port, one per row.</small>}
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text !mt-[4px]" type="button" onClick={() => set("brokers", [...d.brokers, ""])}>
          + Add broker
        </button>
      </div>
      <label className="block [font:var(--label-font)] text-muted">
        Security
        <select className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-[14px] block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" value={d.security} onChange={(e) => set("security", e.target.value as Security)}>
          {Object.entries(SECURITY_LABEL).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      {sasl && (
        <>
          <label className="block [font:var(--label-font)] text-muted">
            Mechanism
            <select className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-[14px] block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" value={d.mechanism} onChange={(e) => set("mechanism", e.target.value as Mechanism)}>
              {Object.entries(MECHANISM_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="block [font:var(--label-font)] text-muted">
            Username
            <input className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-[14px] block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" value={d.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />
          </label>
          <div className="f">
            <label className="block [font:var(--label-font)] text-muted">
              Password
              <input className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-[14px] block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" type="password" value={d.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" placeholder={editing ? "••••••••" : ""} />
            </label>
            <small>{editing ? "Leave blank to keep the saved password." : "Stored in the OS keychain, never in a file."}</small>
          </div>
        </>
      )}
      {error && (
        <p className="error text-bad text-[13px] [overflow-wrap:anywhere]" role="alert">
          {error}
        </p>
      )}
      <div className="row flex items-center gap-[8px]">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--text)] bg-text text-bg" type="submit" disabled={!valid || saving}>
          Save
        </button>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function Connect({ onConnected, startAdding = false }: { onConnected: (info: ClusterInfo) => void; startAdding?: boolean }) {
  const [clusters, setClusters] = useState<SavedCluster[]>([]);
  const [form, setForm] = useState<Draft | null>(startAdding ? blank : null);
  const [connecting, setConnecting] = useState<string | null>(null); // cluster id, or "demo"
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

  const reload = () => api.listClusters().then(setClusters, (e) => setError({ id: "", text: String(e) }));
  useEffect(() => void reload(), []);

  async function open(id: string, start: () => Promise<ClusterInfo>) {
    setConnecting(id);
    setError(null);
    if (id !== "demo") try { localStorage.setItem("kv.lastCluster", id); } catch { /* storage blocked */ }
    try {
      onConnected(await start());
    } catch (e) {
      setError({ id, text: String(e) });
      setConnecting(null);
    }
  }

  async function remove(id: string) {
    setConfirming(null);
    try {
      await api.deleteCluster(id);
      await reload();
    } catch (e) {
      setError({ id, text: String(e) });
    }
  }

  const busy = connecting !== null;
  const errorFor = (id: string) => error?.id === id && <p className="error col-span-full text-bad text-[13px] [overflow-wrap:anywhere]" role="alert">{error.text}</p>;

  return (
    <main className="connect grid gap-[18px] w-[min(640px,100%)] p-[56px_28px_40px] ![margin:0_auto]">
      <header className="hero">
        <div className="hero-top">
          <h1>Connect to a cluster</h1>
          <SettingsButton />
        </div>
        <p className="text-muted !mt-[6px]">Read-only: this app never produces, commits offsets or changes topics.</p>
      </header>

      <section className="clusters grid gap-[10px]" aria-label="Saved clusters">
        {clusters.length === 0 && <p className="empty text-muted">No saved clusters yet.</p>}
        {clusters.map((c) => (
          <div className="card cluster grid grid-cols-[1fr_auto] items-center gap-[10px_12px] px-[16px] py-[14px] bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)]" key={c.id}>
            <div className="info grid gap-[3px] min-w-0">
              <h3>{c.name}</h3>
              <span className="mono servers font-mono tabular-nums text-muted text-[12.5px] overflow-hidden text-ellipsis whitespace-nowrap">{c.bootstrapServers}</span>
            </div>
            <span className="state text-[11px] px-[9px] py-[2px] rounded-[99px] font-semibold whitespace-nowrap bg-chip-off text-muted">{SECURITY_LABEL[c.security]}</span>
            <div className="row flex items-center gap-[8px] col-span-full !mt-[2px]">
              <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--text)] bg-text text-bg" aria-label={`Connect ${c.name}`} disabled={busy} onClick={() => open(c.id, () => api.connect(c.id, getSettings().requestTimeoutSec, getSettings().connectTimeoutSec))}>
                {connecting === c.id ? "Connecting…" : "Connect"}
              </button>
              <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" aria-label={`Edit ${c.name}`} disabled={busy} onClick={() => setForm({ ...blank, ...c, brokers: c.bootstrapServers.split(",").map((x) => x.trim()), mechanism: c.mechanism ?? "plain", username: c.username ?? "" })}>
                Edit
              </button>
              {confirming === c.id ? (
                <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" aria-label={`Confirm delete ${c.name}`} onClick={() => remove(c.id)} onBlur={() => setConfirming(null)} autoFocus>
                  Confirm delete
                </button>
              ) : (
                <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" aria-label={`Delete ${c.name}`} disabled={busy} onClick={() => setConfirming(c.id)}>
                  Delete
                </button>
              )}
            </div>
            {errorFor(c.id)}
          </div>
        ))}
      </section>

      {form ? (
        <ClusterForm
          key={form.id || "new"}
          draft={form}
          onCancel={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            reload();
          }}
        />
      ) : (
        <div className="row flex items-center gap-[8px]">
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setForm(blank)}>
            Add cluster
          </button>
        </div>
      )}

      <footer className="demo grid grid-cols-[1fr_auto] items-center gap-[8px_16px] pt-[18px] [border-top:var(--bar-border)] text-muted !mt-[8px]">
        <div>
          <b className="text-text font-semibold">No cluster at hand?</b>
          <span> Explore the app with generated data.</span>
        </div>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-[13px] leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" disabled={busy} onClick={() => open("demo", api.connectDemo)}>
          {connecting === "demo" ? "Opening…" : "Open demo cluster"}
        </button>
        {errorFor("demo")}
      </footer>
    </main>
  );
}
