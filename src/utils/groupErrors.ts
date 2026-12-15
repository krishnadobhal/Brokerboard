/** What a backend consumer-group error means; null when we do not know it. */
export type GroupRefusal = "writesOff" | "nonEmpty" | "notFound" | "auth" | "coordinator";

const REFUSALS: [RegExp, GroupRefusal][] = [
  [/NonEmptyGroup|NON_EMPTY_GROUP/i, "nonEmpty"],
  [/GroupIdNotFound|GROUP_ID_NOT_FOUND/i, "notFound"],
  [/GroupAuthorizationFailed|GROUP_AUTHORIZATION_FAILED/i, "auth"],
  [/CoordinatorNotAvailable|NotCoordinator|COORDINATOR_NOT_AVAILABLE|NOT_COORDINATOR/i, "coordinator"],
];

/** The backend sends "{group}: {code}"; classify on the code only, a group name must not steer it. */
export const groupRefusal = (e: string): GroupRefusal | null => {
  if (/writes are disabled/i.test(e)) return "writesOff"; // our own guard, never prefixed by a group
  const code = e.slice(e.lastIndexOf(": ") + 1).replace(/^ /, "");
  return REFUSALS.find(([re]) => re.test(code))?.[1] ?? null;
};
