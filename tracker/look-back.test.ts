/** Whether what a look read is the write that timed out, and not an older one that says the same (#1251). */
import { describe, expect, it } from "vitest";

import { classifyRateLimit } from "../frontier/github-rate-limit";
import { stoppedMessage } from "./command";
import { CLOCK_SKEW_MS, inDoubt, landedComment, landedIssue, landedPull } from "./look-back";

const SINCE = Date.parse("2026-12-28T10:00:00Z");
const at = (offsetMs: number): string => new Date(SINCE + offsetMs).toISOString();

describe("landedComment", () => {
  it.each([
    ["one written after the write began", { body: "hello", createdAt: at(5000) }, true],
    ["one at the edge of the clock skew", { body: "hello", createdAt: at(-CLOCK_SKEW_MS) }, true],
    ["one just past the clock skew", { body: "hello", createdAt: at(-CLOCK_SKEW_MS - 1) }, false],
    ["one with no date", { body: "hello" }, false],
    ["one with an unreadable date", { body: "hello", createdAt: "soon" }, false],
    ["one that says more", { body: "hello there", createdAt: at(0) }, false],
    ["one with outer whitespace", { body: "\nhello \r\n", createdAt: at(0) }, true],
  ])("%s", (_name, comment, landed) => {
    expect(landedComment([comment], "hello", SINCE)).toBe(landed);
  });

  it("folds CRLF on either side", () => {
    expect(landedComment([{ body: "a\r\nb", createdAt: at(0) }], "a\nb", SINCE)).toBe(true);
    expect(landedComment([{ body: "a\nb", createdAt: at(0) }], "a\r\nb\r\n", SINCE)).toBe(true);
  });

  it("finds the new one behind an older identical one", () => {
    const older = { body: "hello", createdAt: at(-3_600_000) };
    expect(landedComment([older], "hello", SINCE)).toBe(false);
    expect(landedComment([older, { body: "hello", createdAt: at(1000) }], "hello", SINCE)).toBe(true);
  });
});

describe("landedIssue", () => {
  const issue = (number: number, createdAt?: string, body = "text <!-- mark1end -->") => ({ number, body, createdAt });

  it.each([
    ["the newest of two matches", [issue(1, at(1000)), issue(2, at(2000))], 2],
    ["the newest whatever the order", [issue(2, at(2000)), issue(1, at(1000))], 2],
    ["one at the edge of the clock skew", [issue(1, at(-CLOCK_SKEW_MS))], 1],
    ["not one just past the clock skew", [issue(1, at(-CLOCK_SKEW_MS - 1))], null],
    ["not one with no date", [issue(1)], null],
    ["not one without the marker", [issue(1, at(0), "text")], null],
    ["nothing in an empty list", [], null],
  ])("%s", (_name, issues, number) => {
    expect(landedIssue(issues, "mark1end", SINCE)?.number ?? null).toBe(number);
  });
});

describe("landedPull", () => {
  const pull = (number: number, createdAt?: string) => ({ number, createdAt });

  it.each([
    ["the newest of two", [pull(2, at(2000)), pull(1, at(1000))], 2],
    ["one at the edge of the clock skew", [pull(1, at(-CLOCK_SKEW_MS))], 1],
    ["not one just past the clock skew", [pull(1, at(-CLOCK_SKEW_MS - 1))], null],
    ["not one with no date", [pull(1)], null],
    ["nothing in an empty list", [], null],
  ])("%s", (_name, pulls, number) => {
    expect(landedPull(pulls, SINCE)?.number ?? null).toBe(number);
  });
});

describe("inDoubt", () => {
  const stopped = stoppedMessage("gh", ["issue", "create"], { how: "timed-out", timeoutMs: 120_000 });

  it.each([
    ["missing", "it may have landed; looked again and did not find it"],
    ["unread", "it may have landed; it could not be read back"],
  ] as const)("says what the look found (%s), and never reads as a throttle", (look, words) => {
    expect(inDoubt(stopped, look)).toContain(words);
    expect(classifyRateLimit(inDoubt(stopped, look))).toBeNull();
  });
});
