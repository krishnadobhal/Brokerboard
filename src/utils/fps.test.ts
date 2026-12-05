import { describe, expect, it } from "vitest";
import { frameStats } from "./fps";

// frames every `step` ms from t=0 up to and including `end`
const frames = (step: number, end: number) => Array.from({ length: Math.floor(end / step) + 1 }, (_, i) => i * step);

describe("frameStats", () => {
  it("counts the frames of the last second and the worst gap", () => {
    const s = frameStats(frames(16, 6000), 6000);
    expect(s.fps).toBe(63); // 16 ms apart: multiples of 16 in (5000, 6000]
    expect(s.worstMs).toBe(16);
  });
  it("sees a long frame inside the 5 s window, and forgets it afterwards", () => {
    const t = [...frames(16, 1000), 1400, 1416]; // stall: no frame between 992 and 1400
    expect(frameStats(t, 1416).worstMs).toBe(1400 - 992);
    expect(frameStats(t, 7000).worstMs).toBe(0); // everything is older than 5 s
  });
  it("is zero without frames", () => expect(frameStats([], 100)).toEqual({ fps: 0, worstMs: 0 }));
});
