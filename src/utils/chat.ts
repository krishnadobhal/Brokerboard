import type { ChatErrorCode, ChatEvent } from "../lib/api";

export type Tool = { id: string; name: string; state: "running" | "done" | "failed" };
export type Item =
  | { k: "user"; text: string }
  | { k: "ai"; text: string; tools: Tool[] }
  | { k: "err"; code: ChatErrorCode; detail?: string }
  | { k: "note" };
export type Action = { type: "user"; text: string } | { type: "event"; e: ChatEvent } | { type: "reset" } | { type: "fail"; code: ChatErrorCode; detail?: string };

const lastAi = (s: Item[]): [Item[], Extract<Item, { k: "ai" }>] => {
  const l = s.at(-1);
  return l?.k === "ai" ? [s.slice(0, -1), l] : [s, { k: "ai", text: "", tools: [] }];
};

/** Pure transcript reducer: deltas and tool chips fold into the current answer. */
export function chatReducer(s: Item[], a: Action): Item[] {
  if (a.type === "reset") return [];
  if (a.type === "user") return [...s, { k: "user", text: a.text }];
  if (a.type === "fail") return [...s, { k: "err", code: a.code, detail: a.detail }];
  const e = a.e;
  if (e.kind === "delta") { const [r, ai] = lastAi(s); return [...r, { ...ai, text: ai.text + e.text }]; }
  if (e.kind === "tool") {
    const [r, ai] = lastAi(s);
    const tools = ai.tools.some((x) => x.id === e.id) ? ai.tools.map((x) => (x.id === e.id ? { ...x, state: e.state } : x)) : [...ai.tools, { id: e.id, name: e.name, state: e.state }];
    return [...r, { ...ai, tools }];
  }
  if (e.kind === "error") return [...s, { k: "err", code: e.code, detail: e.message }];
  if (e.kind === "ended") return [...s, { k: "note" }];
  return s;
}
