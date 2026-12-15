import { describe, expect, it } from "vitest";
import type { MessageRow, Row, Snapshot } from "../lib/api";
import { gapText, groupsFor, isPending, layout, matches, mergeTail, toGo } from "./messages";

const msg = (offset: number, over: Partial<MessageRow> = {}): MessageRow => ({
  type: "message", offset, timestampMs: 0, key: `k${offset}`, value: `{"v":${offset}}`, kind: "json", size: 8, headers: [], ...over,
});
const range = (a: number, b: number): Row[] => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));

describe("isPending", () => {
  it("is pending when offset >= committed (the committed offset is the next one to read)", () => {
    expect(isPending(9, 10)).toBe(false);
    expect(isPending(10, 10)).toBe(true);
    expect(isPending(11, 10)).toBe(true);
  });
  it("is pending when nothing is committed", () => expect(isPending(0, null)).toBe(true));
});

describe("toGo", () => {
  it("is 0 for consumed messages", () => expect(toGo(9, 10, 0)).toBe(0));
  it("counts offset - committed + 1 for pending ones, inclusive of the message itself", () => {
    expect(toGo(10, 10, 0)).toBe(1);
    expect(toGo(14, 10, 0)).toBe(5);
  });
  it("counts offset - low + 1 when nothing is committed", () => expect(toGo(14, null, 10)).toBe(5));
});

describe("groupsFor", () => {
  const snap = {
    groups: [
      { id: "a", partitions: [{ topic: "t", partition: 0, committed: 5, lag: 0 }, { topic: "t", partition: 1, committed: 1, lag: 0 }] },
      { id: "b", partitions: [{ topic: "t", partition: 0, committed: null, lag: 0 }] },
      { id: "c", partitions: [{ topic: "u", partition: 0, committed: 9, lag: 0 }] },
    ],
  } as unknown as Snapshot;
  it("keeps groups that have an entry for the topic-partition, null committed included", () => {
    expect(groupsFor(snap, "t", 0)).toEqual([{ group: "a", committed: 5 }, { group: "b", committed: null }]);
    expect(groupsFor(null, "t", 0)).toEqual([]);
  });
});

describe("layout dividers", () => {
  const dividers = (items: ReturnType<typeof layout>) =>
    items.flatMap((it, i) => (it.kind === "divider" ? [`${i}:${it.group}`] : []));
  it("puts a divider before the first pending row of each group", () => {
    const items = layout(range(0, 9), [{ group: "a", committed: 4 }, { group: "b", committed: 7 }]);
    expect(dividers(items)).toEqual(["4:a", "8:b"]); // row offsets 0-3 then divider a (index 4), ...
    expect(items[5]).toMatchObject({ kind: "row", row: { offset: 4 } });
  });
  it("puts two groups that caught up at the same place in one run, in group order", () => {
    expect(dividers(layout(range(0, 3), [{ group: "a", committed: 2 }, { group: "b", committed: 2 }]))).toEqual(["2:a", "3:b"]);
  });
  it("has no divider when everything is consumed", () => {
    expect(dividers(layout(range(0, 4), [{ group: "a", committed: 5 }]))).toEqual([]);
    expect(dividers(layout(range(0, 4), [{ group: "a", committed: 99 }]))).toEqual([]);
  });
  it("has a divider at the top when everything is pending, including null committed", () => {
    expect(dividers(layout(range(3, 5), [{ group: "a", committed: 1 }, { group: "b", committed: null }]))).toEqual(["0:a", "1:b"]);
  });
  it("places a gap that reaches the committed offset in the pending part", () => {
    const rows: Row[] = [msg(43), msg(44), { type: "gap", from: 45, to: 49 }, msg(50)];
    expect(layout(rows, [{ group: "a", committed: 47 }]).map((i) => i.kind)).toEqual(["row", "row", "divider", "row", "row"]);
    expect(layout(rows, [{ group: "a", committed: 50 }]).map((i) => i.kind)).toEqual(["row", "row", "row", "divider", "row"]);
  });
  it("returns plain rows when there are no groups", () => expect(layout(range(0, 2), []).every((i) => i.kind === "row")).toBe(true));
});

