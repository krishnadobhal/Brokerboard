import { t } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { fmtSize } from "./messages";

/// Human form of a topic config value by name suffix (`.ms` = duration, `.bytes` = size); null = show raw.
const DURATIONS: [number, LocaleKey, LocaleKey][] = [
  [86400000, "topic.dayOne", "topic.dayOther"], [3600000, "topic.hourOne", "topic.hourOther"],
  [60000, "topic.minuteOne", "topic.minuteOther"], [1000, "topic.secondOne", "topic.secondOther"],
];

/** Human form of a topic config value by name suffix (`.ms` = duration, `.bytes` = size); null = show raw. */
export function humanConfig(name: string, value: string): string | null {
  const ms = name.endsWith(".ms"), bytes = name.endsWith(".bytes");
  if ((!ms && !bytes) || !/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  if (n < 0 || n >= 9e18) return t("topic.unlimited"); // -1 and Long.MAX_VALUE both mean "no limit"
  if (bytes) return fmtSize(n);
  if (n === 0) return t("topic.durationMs", { n });
  const d = DURATIONS.find(([s]) => n % s === 0);
  return d ? t(n === d[0] ? d[1] : d[2], { n: n / d[0] }) : t("topic.durationMs", { n });
}
