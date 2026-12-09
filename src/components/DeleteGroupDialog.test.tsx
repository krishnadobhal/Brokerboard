import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setAllowWritesCache } from "../lib/writes";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import DeleteGroupDialog, { deleteErrorKey } from "./DeleteGroupDialog";
import { resetSettings } from "../lib/settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

beforeEach(() => {
  resetSettings();
  setAllowWritesCache(true);
  mock.mockReset();
  mock.mockResolvedValue(undefined);
});

const open = (onDeleted = vi.fn(), onClose = vi.fn()) => render(<DeleteGroupDialog cluster="prod" group="billing" onDeleted={onDeleted} onClose={onClose} />);
const del = () => screen.getByRole("button", { name: "Delete group" }) as HTMLButtonElement;
const type = (v: string) => fireEvent.change(screen.getByLabelText(/Type the group name/), { target: { value: v } });

it("keeps Delete disabled until the exact group name is typed", () => {
  open();
  expect(del().disabled).toBe(true);
  type("billin");
  expect(del().disabled).toBe(true);
  type("Billing");
  expect(del().disabled).toBe(true);
  type("billing");
  expect(del().disabled).toBe(false);
});

it("sends the delete and reports success", async () => {
  const onDeleted = vi.fn();
  open(onDeleted);
  type("billing");
  fireEvent.click(del());
  await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  expect(mock).toHaveBeenCalledWith("delete_group", { cluster: "prod", group: "billing" });
});

it("maps a non-empty group refusal to a translated message", async () => {
  mock.mockRejectedValue("billing: NonEmptyGroup");
  open();
  type("billing");
  fireEvent.click(del());
  expect((await screen.findByRole("alert")).textContent).toMatch(/still has active members/);
});

it("shows the raw English text under a generic message for unknown errors", async () => {
  mock.mockRejectedValue("boom: Weird");
  open();
  type("billing");
  fireEvent.click(del());
  expect((await screen.findByRole("alert")).textContent).toMatch(/boom: Weird/);
});

it("deleteErrorKey ignores the group name when classifying", () => {
  expect(deleteErrorKey("NonEmptyGroup-workers: GroupAuthorizationFailed")).toBe("groupDelete.errAuth");
});

it("deleteErrorKey maps the exact backend writes-off refusal", () => {
  expect(deleteErrorKey("writes are disabled: turn on Allow writes in Settings")).toBe("writes.off");
});

it("deleteErrorKey recognises NonEmptyGroup in both spellings", () => {
  expect(deleteErrorKey("g: NonEmptyGroup")).toBe("groupDelete.errNonEmpty");
  expect(deleteErrorKey("NON_EMPTY_GROUP")).toBe("groupDelete.errNonEmpty");
  expect(deleteErrorKey("other")).toBeNull();
});

it("deleteErrorKey maps the other known broker refusals and the Allow writes refusal", () => {
  expect(deleteErrorKey("g: GroupIdNotFound")).toBe("groupDelete.errNotFound");
  expect(deleteErrorKey("g: GROUP_ID_NOT_FOUND")).toBe("groupDelete.errNotFound");
  expect(deleteErrorKey("g: GroupAuthorizationFailed")).toBe("groupDelete.errAuth");
  expect(deleteErrorKey("g: CoordinatorNotAvailable")).toBe("groupDelete.errCoordinator");
  expect(deleteErrorKey("g: NotCoordinator")).toBe("groupDelete.errCoordinator");
  expect(deleteErrorKey("Error: Writes are disabled. Turn on Allow writes in Settings.")).toBe("writes.off");
});