describe("matches", () => {
  const m = msg(1, { key: "Order-77", value: '{"status":"PAID"}' });
  it("matches key or value substrings case-insensitively", () => {
    expect(matches(m, "order-7")).toBe(true);
    expect(matches(m, "paid")).toBe(true);
    expect(matches(m, "nope")).toBe(false);
  });
  it("matches everything for an empty query and handles a null key", () => {
    expect(matches(m, "")).toBe(true);
    expect(matches(msg(2, { key: null }), "k")).toBe(false);
  });
  it("hides gap rows while a filter is active", () => {
    expect(matches({ type: "gap", from: 1, to: 2 }, "x")).toBe(false);
    expect(matches({ type: "gap", from: 1, to: 2 }, "")).toBe(true);
  });
  it("matches header names, values and name=value, case-insensitively", () => {
    const h = msg(3, { key: null, value: "x", headers: [{ key: "trace-id", value: "ABC123" }, { key: "client", value: "mobile" }] });
    for (const q of ["abc123", "mobile", "client", "trace-id=abc123"]) expect(matches(h, q), q).toBe(true);
    expect(matches(h, "client=abc123")).toBe(false); // name and value must be the same header
    expect(matches(msg(4, { key: null, value: "x" }), "abc123")).toBe(false);
  });
  it("scopes to headers with h:name=value, h:name and h:=value (substring, case-insensitive, same header)", () => {
    const h = msg(5, { key: "trace", value: "mobile", headers: [{ key: "Trace-Id", value: "ABC123" }, { key: "client", value: "mobile" }] });
    for (const q of ["h:trace=abc", "H:TRACE-ID=abc123", "h:trace", "h:=abc1", "h:client=mob", "  h:client  "]) expect(matches(h, q), q).toBe(true);
    for (const q of ["h:client=abc", "h:trace=mobile", "h:nope", "h:=zzz"]) expect(matches(h, q), q).toBe(false);
    // key and value are not searched in scoped mode
    expect(matches(msg(6, { key: "trace", value: "abc", headers: [] }), "h:trace")).toBe(false);
    expect(matches({ type: "gap", from: 1, to: 2 }, "h:x")).toBe(false);
  });
});

describe("mergeTail", () => {
  it("appends in order", () => expect(mergeTail(range(0, 2), range(3, 4)).map((r) => (r as MessageRow).offset)).toEqual([0, 1, 2, 3, 4]));
  it("drops offsets already shown", () => {
    const out = mergeTail(range(0, 4), range(3, 6));
    expect(out.map((r) => (r as MessageRow).offset)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it("treats a trailing gap as covering its whole range", () => {
    const out = mergeTail([msg(44), { type: "gap", from: 45, to: 49 }], [msg(48), msg(50)]);
    expect(out).toHaveLength(3);
    expect((out[2] as MessageRow).offset).toBe(50);
  });
  it("adds at most 50 new rows per call, oldest first, so the rest is fetched next tick", () => {
    const out = mergeTail([], range(0, 119));
    expect(out).toHaveLength(50);
    expect((out[49] as MessageRow).offset).toBe(49);
  });
  it("trims from the front to max rows", () => {
    const out = mergeTail(range(0, 9), range(10, 14), { max: 8 });
    expect(out.map((r) => (r as MessageRow).offset)).toEqual([7, 8, 9, 10, 11, 12, 13, 14]);
  });
  it("returns the same array when nothing is new", () => {
    const rows = range(0, 3);
    expect(mergeTail(rows, range(0, 3))).toBe(rows);
  });
});

describe("gapText", () => {
  it("names a single offset", () => expect(gapText({ type: "gap", from: 45, to: 45 })).toBe("offset 45 deleted"));
  it("names a range", () => expect(gapText({ type: "gap", from: 45, to: 49 })).toBe("offsets 45–49 deleted"));
  it("formats big numbers with separators", () => expect(gapText({ type: "gap", from: 1000, to: 1004 })).toBe("offsets 1,000–1,004 deleted"));
});
