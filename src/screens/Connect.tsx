import { useEffect, useState } from "react";
import * as api from "../api";
import type { ClusterInfo, Mechanism, SavedCluster, Security } from "../api";

const SECURITY_LABEL: Record<Security, string> = { plaintext: "Plaintext", ssl: "SSL", saslPlaintext: "SASL Plaintext", saslSsl: "SASL SSL" };
const MECHANISM_LABEL: Record<Mechanism, string> = { plain: "PLAIN", scramSha256: "SCRAM-SHA-256", scramSha512: "SCRAM-SHA-512" };
const isSasl = (s: Security) => s === "saslPlaintext" || s === "saslSsl";
const serversOk = (v: string) => v.split(",").every((s) => /^[^\s:,]+:\d{1,5}$/.test(s.trim()));

interface Draft {
  id: string;
  name: string;
  bootstrapServers: string;
  security: Security;
  mechanism: Mechanism;
  username: string;
  password: string;
}

const blank: Draft = { id: "", name: "", bootstrapServers: "", security: "plaintext", mechanism: "plain", username: "", password: "" };

function ClusterForm({ draft: initial, onSaved, onCancel }: { draft: Draft; onSaved: () => void; onCancel: () => void }) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editing = d.id !== "";
  const sasl = isSasl(d.security);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const serversBad = d.bootstrapServers.trim() !== "" && !serversOk(d.bootstrapServers);
  const valid = d.name.trim() !== "" && serversOk(d.bootstrapServers.trim());

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError("");
    const cluster = {
      ...(editing && { id: d.id }),
      name: d.name.trim(),
      bootstrapServers: d.bootstrapServers.split(",").map((s) => s.trim()).join(","),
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
    <form className="card form" onSubmit={save}>
      <h3>{editing ? "Edit cluster" : "Add cluster"}</h3>
      <label>
        Name
        <input className="field" value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="prod-eu-1" autoFocus />
      </label>
      <div className="f">
        <label>
          Bootstrap servers
          <input className="field mono" value={d.bootstrapServers} onChange={(e) => set("bootstrapServers", e.target.value)} placeholder="broker1:9092, broker2:9092" />
        </label>
        {serversBad && <small className="bad">Use host:port, comma separated.</small>}
      </div>
      <label>
        Security
        <select className="field" value={d.security} onChange={(e) => set("security", e.target.value as Security)}>
          {Object.entries(SECURITY_LABEL).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      {sasl && (
        <>
          <label>
            Mechanism
            <select className="field" value={d.mechanism} onChange={(e) => set("mechanism", e.target.value as Mechanism)}>
              {Object.entries(MECHANISM_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label>
            Username
            <input className="field" value={d.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />
          </label>
          <div className="f">
            <label>
              Password
              <input className="field" type="password" value={d.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" placeholder={editing ? "••••••••" : ""} />
            </label>
            <small>{editing ? "Leave blank to keep the saved password." : "Stored in the OS keychain, never in a file."}</small>
          </div>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button className="btn primary" type="submit" disabled={!valid || saving}>
          Save
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function Connect({ onConnected }: { onConnected: (info: ClusterInfo) => void }) {
  const [clusters, setClusters] = useState<SavedCluster[]>([]);
  const [form, setForm] = useState<Draft | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null); // cluster id, or "demo"
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

  const reload = () => api.listClusters().then(setClusters, (e) => setError({ id: "", text: String(e) }));
  useEffect(() => void reload(), []);

  async function open(id: string, start: () => Promise<ClusterInfo>) {
    setConnecting(id);
    setError(null);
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
  const errorFor = (id: string) => error?.id === id && <p className="error" role="alert">{error.text}</p>;

  return (
    <main className="connect">
      <header className="hero">
        <h1>Connect to a cluster</h1>
        <p>Read-only: this app never produces, commits offsets or changes topics.</p>
      </header>

      <section className="clusters" aria-label="Saved clusters">
        {clusters.length === 0 && <p className="empty">No saved clusters yet.</p>}
        {clusters.map((c) => (
          <div className="card cluster" key={c.id}>
            <div className="info">
              <h3>{c.name}</h3>
              <span className="mono servers">{c.bootstrapServers}</span>
            </div>
            <span className="state">{SECURITY_LABEL[c.security]}</span>
            <div className="row">
              <button className="btn primary" aria-label={`Connect ${c.name}`} disabled={busy} onClick={() => open(c.id, () => api.connect(c.id))}>
                {connecting === c.id ? "Connecting…" : "Connect"}
              </button>
              <button className="btn" aria-label={`Edit ${c.name}`} disabled={busy} onClick={() => setForm({ ...blank, ...c, mechanism: c.mechanism ?? "plain", username: c.username ?? "" })}>
                Edit
              </button>
              {confirming === c.id ? (
                <button className="btn danger" aria-label={`Confirm delete ${c.name}`} onClick={() => remove(c.id)} onBlur={() => setConfirming(null)} autoFocus>
                  Confirm delete
                </button>
              ) : (
                <button className="btn" aria-label={`Delete ${c.name}`} disabled={busy} onClick={() => setConfirming(c.id)}>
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
        <div className="row">
          <button className="btn" onClick={() => setForm(blank)}>
            Add cluster
          </button>
        </div>
      )}

      <footer className="demo">
        <div>
          <b>No cluster at hand?</b>
          <span> Explore the app with generated data.</span>
        </div>
        <button className="btn" disabled={busy} onClick={() => open("demo", api.connectDemo)}>
          {connecting === "demo" ? "Opening…" : "Open demo cluster"}
        </button>
        {errorFor("demo")}
      </footer>
    </main>
  );
}
