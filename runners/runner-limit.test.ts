import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkLimit,
  limitKey,
  main,
  MARK_MAX_DAYS,
  MARK_MINUTES,
  markLimit,
  readResetTime,
  RESET_MARGIN_MINUTES,
  writeLimit,
} from "./runner-limit";

const root = mkdtempSync(join(tmpdir(), "runner-limit-"));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): { file: string; signals: string } {
  counter += 1;
  return { file: join(root, `limits-${counter}.json`), signals: join(root, `signals-${counter}.jsonl`) };
}

function signal(fields: Record<string, unknown>): string {
  return JSON.stringify({ at: "2026-12-01T00:00:00Z", evidence: "limit reached", ...fields });
}

const now = new Date("2026-12-01T12:00:00Z");
const account = "/home/acme/.codex-a";

describe("runner-limit mark", () => {
  it("marks a runner usage-limit signal that names no reset for an hour", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, ["", "not json", signal({ kind: "usage-limit", source: "runner" })].join("\n"));
    const until = markLimit(file, "codex", account, signals, now);
    expect(until).not.toBeNull();
    // `now` is injected, so the hour is exact rather than a wall-clock window.
    expect(Date.parse(until as string) - now.getTime()).toBe(MARK_MINUTES * 60_000);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored[limitKey("codex", account)]).toMatchObject({ runner: "codex", account, until });
  });

  it("counts a signal with no source as the runner's", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit" }));
    expect(markLimit(file, "codex", "", signals, now)).not.toBeNull();
    expect(checkLimit(file, "codex", "", now)).not.toBeNull();
  });

  it("truncates long evidence", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit", evidence: "x".repeat(1000) }));
    markLimit(file, "codex", "", signals, now);
    expect(JSON.parse(readFileSync(file, "utf8")).codex.evidence).toHaveLength(300);
  });

  it("ignores a tool's usage-limit signal", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit", source: "tool" }));
    expect(markLimit(file, "codex", account, signals, now)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it("writes nothing without a usage-limit signal", () => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "auth", source: "runner" }));
    expect(markLimit(file, "codex", account, signals, now)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it("writes nothing on a missing signals file and the CLI still exits 0", () => {
    const { file, signals } = fresh();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main(["mark", "--runner", "codex", "--signals", signals], now, file)).toBe(0);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
    expect(existsSync(file)).toBe(false);
  });

  it("keeps another key's live mark and drops dead ones", () => {
    const { file, signals } = fresh();
    const later = new Date(now.getTime() + 30 * 60_000).toISOString();
    const past = new Date(now.getTime() - 60_000).toISOString();
    writeFileSync(
      file,
      JSON.stringify({
        opencode: { runner: "opencode", account: "", until: later, evidence: "e" },
        stale: { runner: "stale", account: "", until: past, evidence: "e" },
        broken: "nope",
      }),
    );
    writeFileSync(signals, signal({ kind: "usage-limit" }));
    markLimit(file, "codex", account, signals, now);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(stored).sort()).toEqual([limitKey("codex", account), "opencode"].sort());
    expect(checkLimit(file, "opencode", "", now)).toBe(later);
  });
});

