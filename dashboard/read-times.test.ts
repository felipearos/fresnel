// @vitest-environment node
/** Read times out of an answer on the server, and back into the page's copy of it. */
import { describe, expect, it } from "vitest";

import { encodeReadTimes, splitReadTimes, withReadTimes } from "./read-times";

const T = ["2026-12-28T10:00:00.000Z", "2026-12-28T10:00:05.000Z", "2026-12-28T10:00:09.000Z"] as const;

const answer = (generatedAt: string, readAt: string) => ({
  generatedAt,
  loops: [
    { loop: "acme-one", generatedAt, note: 'says "readAt": "yesterday"' },
    { loop: "acme-two", generatedAt, 7: { readAt }, 2: { readAt: null } },
  ],
  frontier: { readAt, view: { tree: [1, 2] } },
  same: { deep: ["readAt", "generatedAt"] },
});

/** What the page holds after a 304: its old copy, patched from the header the server would send. */
function overTheWire(old: unknown, fresh: unknown, indent?: number) {
  const header = encodeReadTimes(splitReadTimes(JSON.stringify(fresh, null, indent)).times);
  return withReadTimes(JSON.parse(JSON.stringify(old)), header);
}

describe("read times", () => {
  it.each([undefined, 2])("give the page exactly the answer it was spared (indent %s)", (indent) => {
    const old = answer(T[0], T[0]);
    const fresh = answer(T[2], T[1]);
    expect(splitReadTimes(JSON.stringify(old, null, indent)).content).toBe(splitReadTimes(JSON.stringify(fresh, null, indent)).content);
    expect(overTheWire(old, fresh, indent)).toEqual({ data: JSON.parse(JSON.stringify(fresh)) });
  });

  it("count a time that is null, or a word inside a text, as content", () => {
    const text = (readAt: string | null, note: string) => splitReadTimes(JSON.stringify({ readAt, note })).content;
    expect(text(T[0], "a")).toBe(text(T[1], "a"));
    expect(text(null, "a")).not.toBe(text(T[0], "a"));
    expect(text(T[0], '"readAt":"a"')).not.toBe(text(T[0], '"readAt":"b"'));
  });

  it("leave the held answer, and every part whose times did not move, as they were", () => {
    const old = answer(T[0], T[0]);
    const copy = structuredClone(old);
    const patched = overTheWire(old, answer(T[1], T[0]))!.data as typeof old;
    expect(old).toEqual(copy);
    const held = { a: { readAt: T[0] }, b: { readAt: T[1] } };
    const next = withReadTimes(held, `${T[0]},${T[2]}`)!.data as typeof held;
    expect(next.a).toBe(held.a);
    expect(next.b).toEqual({ readAt: T[2] });
    expect(patched.generatedAt).toBe(T[1]);
  });

  it("write a run of equal times once, and an answer with none as none", () => {
    expect(encodeReadTimes([T[0], T[0], T[0], T[1]])).toBe(`${T[0]}*3,${T[1]}`);
    expect(encodeReadTimes([])).toBe("none");
    const held = { loops: [] };
    expect(withReadTimes(held, "none")!.data).toBe(held);
  });

  it("refuse what a header cannot carry", () => {
    expect(encodeReadTimes(["10:00, today"])).toBeNull();
    expect(encodeReadTimes(["10:00*2"])).toBeNull();
    expect(encodeReadTimes([""])).toBeNull();
    expect(encodeReadTimes(Array.from({ length: 1000 }, (_, i) => `2026-12-28T10:00:00.${i}Z`))).toBeNull();
  });

  it.each([null, "", "none", T[0], `${T[0]},${T[0]},${T[0]}`, `${T[0]}*3`, `${T[0]}*0`, `${T[0]}*x`, `${T[0]}*1*2`, `${T[0]},`, `${T[0]}*999999999999`])(
    "refuse a header that does not fit the held answer: %s",
    (header) => {
      expect(withReadTimes({ generatedAt: T[0], frontier: { readAt: T[0] } }, header)).toBeNull();
    },
  );
});
