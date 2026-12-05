import { beforeEach, expect, test } from "vitest";
import { deleteTemplate, getTemplates, jsonError, parseHeaders, renderer, resetTemplates, sanitize, saveTemplate, userVars } from "./templates";

beforeEach(resetTemplates);

test("sanitize keeps well-formed templates and drops junk", () => {
  expect(sanitize(null)).toEqual([]);
  expect(sanitize({})).toEqual([]);
  expect(
    sanitize([
      { id: "a", name: " One ", key: "k", headers: "h: v", payload: "{}" },
      { id: "a", name: "dup" },
      { id: "", name: "no id" },
      { id: "b", name: "  " },
      { id: "c", name: "Bare", key: 5 },
      "x",
      null,
    ]),
  ).toEqual([
    { id: "a", name: "One", key: "k", headers: "h: v", payload: "{}" },
    { id: "c", name: "Bare", key: "", headers: "", payload: "" },
  ]);
});

test("save upserts, delete removes, and both persist to kv.templates", () => {
  saveTemplate({ id: "a", name: "A", key: "", headers: "", payload: "1" });
  saveTemplate({ id: "a", name: "A2", key: "", headers: "", payload: "2" });
  saveTemplate({ id: "b", name: "B", key: "", headers: "", payload: "" });
  expect(getTemplates().map((t) => t.name)).toEqual(["A2", "B"]);
  expect(JSON.parse(localStorage.getItem("kv.templates")!)).toHaveLength(2);
  deleteTemplate("a");
  expect(JSON.parse(localStorage.getItem("kv.templates")!).map((t: { id: string }) => t.id)).toEqual(["b"]);
});

test("userVars lists prompts in first-use order without built-ins or repeats", () => {
  expect(userVars("{{ user }}-{{uuid}}", "{{n}} {{user}} {{now}} {{random_int}}")).toEqual(["user", "n"]);
});

test("renderer fills values, blanks unknowns, and keeps built-ins stable within one message", () => {
  const r = renderer({ user: "ann" });
  const out = r("{{user}}|{{missing}}|{{uuid}}|{{uuid}}|{{now}}|{{random_int}}");
  const [u, m, a, b, now, n] = out.split("|");
  expect([u, m]).toEqual(["ann", ""]);
  expect(a).toMatch(/^[0-9a-f-]{36}$/);
  expect(b).toBe(a);
  expect(new Date(now).toISOString()).toBe(now);
  expect(n).toMatch(/^\d+$/);
  expect(renderer({})("{{uuid}}")).not.toBe(a); // a new send gets a new uuid
});

test("parseHeaders splits name: value lines", () => {
  expect(parseHeaders("a: 1\n\n b :x:y\nc")).toEqual([["a", "1"], ["b", "x:y"], ["c", ""]]);
});

test("jsonError only judges payloads that look like JSON", () => {
  expect(jsonError("hello")).toBeNull();
  expect(jsonError('  {"a":1}')).toBeNull();
  expect(jsonError("[1,2]")).toBeNull();
  expect(jsonError('{"a":')).toEqual(expect.any(String));
  expect(jsonError("[1,")).toEqual(expect.any(String));
});