describe("runner-limit reset time", () => {
  const hostZone = process.env.TZ;
  const minutes = (count: number): number => count * 60_000;

  beforeAll(() => {
    // The runner prints local times, so the suite pins the zone it reads them in.
    process.env.TZ = "America/Santiago";
  });

  afterAll(() => {
    if (hostZone === undefined) delete process.env.TZ;
    else process.env.TZ = hostZone;
  });

  const sentence = (tail: string): string =>
    "codex: You\u2019ve hit your usage limit. Upgrade to Plus to continue using Codex " +
    `(https://chatgpt.com/explore/plus), or ${tail}`;

  /** The `until` markLimit stores for the evidence, as the runner said it at `at`. */
  function mark(evidence: string, clock: string, at: unknown = clock): string {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit", source: "runner", evidence, at }));
    const until = markLimit(file, "codex", account, signals, new Date(clock));
    expect(JSON.parse(readFileSync(file, "utf8"))[limitKey("codex", account)].until).toBe(until);
    return until as string;
  }

  const after = (iso: string, count: number): string => new Date(Date.parse(iso) + minutes(count)).toISOString();

  it("runs in the pinned timezone", () => {
    expect(new Date("2026-12-23T02:32:00Z").getHours()).toBe(23);
  });

  it("marks until the date the runner names, plus the margin", () => {
    const clock = "2026-11-28T15:00:00Z";
    const evidence = sentence("try again at Dec 22nd, 2026 11:32 PM.");
    expect(readResetTime(evidence, clock, new Date(clock))?.toISOString()).toBe("2026-12-23T02:32:00.000Z");
    expect(mark(evidence, clock)).toBe(after("2026-12-23T02:32:00Z", RESET_MARGIN_MINUTES));
  });

  it("reads the time past the point where the stored evidence is cut", () => {
    const evidence = `${"x".repeat(400)} ${sentence("try again at Dec 22nd, 2026 11:32 PM.")}`;
    expect(mark(evidence, "2026-11-28T15:00:00Z")).toBe("2026-12-23T02:34:00.000Z");
  });

  // Santiago is at UTC-3 in December and UTC-4 in June; the clocks go back at
  // midnight ending Saturday 2026-04-04, so 11 PM to midnight is read twice.
  it.each([
    ["a full month name", "try again at December 1st, 2026 12:05 AM.", "2026-11-28T15:00:00Z", "2026-12-01T03:05:00.000Z"],
    ["other case and spaces", "Try Again At\u202fdec 2nd, 2026  12:05\u202fpm", "2026-11-28T15:00:00Z", "2026-12-02T15:05:00.000Z"],
    ["a date across a clock change", "try again at Jun 3rd, 2026 9:00 AM.", "2026-03-20T15:00:00Z", "2026-06-03T13:00:00.000Z"],
    ["a time later today", "try again at 11:32 PM.", "2026-12-22T15:00:00Z", "2026-12-23T02:32:00.000Z"],
    ["a time on the next day", "try again at 1:15 AM.", "2026-12-23T02:40:00Z", "2026-12-23T04:15:00.000Z"],
    ["a time in the current minute", "try again at 11:32 PM.", "2026-12-23T02:32:45Z", "2026-12-23T02:32:00.000Z"],
    ["tomorrow, 25 hours on", "try again at 10:00 AM.", "2026-04-04T14:00:00Z", "2026-04-05T14:00:00.000Z"],
    ["the second reading of a repeated hour", "try again at 11:50 PM.", "2026-04-05T03:40:00Z", "2026-04-05T03:50:00.000Z"],
  ])("reads %s", (_label, tail, clock, reset) => {
    expect(readResetTime(sentence(tail), clock, new Date(clock))?.toISOString()).toBe(reset);
  });

  it("does not take a time that passed before a late mark for tomorrow's", () => {
    // Said 11:20 PM, marked 11:40 PM.
    const clock = "2026-12-23T02:40:00Z";
    expect(mark(sentence("try again at 11:32 PM."), clock, "2026-12-23T02:20:00Z")).toBe(after(clock, MARK_MINUTES));
  });

  it.each([
    ["a minute ago", "2026-12-23T02:33:10Z"],
    ["ten minutes ago", "2026-12-23T02:42:00Z"],
  ])("does not take a time that passed %s for tomorrow's", (_label, clock) => {
    expect(mark(sentence("try again at 11:32 PM."), clock)).toBe(after(clock, MARK_MINUTES));
  });

  it("marks for an hour when only one model's limit is spent", () => {
    const clock = "2026-11-28T15:00:00Z";
    const evidence =
      "codex: You\u2019ve hit your usage limit for acme-model. Switch to another model now, or try again at Dec 22nd, 2026 11:32 PM.";
    expect(mark(evidence, clock)).toBe(after(clock, MARK_MINUTES));
  });

  it("counts a late mark from when the runner spoke, over midnight too", () => {
    // Said 11:50 PM, marked 12:10 AM: 12:30 AM is still ahead.
    expect(mark(sentence("try again at 12:30 AM."), "2026-12-23T03:10:00Z", "2026-12-23T02:50:00Z")).toBe(
      after("2026-12-23T03:30:00Z", RESET_MARGIN_MINUTES),
    );
  });

  it.each([
    ["missing", undefined],
    ["unparseable", "soon"],
    ["not a string", 12],
    ["later than now", "2026-12-23T10:00:00Z"],
  ])("counts from now when the signal's time is %s", (_label, at) => {
    const { file, signals } = fresh();
    writeFileSync(signals, signal({ kind: "usage-limit", evidence: sentence("try again at 11:32 PM."), at }));
    expect(markLimit(file, "codex", "", signals, new Date("2026-12-22T15:00:00Z"))).toBe("2026-12-23T02:34:00.000Z");
  });

  it.each([
    ["no time", "wait."],
    ["later", "try again later."],
    ["a past date", "try again at Nov 22nd, 2026 11:32 PM."],
    ["a date that does not exist", "try again at Feb 30th, 2027 11:32 PM."],
    ["an unknown month", "try again at Foo 22nd, 2026 11:32 PM."],
    ["hour 13", "try again at 13:32 PM."],
    ["hour 0", "try again at 0:32 AM."],
    ["minute 60", "try again at 11:60 PM."],
    ["a date without a year", "try again at Dec 22nd 11:32 PM."],
    ["a zone after the time", "try again at 11:32 PM UTC."],
    ["a zone in brackets", "try again at 11:32 PM (America/Lima)."],
    ["a word after the time", "try again at 11:32 PM tomorrow."],
    ["a zone after a dated time", "try again at Dec 22nd, 2026 11:32 PM UTC."],
    ["a time elsewhere in the sentence", "wait until 11:32 PM."],
  ])("marks for an hour on %s", (_label, tail) => {
    const clock = "2026-11-28T15:00:00Z";
    expect(mark(sentence(tail), clock)).toBe(after(clock, MARK_MINUTES));
  });

  it.each(["Dec 29th, 2026 12:00 PM", "Dec 22nd, 2027 11:32 PM"])("marks for 31 days at most: %s", (time) => {
    // The first is 31 days ahead to the minute: the cap includes the margin.
    const clock = "2026-11-28T15:00:00Z";
    expect(MARK_MAX_DAYS).toBe(31);
    expect(mark(sentence(`try again at ${time}.`), clock)).toBe("2026-12-29T15:00:00.000Z");
  });
});

