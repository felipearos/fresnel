import { describe, expect, it } from "vitest";

import type { HarnessCheckoutView, HarnessVersionView } from "../contracts";
import { harnessNotice } from "./harness-notice-model";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const HOUR = 3_600_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

const current: HarnessCheckoutView = { path: "/h/ralph", state: "current", reason: null, missing: null, update: null, loops: [] };
const behind = (count: number, age: number, over: Partial<HarnessCheckoutView> = {}): HarnessCheckoutView => ({
  ...current,
  state: "behind",
  missing: { count, oldestAt: ago(age), subjects: ["gates: a fix (#2)"], more: count - 1 },
  update: { command: "git -C /h/ralph pull --ff-only" },
  ...over,
});
const unknown: HarnessCheckoutView = { ...current, path: "/h/other", state: "unknown", reason: "git fetch failed twice" };
const loop = (name: string, harness: "current" | "old" | "unknown") => ({ project: "acme-app", loop: name, harness });
const view = (over: Partial<HarnessVersionView> = {}): HarnessVersionView => ({
  readAt: ago(60_000),
  problem: null,
  loops: "found",
  checkouts: [current],
  ...over,
});
const lineOf = (over: Partial<HarnessVersionView>): string | undefined => harnessNotice(view(over), NOW)?.line;

describe("when the harness notice shows", () => {
  it("not before a reading, however it looks", () => {
    expect(harnessNotice(null, NOW)).toBeNull();
    expect(harnessNotice(view({ readAt: null, loops: "unreadable", checkouts: [] }), NOW)).toBeNull();
    expect(harnessNotice(view({ readAt: null, checkouts: [behind(1, HOUR)] }), NOW)).toBeNull();
  });

  it("not for current checkouts, a loop whose start is unknown, or loops that were not found or read", () => {
    expect(harnessNotice(view(), NOW)).toBeNull();
    expect(harnessNotice(view({ checkouts: [{ ...current, loops: [loop("ada", "unknown"), loop("bo", "current")] }] }), NOW)).toBeNull();
    expect(harnessNotice(view({ loops: "none" }), NOW)).toBeNull();
    expect(harnessNotice(view({ loops: "unreadable" }), NOW)).toBeNull();
    expect(harnessNotice(view({ loops: "none", checkouts: [] }), NOW)).toBeNull();
  });
});

describe("the harness notice's line", () => {
  it("counts what is missing and says how old it is", () => {
    expect(lineOf({ checkouts: [behind(3, 50 * HOUR)] })).toBe("The harness the loops run is missing 3 merged changes, the oldest from 2 days ago.");
    expect(lineOf({ checkouts: [behind(1, HOUR)] })).toBe("The harness the loops run is missing 1 merged change, from 1 hour ago.");
    expect(lineOf({ checkouts: [behind(2, 5 * 60_000)] })).toContain("the oldest from 5 minutes ago.");
    expect(lineOf({ checkouts: [behind(2, 0)] })).toContain("the oldest merged just now.");
  });

  it("does not say the loops run it when none was found", () => {
    expect(lineOf({ loops: "none", checkouts: [behind(2, 24 * HOUR)] })).toBe("The harness is missing 2 merged changes, the oldest from 1 day ago.");
  });

  it("does not add up two checkouts, and takes the older date", () => {
    const checkouts = [behind(3, 5 * HOUR), behind(1, 72 * HOUR, { path: "/h/second" })];
    expect(lineOf({ checkouts })).toBe("2 harness checkouts are missing merged changes, the oldest from 3 days ago.");
  });

  it("names the restart, for one loop and for more, over every checkout", () => {
    const one = { ...current, loops: [loop("ada", "old"), loop("bo", "current")] };
    expect(lineOf({ checkouts: [one] })).toBe("1 loop runs an older harness and needs a restart.");
    expect(lineOf({ checkouts: [one, { ...one, path: "/h/second" }] })).toBe("2 loops run an older harness and need a restart.");
    expect(lineOf({ checkouts: [behind(1, HOUR, { loops: one.loops })] })).toBe(
      "The harness the loops run is missing 1 merged change, from 1 hour ago. 1 loop runs an older harness and needs a restart.",
    );
  });

  it("says a check could not be made", () => {
    const sentence = "Could not check whether the harness is missing merged changes.";
    expect(lineOf({ checkouts: [unknown] })).toBe(sentence);
    expect(lineOf({ problem: "harness-version.ts did not finish", loops: "unreadable", checkouts: [] })).toBe(sentence);
    expect(lineOf({ checkouts: [behind(1, HOUR), unknown] })).toBe(
      "The harness the loops run is missing 1 merged change, from 1 hour ago. Could not check 1 other checkout.",
    );
  });
});

describe("what the harness notice opens to", () => {
  it("a checkout behind: its subjects, how many more, the command and its loops", () => {
    const loops = [loop("ada", "old"), loop("bo", "current"), loop("cy", "unknown")];
    expect(harnessNotice(view({ checkouts: [behind(3, 48 * HOUR, { loops })] }), NOW)).toMatchObject({
      problem: null,
      loops: null,
      checkouts: [
        {
          path: "/h/ralph",
          status: "It is missing 3 merged changes, the oldest from 2 days ago.",
          subjects: ["gates: a fix (#2)"],
          more: "and 2 more",
          update: { lead: "Restarting one of its loops updates it. To update it by hand, run this, then restart its loops:", command: "git -C /h/ralph pull --ff-only" },
          old: { text: "1 loop started before the last update and needs a restart to pick it up:", loops: [{ project: "acme-app", loop: "ada" }] },
          unsure: { text: "Could not tell which version this loop runs:", loops: [{ project: "acme-app", loop: "cy" }] },
        },
      ],
    });
  });

  it("why a pull cannot work, in place of the command", () => {
    const why = "it has commits of its own that are not on origin/main";
    const [checkout] = harnessNotice(view({ checkouts: [behind(1, HOUR, { update: { why } })] }), NOW)!.checkouts;
    expect(checkout).toMatchObject({ more: null, update: { why: `A pull cannot update it: ${why}.` }, old: null, unsure: null });
  });

  it("why a checkout is unknown, beside one that is current", () => {
    const { checkouts } = harnessNotice(view({ checkouts: [unknown, current] }), NOW)!;
    expect(checkouts.map(({ status }) => status)).toEqual([
      "Could not check whether it is missing merged changes: git fetch failed twice.",
      "It has every merged change.",
    ]);
  });

  it("that no loop was found, that they could not be read, and why the reading failed", () => {
    const none = harnessNotice(view({ loops: "none", checkouts: [behind(1, HOUR)] }), NOW)!;
    expect(none.loops).toBe("No running loop was found.");
    expect(none.checkouts[0]!.update).toMatchObject({ lead: "To update it, run:" });
    expect(harnessNotice(view({ problem: "harness-version.ts exited 1", loops: "unreadable", checkouts: [] }), NOW)).toMatchObject({
      problem: "The check failed: harness-version.ts exited 1.",
      loops: "Could not tell which loops are running.",
      checkouts: [],
    });
  });
});
