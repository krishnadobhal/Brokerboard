import { describe, expect, it } from "vitest";
import { humanConfig } from "./config";

describe("humanConfig", () => {
  it("shows durations and sizes in human units", () => {
    expect(humanConfig("retention.ms", "604800000")).toBe("7 days");
    expect(humanConfig("segment.ms", "86400000")).toBe("1 day");
    expect(humanConfig("retention.ms", "5400000")).toBe("90 minutes");
    expect(humanConfig("retention.ms", "1500")).toBe("1500 ms");
    expect(humanConfig("max.message.bytes", "1048576")).toBe("1.0 MB");
  });
  it("treats -1 and Long.MAX as unlimited, and leaves other values raw", () => {
    expect(humanConfig("retention.ms", "-1")).toBe("Unlimited");
    expect(humanConfig("flush.ms", "9223372036854775807")).toBe("Unlimited");
    expect(humanConfig("cleanup.policy", "delete")).toBeNull();
    expect(humanConfig("retention.ms", "abc")).toBeNull();
  });
});
