import { beforeEach, expect, it } from "vitest";
import { bookmarks, queries, resetSaved } from "./saved";

beforeEach(() => resetSaved());

it("sanitizes: junk is dropped, valid entries kept", () => {
  localStorage.setItem("kv.bookmarks", JSON.stringify([
    { id: "a", name: "ok", topic: "t", partition: 1, offset: 5 },
    { id: "b", name: "", topic: "t", partition: 1, offset: 5 },
    { id: "c", name: "x", topic: "t", partition: -1, offset: 5 },
    { id: "d", name: "x", topic: "t", partition: 1, offset: 1.5 },
    "junk", null,
  ]));
  localStorage.setItem("kv.queries", JSON.stringify([{ id: "q", name: "n", filter: "f" }, { id: "q2", name: "n" }, 7]));
  bookmarks.reload();
  queries.reload();
  expect(bookmarks.get().map((b) => b.id)).toEqual(["a"]);
  expect(queries.get().map((q) => q.id)).toEqual(["q"]);
});

it("corrupt or non-array storage loads as empty", () => {
  localStorage.setItem("kv.bookmarks", "{nope");
  localStorage.setItem("kv.queries", JSON.stringify({ a: 1 }));
  bookmarks.reload();
  queries.reload();
  expect(bookmarks.get()).toEqual([]);
  expect(queries.get()).toEqual([]);
});

it("add, rename, remove persist to localStorage", () => {
  const id = queries.add({ name: "errors", filter: "ERR" });
  expect(JSON.parse(localStorage.getItem("kv.queries")!)).toEqual([{ id, name: "errors", filter: "ERR" }]);
  queries.rename(id, "  boom ");
  expect(queries.get()[0].name).toBe("boom");
  queries.rename(id, "   "); // blank rename is ignored
  expect(queries.get()[0].name).toBe("boom");
  queries.remove(id);
  expect(JSON.parse(localStorage.getItem("kv.queries")!)).toEqual([]);
});
