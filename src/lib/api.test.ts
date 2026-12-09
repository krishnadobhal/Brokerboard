import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { deleteGroup, produce } from "./api";
import { resetSettings, setSettings } from "./settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

beforeEach(() => {
  resetSettings();
  mock.mockReset();
  mock.mockResolvedValue(undefined);
});

it("produce and deleteGroup refuse without calling the backend while writes are off", async () => {
  await expect(produce("t", null, null, [], "x")).rejects.toThrow(/writes are disabled/i);
  await expect(deleteGroup("g")).rejects.toThrow(/writes are disabled/i);
  expect(mock).not.toHaveBeenCalled();
});

it("produce and deleteGroup call the backend once writes are allowed", async () => {
  setSettings({ allowWrites: true });
  await produce("t", 1, "k", [], "x");
  await deleteGroup("g");
  expect(mock).toHaveBeenCalledWith("produce", { topic: "t", partition: 1, key: "k", headers: [], payload: "x" });
  expect(mock).toHaveBeenCalledWith("delete_group", { group: "g" });
});
