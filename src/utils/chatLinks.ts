export type ChatLink = { kind: "topic"; name: string } | { kind: "group"; id: string };

/** brokerboard://topic/NAME or brokerboard://group/ID (percent-encoded). Anything else is null. */
export function parseChatLink(href: string): ChatLink | null {
  const m = /^brokerboard:\/\/(topic|group)\/([^/?#]+)$/.exec(href);
  if (!m) return null;
  let v: string;
  try {
    v = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  if (!v) return null;
  return m[1] === "topic" ? { kind: "topic", name: v } : { kind: "group", id: v };
}

/** Glue: route a parsed link to the app's navigation callbacks. */
export const openChatLink = (l: ChatLink, nav: { openTopic: (name: string) => void; openGroup: (id: string) => void }) =>
  l.kind === "topic" ? nav.openTopic(l.name) : nav.openGroup(l.id);
