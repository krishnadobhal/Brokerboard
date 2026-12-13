import { expect, it, vi } from "vitest";
import { openChatLink, parseChatLink } from "./chatLinks";

it("parses topic and group links", () => {
  expect(parseChatLink("brokerboard://topic/orders")).toEqual({ kind: "topic", name: "orders" });
  expect(parseChatLink("brokerboard://group/billing-1")).toEqual({ kind: "group", id: "billing-1" });
});
it("percent-decodes names (space, slash, unicode)", () => {
  expect(parseChatLink("brokerboard://topic/a%20b")).toEqual({ kind: "topic", name: "a b" });
  expect(parseChatLink("brokerboard://topic/a%2Fb")).toEqual({ kind: "topic", name: "a/b" });
  expect(parseChatLink("brokerboard://group/%E2%9C%93")).toEqual({ kind: "group", id: "✓" });
});
it("rejects unknown scheme, host, empty and malformed", () => {
  for (const h of ["https://topic/x", "brokerboard://cluster/x", "brokerboard://topic/", "brokerboard://topic", "brokerboard://topic/%", "brokerboard://topic/%E0%A4%A", "brokerboard://topic/a/b", ""]) {
    expect(parseChatLink(h), h).toBeNull();
  }
});
it("openChatLink routes by kind", () => {
  const nav = { openTopic: vi.fn(), openGroup: vi.fn() };
  openChatLink({ kind: "topic", name: "t" }, nav);
  openChatLink({ kind: "group", id: "g" }, nav);
  expect(nav.openTopic).toHaveBeenCalledWith("t");
  expect(nav.openGroup).toHaveBeenCalledWith("g");
});
