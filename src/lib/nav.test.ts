import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useNav } from "./nav";

const m = (partition: number) => ({ kind: "messages", topic: "a", partition }) as const;

it("Back retraces every step; replace adds no history entry", () => {
  const { result } = renderHook(() => useNav());
  act(() => result.current.reset(m(0)));
  act(() => result.current.push(m(1)));
  act(() => result.current.replace(m(2))); // partition tab
  act(() => result.current.push({ kind: "messages", topic: "b", partition: 0 })); // bookmark hop
  act(() => result.current.back());
  expect(result.current.screen).toEqual(m(2));
  act(() => result.current.back());
  expect(result.current.screen).toEqual(m(0));
  act(() => result.current.back());
  expect(result.current.screen).toBeNull();
  act(() => result.current.back()); // empty stack stays empty
  expect(result.current.screen).toBeNull();
});
