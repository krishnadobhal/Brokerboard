import { useEffect, useReducer, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import * as api from "../lib/api";
import type { ChatContext, ChatErrorCode } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { useSettings } from "../lib/settings";
import { useResizableWidth } from "../lib/useResizableWidth";
import { chatReducer, type Item } from "../utils/chat";
import { parseChatLink, type ChatLink } from "../utils/chatLinks";
import { SettingsButton } from "../screens/Settings";
import { Button } from "./Button";
import { Input } from "./Input";
import { Switch } from "./Switch";

const RETRY: ChatErrorCode[] = ["agent_timeout", "agent_crashed", "agent_start_failed"];
const SETTINGS: ChatErrorCode[] = ["agent_not_found", "agent_auth_required", "agent_start_failed"];
const TOOL = { running: "text-muted", done: "text-ok", failed: "text-bad" };

/** The prompt an error belongs to: the nearest user message before it. */
const promptFor = (items: Item[], i: number) => { for (let j = i - 1; j >= 0; j--) { const x = items[j]; if (x.k === "user") return x.text; } return ""; };

/** Right-hand assistant chat. Mounted while the assistant is enabled and a cluster is connected; `hidden` keeps the chat alive while closed. Unmounting ends the chat. */
export default function ChatDrawer({ cluster, context, hidden, onLink }: { cluster: string; context: ChatContext; hidden: boolean; onLink: (l: ChatLink) => void }) {
  useLocale();
  const s = useSettings();
  const { width, separator } = useResizableWidth(t("chat.resize"), -1);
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

  useEffect(() => {
    const un = api.onChatEvent((m) => {
      if (m.chatId !== id.current) return;
      dispatch({ type: "event", e: m });
      if (m.kind === "done" || m.kind === "error") setBusy(false);
      if (m.kind === "ended") (id.current = null, setBusy(false), setPayloads(dflt.current)); // consent is per chat
    }).catch(() => () => {});
    return () => { gen.current++; void un.then((f) => f()); if (id.current) void api.chatEnd(id.current).catch(() => {}); };
  }, []);

  const send = async (msg: string, retry = false) => {
    if (!msg.trim()) return;
    if (!retry) dispatch({ type: "user", text: msg });
    setText("");
    setBusy(true);
    const mine = gen.current;
    stop.current = false;
    try {
      if (!id.current) {
        const started = (await api.chatStart(cluster, s.assistantAgent, s.assistantCommands[s.assistantAgent], s.assistantOffsetAtTime)).chatId;
        if (gen.current !== mine) return void api.chatEnd(started).catch(() => {}); // New chat or unmount came first
        id.current = started;
        await api.chatPayloads(started, live.current); // read after the await: the toggle may have flipped while starting
        if (gen.current !== mine) return;
      }
      if (stop.current) return setBusy(false); // Stop came before the prompt could be sent
      const sent = id.current;
      await api.chatSend(sent, msg, ctx.current);
      if (stop.current && gen.current === mine) void api.chatCancel(sent).catch(() => {}); // the first cancel may have overtaken the send
    } catch (e) {
      if (gen.current !== mine) return;
      setBusy(false);
      dispatch({ type: "fail", code: (e as { code?: ChatErrorCode })?.code ?? "internal" });
    }
  };
  const newChat = () => {
    if (id.current) void api.chatEnd(id.current).catch(() => {});
    id.current = null;
    gen.current++;
    dispatch({ type: "reset" });
    setBusy(false);
    setPayloads(s.assistantPayloadsDefault);
  };
  const flip = (on: boolean) => { setPayloads(on); if (id.current) void api.chatPayloads(id.current, on).catch(() => {}); };

  return (
    <aside hidden={hidden} className={`${hidden ? "hidden" : "flex"} fixed top-[36px] right-0 bottom-0 z-[60] bg-bg`} style={{ width }}>
      <div {...separator} className={separator.className.replace("sticky top-[108px] h-[calc(100vh-120px)] mt-[12px]", "h-full")} />
      <div className="flex-1 min-w-0 flex flex-col [border-left:var(--bar-border)]">
        <header className="flex items-center justify-between gap-[8px] p-[12px]">
          <b className="text-md">{t("chat.title")}</b>
          <Button variant="small" onClick={newChat}>{t("chat.newChat")}</Button>
        </header>
        <div className="px-[12px] pb-[8px] text-xs text-muted">
          <div className="flex items-center gap-[8px]"><Switch label={t("chat.payloads")} on={payloads} onChange={flip} /><span>{t("chat.payloads")}</span></div>
          {payloads && <p role="note" className="text-warn mt-[4px]">{t("chat.payloadsWarning")}</p>}
        </div>
        <div className="flex-1 overflow-auto px-[12px] flex flex-col gap-[10px]" aria-live="polite">
          {items.length === 0 && <p className="text-muted text-base">{t("chat.empty")}</p>}
          {items.map((it, i) =>
            it.k === "user" ? <p key={i} className="self-end max-w-[90%] rounded-[8px] bg-track px-[10px] py-[6px] text-base [overflow-wrap:anywhere]">{it.text}</p>
            : it.k === "ai" ? (
              <div key={i} className="text-base [overflow-wrap:anywhere]">
                <div className="flex flex-wrap gap-[4px] mb-[4px]">
                  {it.tools.map((x) => <span key={x.id} className={`rounded-pill bg-chip px-[8px] py-[2px] text-xs font-mono ${TOOL[x.state]}`}>{x.name} · {t(`chat.tool.${x.state}` as LocaleKey)}</span>)}
                </div>
                <Markdown remarkPlugins={[remarkGfm]} urlTransform={(u) => u} components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ href, children }) => { const l = href ? parseChatLink(href) : null; return l ? <button type="button" className="border-0 bg-transparent p-0 text-accent underline cursor-pointer font-ui text-base" onClick={() => onLink(l)}>{children}</button> : <span>{children}</span>; } }}>{it.text}</Markdown>
              </div>
            ) : it.k === "note" ? <p key={i} className="text-muted text-xs">{t("chat.ended")}</p>
            : (
              <div key={i} role="alert" className="text-bad text-base flex flex-col gap-[6px]">
                <span>{t(`chat.error.${it.code}` as LocaleKey)}</span>
                <span className="flex gap-[8px]">
                  {RETRY.includes(it.code) && <Button variant="small" onClick={() => send(promptFor(items, i), true)}>{t("chat.retry")}</Button>}
                  {SETTINGS.includes(it.code) && <SettingsButton group="Assistant" />}
                </span>
              </div>
            ))}
        </div>
        <form className="flex gap-[8px] p-[12px]" onSubmit={(e) => (e.preventDefault(), !busy && send(text))}>
          <Input className="flex-1 min-w-0" aria-label={t("chat.placeholder")} placeholder={t("chat.placeholder")} value={text} onChange={(e) => setText(e.target.value)} />
          {busy ? <Button onClick={() => { stop.current = true; if (id.current) void api.chatCancel(id.current).catch(() => {}); }}>{t("chat.stop")}</Button> : <Button type="submit" variant="primary">{t("chat.send")}</Button>}
        </form>
      </div>
    </aside>
  );
}
