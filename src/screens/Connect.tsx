import { useEffect, useState } from "react";
import * as api from "../lib/api";
import { Dropdown } from "../components/Dropdown";
import { getSettings } from "../lib/settings";
import { t, useLocale } from "../lib/i18n";
import { SettingsButton } from "./Settings";
import type { ClusterInfo, Mechanism, SavedCluster, Security } from "../lib/api";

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
  useLocale();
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
      <h3>{editing ? t("connect.titleEdit") : t("connect.titleAdd")}</h3>
      <label className="block [font:var(--label-font)] text-muted">
        {t("connect.name")}
        <input className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-lg block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" value={d.name} onChange={(e) => set("name", e.target.value)} placeholder={t("connect.placeholderName")} autoFocus />
      </label>
      <div className="f" role="group" aria-labelledby="brokers-label">
        <span id="brokers-label" className="brokers-label block [font:var(--label-font)] text-muted">{t("connect.bootstrapServers")}</span>
        {d.brokers.map((b, i) => (
          <div className="row broker flex items-center gap-[8px] !mb-[6px]" key={i}>
            <input
              className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-lg mono block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 flex-1"
              aria-label={t("connect.brokerRow", { n: i + 1 })}
              value={b}
              onChange={(e) => setBroker(i, e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              placeholder="broker:9092"
            />
            {d.brokers.length > 1 && (
              <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" type="button" aria-label={t("connect.removeBroker", { n: i + 1 })} onClick={() => set("brokers", d.brokers.filter((_, j) => j !== i))}>
                ×
              </button>
            )}
          </div>
        ))}
        {serversBad && <small className="bad">{t("connect.brokerHint")}</small>}
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text !mt-[4px]" type="button" onClick={() => set("brokers", [...d.brokers, ""])}>
          {t("connect.addBroker")}
        </button>
      </div>
      <label className="block [font:var(--label-font)] text-muted">
        {t("connect.security")}
        <Dropdown
          label={t("connect.security")} className="field !mt-[6px] w-full !rounded-pill !p-[7px_12px] !text-lg"
          value={d.security}
          options={Object.entries(SECURITY_LABEL).map(([value, label]) => ({ value, label }))}
          onChange={(v) => set("security", v as Security)}
        />
      </label>
      {sasl && (
        <>
          <label className="block [font:var(--label-font)] text-muted">
            {t("connect.mechanism")}
            <Dropdown
            label={t("connect.mechanism")}className="field !mt-[6px] w-full !rounded-pill !p-[7px_12px] !text-lg" 
            value={d.mechanism} 
            options={Object.entries(MECHANISM_LABEL).map(([value, label]) => ({ value, label }))} 
            onChange={(v) => set("mechanism", v as Mechanism)} 
            />
          </label>
          <label className="block [font:var(--label-font)] text-muted">
            {t("connect.username")}
            <input className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-lg block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" value={d.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />
          </label>
          <div className="f">
            <label className="block [font:var(--label-font)] text-muted">
              {t("connect.password")}
              <input className="field !mt-[6px] [font-family:inherit] [font-weight:inherit] [font-style:inherit] [line-height:inherit] text-lg block w-full p-[7px_12px] rounded-pill [border:var(--pill-border)] bg-panel text-text placeholder:text-muted placeholder:opacity-[0.7] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2" type="password" value={d.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" placeholder={editing ? "••••••••" : ""} />
            </label>
            <small>{editing ? t("connect.passwordKeep") : t("connect.passwordStored")}</small>
          </div>
        </>
      )}
      {error && (
        <p className="error text-bad text-base [overflow-wrap:anywhere]" role="alert">
          {error}
        </p>
      )}
      <div className="row flex items-center gap-[8px]">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--text)] bg-text text-bg" type="submit" disabled={!valid || saving}>
          {t("connect.save")}
        </button>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" type="button" onClick={onCancel}>
          {t("connect.cancel")}
        </button>
      </div>
    </form>
  );
}

export default function Connect({ onConnected, startAdding = false }: { onConnected: (info: ClusterInfo) => void; startAdding?: boolean }) {
  useLocale();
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
  const errorFor = (id: string) => error?.id === id && <p className="error col-span-full text-bad text-base [overflow-wrap:anywhere]" role="alert">{error.text}</p>;

  return (
    <main className="connect grid gap-[18px] w-[min(640px,100%)] p-[56px_28px_40px] ![margin:0_auto]">
      <header className="hero">
        <div className="hero-top">
          <h1>{t("connect.title")}</h1>
          <SettingsButton />
        </div>
        <p className="text-muted !mt-[6px]">{t("connect.readOnlyNote")}</p>
      </header>

      <section className="clusters grid gap-[10px]" aria-label={t("connect.savedClusters")}>
        {clusters.length === 0 && <p className="empty text-muted">{t("connect.noSaved")}</p>}
        {clusters.map((c) => (
          <div className="card cluster grid grid-cols-[1fr_auto] items-center gap-[10px_12px] px-[16px] py-[14px] bg-panel [border:var(--card-border)] rounded-card [box-shadow:var(--shadow)]" key={c.id}>
            <div className="info grid gap-[3px] min-w-0">
              <h3>{c.name}</h3>
              <span className="mono servers font-mono tabular-nums text-muted text-sm overflow-hidden text-ellipsis whitespace-nowrap">{c.bootstrapServers}</span>
            </div>
            <span className="state text-2xs px-[9px] py-[2px] rounded-[99px] font-semibold whitespace-nowrap bg-chip-off text-muted">{SECURITY_LABEL[c.security]}</span>
            <div className="row flex items-center gap-[8px] col-span-full !mt-[2px]">
              <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--text)] bg-text text-bg" aria-label={t("connect.connectNamed", { name: c.name })} disabled={busy} onClick={() => open(c.id, () => api.connect(c.id, getSettings().requestTimeoutSec, getSettings().connectTimeoutSec))}>
                {connecting === c.id ? t("connect.connecting") : t("connect.connect")}
              </button>
              <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" aria-label={t("connect.editNamed", { name: c.name })} disabled={busy} onClick={() => setForm({ ...blank, ...c, brokers: c.bootstrapServers.split(",").map((x) => x.trim()), mechanism: c.mechanism ?? "plain", username: c.username ?? "" })}>
                {t("connect.edit")}
              </button>
              {confirming === c.id ? (
                <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" aria-label={t("connect.confirmDeleteNamed", { name: c.name })} onClick={() => remove(c.id)} onBlur={() => setConfirming(null)} autoFocus>
                  {t("connect.confirmDelete")}
                </button>
              ) : (
                <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" aria-label={t("connect.deleteNamed", { name: c.name })} disabled={busy} onClick={() => setConfirming(c.id)}>
                  {t("connect.delete")}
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
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setForm(blank)}>
            {t("connect.addClusterButton")}
          </button>
        </div>
      )}

      <footer className="demo grid grid-cols-[1fr_auto] items-center gap-[8px_16px] pt-[18px] [border-top:var(--bar-border)] text-muted !mt-[8px]">
        <div>
          <b className="text-text font-semibold">{t("connect.noCluster")}</b>
          <span>{t("connect.demoHint")}</span>
        </div>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" disabled={busy} onClick={() => open("demo", api.connectDemo)}>
          {connecting === "demo" ? t("connect.opening") : t("connect.openDemo")}
        </button>
        {errorFor("demo")}
      </footer>
    </main>
  );
}
