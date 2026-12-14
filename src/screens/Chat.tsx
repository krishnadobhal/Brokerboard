import { useEffect, useReducer, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import * as api from "../lib/api";
import type { ChatContext, ChatErrorCode, ChatSelector } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { getSettings, setSettings, useSettings } from "../lib/settings";
import { chatReducer, type Item } from "../utils/chat";
import { parseChatLink, type ChatLink } from "../utils/chatLinks";
import { SettingsButton } from "./Settings";
import { Button } from "../components/Button";
import { CascadeMenu, type CascadeRow } from "../components/CascadeMenu";
import { Input } from "../components/Input";
import { Modal } from "../components/Modal";
import { Switch } from "../components/Switch";

const RETRY: ChatErrorCode[] = ["agent_timeout", "agent_crashed", "agent_start_failed"];
const SETTINGS: ChatErrorCode[] = ["agent_not_found", "agent_auth_required", "agent_start_failed"];
const AGENTS = [{ value: "claude", label: "Claude" }, { value: "codex", label: "Codex" }];
const TOOL = { running: "text-muted", done: "text-ok", failed: "text-bad" };

const IDLE_MS = 10_000;
/** Sent as a hidden turn in the live chat; the answer becomes the input placeholder and never enters the transcript. */
const SUGGEST_PROMPT = "Without using any tools, reply with one short follow-up question (at most 12 words) the user is likely to ask next, in the language of their last message. Output only the question.";
const tidy = (x: string) => (x.trim().split("\n")[0] ?? "").replace(/^["'`\s]+|["'`\s]+$/g, "").slice(0, 120);

/** The prompt an error belongs to: the nearest user message before it. */
const promptFor = (items: Item[], i: number) => { for (let j = i - 1; j >= 0; j--) { const x = items[j]; if (x.k === "user") return x.text; } return ""; };

/** Assistant chat screen. Mounted while the assistant is enabled and a cluster is connected; `hidden` keeps the chat alive while another screen shows. Unmounting ends the chat. */
export default function Chat({ cluster, context, hidden, onLink }: { cluster: string; context: ChatContext; hidden: boolean; onLink: (l: ChatLink) => void }) {
  useLocale();
  const s = useSettings();
  const [items, dispatch] = useReducer(chatReducer, []);
  const [busy, setBusy] = useState(false);
  const [payloads, setPayloads] = useState(s.assistantPayloadsDefault);
  const [text, setText] = useState("");
  const id = useRef<string | null>(null);
  const stop = useRef(false); // Stop pressed during the current send
  const gen = useRef(0); // bumped by New chat and unmount: a start still pending then belongs to nobody
  const dflt = useRef(s.assistantPayloadsDefault);
  dflt.current = s.assistantPayloadsDefault;
  const live = useRef(payloads);
  live.current = payloads;
  const ctx = useRef(context);
  ctx.current = context;
  const [sel, setSel] = useState<ChatSelector[] | null>(null); // the agent's model and effort dropdowns; null until it has reported
  const [switchTo, setSwitchTo] = useState<string | null>(null); // provider waiting for the "ends this chat" confirmation
  const owner = useRef<string>(""); // provider of the open chat
  const opening = useRef<Promise<string | null> | null>(null); // start + prepare in flight
  const [hint, setHint] = useState(""); // suggested next prompt, shown as the placeholder
  const sug = useRef<{ text: string; end: () => void } | null>(null); // the hidden suggestion turn in flight
  const pend = useRef<Promise<void>>(Promise.resolve());
  const endSug = () => { const x = sug.current; sug.current = null; x?.end(); };

  useEffect(() => {
    const un = api.onChatEvent((m) => {
      if (m.chatId !== id.current) return;
      if (m.kind === "config") return setSel(m.selectors);
      const x = sug.current;
      if (x && m.kind !== "ended") { // hidden turn: collect the answer, keep it out of the transcript
        if (m.kind === "delta") x.text += m.text;
        if (m.kind === "done" || m.kind === "error") { if (m.kind === "done" && m.stopReason === "end_turn") setHint(tidy(x.text)); endSug(); }
        return;
      }
      dispatch({ type: "event", e: m });
      if (m.kind === "done" || m.kind === "error") setBusy(false);
      if (m.kind === "ended") (endSug(), gen.current++, id.current = null, setBusy(false), setSel(null), setPayloads(dflt.current)); // consent is per chat
    }).catch(() => () => {});
    return () => { gen.current++; opening.current = null; void un.then((f) => f()); if (id.current) void api.chatEnd(id.current).catch(() => {}); };
  }, []);

  const suggest = async () => {
    const chat = id.current;
    if (!chat || sug.current) return;
    let end = () => {};
    pend.current = new Promise<void>((r) => (end = r));
    sug.current = { text: "", end };
    try { await api.chatSend(chat, SUGGEST_PROMPT, ctx.current); } catch { endSug(); }
  };
  // 10 s of quiet after an answer, nothing typed: ask the agent for a next prompt (once per answer)
  useEffect(() => {
    if (hidden || busy || text || hint || id.current === null || items.at(-1)?.k !== "ai") return;
    const h = setTimeout(() => void suggest(), IDLE_MS);
    return () => clearTimeout(h);
  }, [hidden, busy, text, hint, items]);

  /** Register the chat and start its agent (the saved model and effort go with it). Resolves to the chat id, or null when New chat or unmount came first. */
  const open = () => {
    const mine = gen.current;
    const p = (async () => {
      const cfg = getSettings();
      const agent = cfg.assistantAgent;
      const started = (await api.chatStart(cluster, agent, cfg.assistantCommands[agent], cfg.assistantOffsetAtTime)).chatId;
      if (gen.current !== mine) return void api.chatEnd(started).catch(() => {}), null; // New chat or unmount came first
      id.current = started;
      owner.current = agent;
      await api.chatPayloads(started, live.current); // read after the await: the toggle may have flipped while starting
      if (gen.current !== mine) return null;
      await api.chatPrepare(started, cfg.assistantModels[agent], cfg.assistantEfforts[agent]).catch(() => {}); // a failed start shows when the user sends
      return gen.current === mine ? started : null;
    })();
    opening.current = p;
    const done = () => { if (opening.current === p) opening.current = null; };
    p.then(done, done);
    return p;
  };
  // the agent starts when the screen is first shown, so its model and effort lists are ready
  useEffect(() => { if (!hidden && !id.current && !opening.current) void open().catch(() => {}); }, [hidden]);

  const sending = useRef(false); // one submission at a time, also while it waits for the hidden suggestion
  const send = async (msg: string, retry = false) => {
    if (!msg.trim() || sending.current) return;
    sending.current = true;
    try { await submit(msg, retry); } finally { sending.current = false; }
  };
  const submit = async (msg: string, retry: boolean) => {
    setHint("");
    const mine = gen.current;
    if (sug.current) await pend.current; // one prompt at a time: let the hidden turn finish
    if (gen.current !== mine) return; // New chat came first: the prompt must not reach the replacement chat
    if (!retry) dispatch({ type: "user", text: msg });
    setText("");
    setBusy(true);
    stop.current = false;
    try {
      if (opening.current || !id.current) {
        await (opening.current ?? open());
        if (gen.current !== mine || !id.current) return;
      }
      if (stop.current) return setBusy(false); // Stop came before the prompt could be sent
      const sent = id.current;
      await api.chatSend(sent, msg, ctx.current);
      if (stop.current && gen.current === mine) void api.chatCancel(sent).catch(() => {}); // the first cancel may have overtaken the send
    } catch (e) {
      if (gen.current !== mine) return;
      setBusy(false);
      dispatch({ type: "fail", code: (e as { code?: ChatErrorCode })?.code ?? "internal", detail: (e as { message?: string })?.message });
    }
  };
  const newChat = () => {
    endSug();
    setHint("");
    if (id.current) void api.chatEnd(id.current).catch(() => {});
    id.current = null;
    gen.current++;
    dispatch({ type: "reset" });
    setBusy(false);
    setSel(null);
    setPayloads(s.assistantPayloadsDefault);
    if (!hidden) void open().catch(() => {});
  };
  const switchAgent = (a: string) => { setSwitchTo(null); setSettings({ assistantAgent: a as typeof s.assistantAgent }); newChat(); };
  const pickConfig = async (category: ChatSelector["category"], value: string) => {
    const chat = id.current;
    const agent = owner.current; // the chat's own provider: Settings may switch it while we wait
    if (!chat) return;
    if (sug.current) await pend.current; // the backend refuses a change while the hidden suggestion turn runs
    try { await api.chatSetConfig(chat, category, value); } catch { return; } // refused: keep the saved choice
    if (id.current !== chat) return;
    const k = category === "model" ? "assistantModels" : "assistantEfforts";
    setSettings({ [k]: { ...getSettings()[k], [agent]: value } });
  };
  /** Provider, then the agent's Model and Effort. A row is left out when the agent lacks that setting, and disabled until the agent reports its list. */
  const rows: CascadeRow[] = [{ key: "provider", label: t("chat.provider"), value: s.assistantAgent, options: AGENTS }];
  for (const category of ["model", "effort"] as const) {
    const x = sel?.find((v) => v.category === category);
    if (sel && !x) continue;
    const saved = (category === "model" ? s.assistantModels : s.assistantEfforts)[s.assistantAgent];
    rows.push({ key: category, label: t(`chat.${category}` as LocaleKey), value: x?.current ?? saved, disabled: !x,
      options: x ? x.options.map((o) => ({ value: o.value, label: o.name })) : [{ value: saved, label: saved || "…" }] });
  }
  const pickRow = (key: string, value: string) => key === "provider" ? (items.length ? setSwitchTo(value) : switchAgent(value)) : pickConfig(key as ChatSelector["category"], value);
  const summary = rows.map((r) => r.options.find((o) => o.value === r.value)?.label ?? r.value).filter(Boolean).join(" · ");
  const flip = (on: boolean) => { setPayloads(on); if (id.current) void api.chatPayloads(id.current, on).catch(() => {}); };

  const SUGGEST = ["chat.s1", "chat.s2", "chat.s3"] as const;
  return (
    <div hidden={hidden} className={`${hidden ? "hidden" : "grid"} fixed top-[96px] bottom-0 left-[48px] right-0 grid-cols-[minmax(0,1fr)_280px] max-[900px]:grid-cols-1 max-[900px]:grid-rows-[minmax(0,1fr)_auto] bg-bg`}>
      <section className="flex flex-col min-w-0 min-h-0" aria-label={t("chat.title")}>
        <header className="flex items-center gap-[10px] px-[24px] pt-[14px] pb-[12px]">
          <h1 className="!text-title font-semibold">{t("chat.title")}</h1>
          <span className="inline-flex items-center gap-[6px] rounded-pill [border:var(--pill-border)] bg-panel px-[10px] py-[2px] text-xs text-muted"><i className="w-[6px] h-[6px] rounded-full bg-ok" />{t("chat.readOnly")}</span>
          <div className="!ml-auto flex flex-wrap items-center justify-end gap-[8px]">
            <CascadeMenu summary={summary} rows={rows} disabled={busy} onPick={pickRow} />
            <Button className="!rounded-[8px] !px-[10px]" onClick={newChat}>{t("chat.newChat")}</Button>
          </div>
        </header>
        <div className="flex-1 overflow-auto px-[24px] pb-[16px]" aria-live="polite">
          <div className="max-w-[720px] !mx-auto flex flex-col gap-[18px]">
            {items.length === 0 && <p className="text-muted text-base">{t("chat.empty")}</p>}
            {items.map((it, i) =>
              it.k === "user" ? <p key={i} className="self-end max-w-[80%] rounded-card bg-track px-[12px] py-[8px] text-md [overflow-wrap:anywhere]">{it.text}</p>
              : it.k === "ai" ? (
                <div key={i} className="text-md [overflow-wrap:anywhere] flex flex-col gap-[8px]">
                  <div className="flex flex-wrap gap-[4px]">
                    {it.tools.map((x) => <span key={x.id} className={`rounded-pill bg-chip px-[9px] py-[2px] text-xs font-mono ${TOOL[x.state]}`}>{x.name} · {t(`chat.tool.${x.state}` as LocaleKey)}</span>)}
                  </div>
                  <Markdown remarkPlugins={[remarkGfm]} urlTransform={(u) => u} components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ href, children }) => { const l = href ? parseChatLink(href) : null; return l ? <button type="button" className="border-0 bg-transparent p-0 text-accent underline cursor-pointer font-ui text-md" onClick={() => onLink(l)}>{children}</button> : <span>{children}</span>; } }}>{it.text}</Markdown>
                </div>
              ) : it.k === "note" ? <p key={i} className="self-center text-muted text-xs">{t("chat.ended")}</p>
              : (
                <div key={i} role="alert" className="text-bad text-base flex items-center gap-[10px]">
                  <span>{t(`chat.error.${it.code}` as LocaleKey)}{it.detail && <small className="block !mt-[2px] font-mono text-xs text-muted break-all">{it.detail}</small>}</span>
                  {RETRY.includes(it.code) && <Button variant="small" onClick={() => send(promptFor(items, i), true)}>{t("chat.retry")}</Button>}
                  {SETTINGS.includes(it.code) && <SettingsButton group="Assistant" />}
                </div>
              ))}
            {busy && (() => {
              const l = items.at(-1);
              const run = l?.k === "ai" ? l.tools.filter((x) => x.state === "running").at(-1) : undefined;
              const label = run ? t("chat.calling", { name: run.name }) : !l || l.k === "user" || (l.k === "ai" && !l.text) ? `${t("chat.thinking")}…` : "";
              return label && (
                <div role="status" className="flex items-center gap-[8px] text-muted text-base">
                  <span className="inline-flex gap-[4px]" aria-hidden>
                    {[0, 1, 2].map((n) => <i key={n} className="w-[5px] h-[5px] rounded-full bg-muted motion-safe:animate-[dots_1.2s_ease-in-out_infinite]" style={{ animationDelay: `${n * 0.15}s` }} />)}
                  </span>
                  {label}
                </div>
              );
            })()}
          </div>
        </div>
        <form className="max-w-[720px] w-full !mx-auto px-[24px] pb-[18px] box-content flex gap-[8px]" onSubmit={(e) => (e.preventDefault(), !busy && send(text))}>
          <div className="relative flex-1 min-w-0 flex">
            <Input className="flex-1 min-w-0 pr-[44px]" aria-label={t("chat.placeholder")} aria-keyshortcuts={hint ? "Tab" : undefined} placeholder={hint || t("chat.placeholder")} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Tab" && !e.shiftKey && !text && hint) (e.preventDefault(), setText(hint), setHint("")); }} />
            {hint && !text && <kbd className="absolute right-[8px] top-1/2 -translate-y-1/2 pointer-events-none rounded-[5px] [border:var(--pill-border)] bg-chip-off px-[5px] font-mono text-2xs text-muted">{"Tab"}</kbd>}
          </div>
          {busy ? <Button onClick={() => { stop.current = true; if (id.current) void api.chatCancel(id.current).catch(() => {}); }}>{t("chat.stop")}</Button> : <Button type="submit" variant="primary">{t("chat.send")}</Button>}
        </form>
      </section>
      <aside className="[border-left:var(--bar-border)] max-[900px]:[border-left:0] max-[900px]:[border-top:var(--bar-border)] p-[16px] flex flex-col gap-[18px] overflow-auto" aria-label={t("chat.session")}>
        <div className="text-xs text-muted">
          <div className="flex items-center gap-[8px] text-base text-text"><Switch label={t("chat.payloads")} on={payloads} onChange={flip} /><span>{t("chat.payloads")}</span></div>
          {payloads && <p role="note" className="text-warn !mt-[6px]">{t("chat.payloadsWarning")}</p>}
        </div>
        {!busy && (
          <div className="max-[900px]:hidden">
            <h3 className="!mb-[8px]">{t("chat.suggest")}</h3>
            <div className="flex flex-col gap-[6px]">
              {SUGGEST.map((k) => <button key={k} type="button" className="text-left cursor-pointer rounded-pill [border:var(--pill-border)] hover:[border-color:var(--card-hover)] bg-panel text-text text-base px-[10px] py-[7px] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent" onClick={() => send(t(k))}>{t(k)}</button>)}
            </div>
          </div>
        )}
      </aside>
      {switchTo && (
        <Modal label={t("chat.switchTitle")} onClose={() => setSwitchTo(null)} className="w-[min(420px,calc(92vw/var(--zoom,1)))]">
          <div className="p-[18px_24px] flex flex-col gap-[12px]">
            <h2 className="text-3xl font-semibold">{t("chat.switchTitle")}</h2>
            <p className="text-base">{t("chat.switchBody", { agent: AGENTS.find((a) => a.value === switchTo)?.label ?? switchTo })}</p>
          </div>
          <div className="flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
            <Button onClick={() => setSwitchTo(null)}>{t("settings.cancel")}</Button>
            <Button variant="primary" onClick={() => switchAgent(switchTo)}>{t("chat.switchConfirm")}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
