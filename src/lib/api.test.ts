import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { changeAllowWrites, deleteGroup, loadAllowWrites, produce, resetOffsets, resetOffsetsPreview } from "./api";
import { setAllowWritesCache } from "./writes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

beforeEach(() => {
  setAllowWritesCache(false);
  mock.mockReset();
  mock.mockResolvedValue(undefined);
});

it("produce and deleteGroup refuse without calling the backend while writes are off", async () => {
  await expect(produce("t", null, null, [], "x")).rejects.toThrow(/writes are disabled/i);
  await expect(deleteGroup("c", "g")).rejects.toThrow(/writes are disabled/i);
  expect(mock).not.toHaveBeenCalled();
});

it("produce and deleteGroup call the backend once writes are allowed", async () => {
  setAllowWritesCache(true);
  await produce("t", 1, "k", [], "x");
  await deleteGroup("c", "g");
  expect(mock).toHaveBeenCalledWith("produce", { topic: "t", partition: 1, key: "k", headers: [], payload: "x" });
  expect(mock).toHaveBeenCalledWith("delete_group", { cluster: "c", group: "g" });
});

it("loadAllowWrites reads the backend flag; a failed read means off", async () => {
  mock.mockResolvedValueOnce(true);
  await loadAllowWrites();
  await produce("t", null, null, [], "x");
  expect(mock).toHaveBeenCalledWith("get_allow_writes");
  expect(mock).toHaveBeenCalledWith("produce", expect.anything());
  mock.mockRejectedValueOnce(new Error("boom"));
  await loadAllowWrites();
  await expect(produce("t", null, null, [], "x")).rejects.toThrow(/writes are disabled/i);
});

it("changeAllowWrites stores in the backend and only then updates the cache", async () => {
  mock.mockRejectedValueOnce(new Error("disk"));
  await expect(changeAllowWrites(true)).rejects.toThrow("disk");
  await expect(produce("t", null, null, [], "x")).rejects.toThrow(/writes are disabled/i);
  await changeAllowWrites(true);
  expect(mock).toHaveBeenCalledWith("set_allow_writes", { allow: true });
  await produce("t", null, null, [], "x");
});

it("resetOffsets refuses without calling the backend while writes are off, and sends once allowed; the preview is read-only", async () => {
  const mode = { kind: "earliest" } as const;
  await expect(resetOffsets("c", 7, "g", "t", [0], mode)).rejects.toThrow(/writes are disabled/i);
  expect(mock).not.toHaveBeenCalled();
  await resetOffsetsPreview("c", "g", "t", [0], mode); // read-only, works with writes off
  expect(mock).toHaveBeenCalledWith("reset_offsets_preview", { cluster: "c", group: "g", topic: "t", partitions: [0], mode });
  setAllowWritesCache(true);
  await resetOffsets("c", 7, "g", "t", [0], mode);
  expect(mock).toHaveBeenCalledWith("reset_offsets", { cluster: "c", connection: 7, group: "g", topic: "t", partitions: [0], mode });
});