describe("runner-limit check", () => {
  it("returns the until of a future mark", () => {
    const { file } = fresh();
    const until = new Date(now.getTime() + 10 * 60_000).toISOString();
    writeLimit(file, { runner: "codex", account, until, evidence: "" }, now);
    expect(checkLimit(file, "codex", account, now)).toBe(until);
  });

  it("returns nothing for a past mark", () => {
    const { file } = fresh();
    const until = new Date(now.getTime() - 60_000).toISOString();
    writeFileSync(file, JSON.stringify({ [limitKey("codex", account)]: { runner: "codex", account, until } }));
    expect(checkLimit(file, "codex", account, now)).toBeNull();
  });

  it("returns nothing for a different account", () => {
    const { file } = fresh();
    const until = new Date(now.getTime() + 10 * 60_000).toISOString();
    writeLimit(file, { runner: "codex", account, until, evidence: "" }, now);
    expect(checkLimit(file, "codex", "/home/acme/.codex-b", now)).toBeNull();
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });

  it("returns nothing for an unparseable until", () => {
    const { file } = fresh();
    writeFileSync(file, JSON.stringify({ codex: { runner: "codex", account: "", until: "soon" } }));
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });

  it("returns nothing for an invalid JSON file", () => {
    const { file } = fresh();
    writeFileSync(file, "{not json");
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });

  it("returns nothing for a missing file", () => {
    const { file } = fresh();
    expect(checkLimit(file, "codex", "", now)).toBeNull();
  });
});
