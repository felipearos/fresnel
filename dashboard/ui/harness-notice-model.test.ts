import { describe, expect, it } from "vitest";

import type { HarnessCheckoutView, HarnessLoopView, HarnessVersionView } from "../contracts";
import { followsUpdate, harnessNotice } from "./harness-notice-model";

const AT = "2026-12-31T12:00:00.000Z";
const LATER = "2026-12-31T12:05:00.000Z";

const current = (...loops: HarnessLoopView[]): HarnessCheckoutView => ({ path: "/h/ralph", state: "current", reason: null, missing: null, update: null, loops });
const behind = (count: number, ...loops: HarnessLoopView[]): HarnessCheckoutView => ({
  ...current(...loops),
  state: "behind",
  missing: { count, oldestAt: AT, subjects: ["gates: a fix (#2)"], more: count - 1 },
  update: { command: "git -C /h/ralph pull --ff-only" },
});
const stuck = (path = "/h/ralph"): HarnessCheckoutView => ({ ...behind(1), path, update: { why: "its branch does not track origin/main" } });
const unknown = (path = "/h/ralph"): HarnessCheckoutView => ({ ...current(), path, state: "unknown", reason: "git fetch failed twice" });

const fresh = (loop: string, over: Partial<HarnessLoopView> = {}): HarnessLoopView => ({ project: "acme-app", loop, harness: "current", ...over });
const old = (loop: string, state: NonNullable<HarnessLoopView["reload"]>["state"], over: Partial<HarnessLoopView> = {}, ticket: number | null = null): HarnessLoopView =>
  fresh(loop, { harness: "old", reload: { state, why: state === "failed" ? "disk full" : null, ticket }, ...over });
const view = (checkouts: HarnessCheckoutView[], over: Partial<HarnessVersionView> = {}): HarnessVersionView => ({ readAt: AT, problem: null, loops: "found", checkouts, update: null, ...over });
const run = (over: Partial<NonNullable<HarnessVersionView["update"]>> = {}) => ({ update: { startedAt: AT, endedAt: AT, problem: null, failed: [], ...over } });
const other = { project: "acme-site" };

describe("when the update strip shows", () => {
  it("not before a reading, nor while everything is current", () => {
    expect(harnessNotice(null)).toBeNull();
    expect(harnessNotice(view([behind(1)], { readAt: null }))).toBeNull();
    expect(harnessNotice(view([current(fresh("ada", { asked: true }))]))).toBeNull();
    expect(harnessNotice(view([], { loops: "none" }))).toBeNull();
  });

  it("not for an agent whose version cannot be told, or agents that could not be listed", () => {
    expect(harnessNotice(view([current(fresh("ada", { harness: "unknown" }))]))).toBeNull();
    expect(harnessNotice(view([current()], { loops: "unreadable" }))).toBeNull();
  });
});

describe("an update that is ready", () => {
  it("counts the changes, and the agents a press restarts", () => {
    const notice = harnessNotice(view([behind(1, fresh("ada"), fresh("bo"), fresh("cy", other), fresh("dex", { harness: "unknown" }))]))!;
    expect(notice).toMatchObject({ kind: "ready", warn: false, line: "Update ready · 1 change", restarts: "3 in 2 projects", action: "Update all agents", changes: { subjects: ["gates: a fix (#2)"], more: 0 } });
    expect(notice.unsure).toEqual([{ project: "acme-app", loop: "dex" }]);
    expect(harnessNotice(view([behind(3, fresh("ada"))]))).toMatchObject({ line: "Update ready · 3 changes", restarts: "1 in acme-app" });
    expect(harnessNotice(view([behind(3, fresh("ada"))]), null, () => "Acme app")).toMatchObject({ restarts: "1 in Acme app" });
    expect(harnessNotice(view([behind(3)], { loops: "none" }))).toMatchObject({ restarts: "None", action: "Update" });
  });

  it("never holds the command or the path of the normal case", () => {
    expect(JSON.stringify(harnessNotice(view([behind(2, fresh("ada"))])))).not.toMatch(/git |\/h\//);
  });

  it("counts the agents left on old code when there is nothing to install", () => {
    expect(harnessNotice(view([current(old("ada", "not-asked"), old("bo", "not-asked"), fresh("cy"))]))).toMatchObject({ kind: "ready", line: "Update ready · 2 agents", restarts: "2 in acme-app", changes: null });
    // A snapshot an older bridge pushed says nothing of a reload.
    expect(harnessNotice(view([current(fresh("ada", { harness: "old" }))]))).toMatchObject({ line: "Update ready · 1 agent" });
  });

  it("does not add up two copies, which mostly miss the same changes", () => {
    expect(harnessNotice(view([behind(3, fresh("ada")), { ...behind(1, fresh("bo", other)), path: "/h/two" }]))).toMatchObject({ line: "Update ready · 3 changes", restarts: "2 in 2 projects" });
  });
});

describe("an update that is under way", () => {
  it("is starting until the agents are asked, from the press on", () => {
    const starting = { kind: "starting", line: "Updating…", action: null };
    expect(harnessNotice(view([behind(1, fresh("ada"))], run({ endedAt: null })))).toMatchObject(starting);
    // The reading a hosted page has is older than its press.
    expect(harnessNotice(view([behind(1, fresh("ada"))]), LATER)).toMatchObject(starting);
    expect(harnessNotice(view([behind(1, fresh("ada"))], run()), LATER)).toMatchObject(starting);
    expect(harnessNotice(view([behind(1, fresh("ada"))], run()), AT)).toMatchObject({ kind: "ready" });
  });

  it("counts the asked agents from the reading alone, and says who finishes what", () => {
    const notice = harnessNotice(
      view([
        current(
          fresh("ada", { asked: true }),
          old("rita", "asked", { asked: true }, 6310),
          old("mia", "asked", { asked: true }),
          old("pam", "paused", { ...other, asked: true }),
          // Done, though the code has moved on again since.
          old("bo", "not-asked", { ...other, asked: true }),
          // Neither was asked.
          fresh("new"),
          old("cy", "cannot"),
        ),
      ]),
    )!;
    expect(notice).toMatchObject({ kind: "updating", line: "Updating · 2 of 5 agents", action: null, cannot: [{ loop: "cy" }] });
    expect(notice.progress).toEqual({
      done: 2,
      total: 5,
      rows: [
        { project: "acme-app", done: 1, total: 3, waiting: ["rita finishes #6310", "mia finishes its work"] },
        { project: "acme-site", done: 1, total: 2, waiting: ["pam is paused, and updates when you resume it"] },
      ],
    });
  });

  it("does not count an agent as updated when its version cannot be told", () => {
    const notice = harnessNotice(view([current(fresh("ada", { harness: "unknown", asked: true }), old("rita", "asked", { ...other, asked: true }))]));
    expect(notice).toMatchObject({ line: "Updating · 0 of 2 agents" });
  });

  it("is still shown while only a paused agent is left, and asks no more often for it", () => {
    const waiting = harnessNotice(view([current(fresh("ada", { asked: true }), old("pam", "paused", { asked: true }))]));
    expect(waiting).toMatchObject({ kind: "waiting", line: "Updating · 1 of 2 agents" });
    expect(followsUpdate(waiting)).toBe(false);
    expect(followsUpdate(harnessNotice(view([current(old("ada", "asked"))])))).toBe(true);
    expect(followsUpdate(null)).toBe(false);
  });
});

describe("what needs somebody", () => {
  it("says an update that did not work, with its reason, and offers it again", () => {
    const notice = harnessNotice(view([behind(1, fresh("ada"))], run({ problem: "The harness could not be checked." })));
    expect(notice).toMatchObject({ kind: "failed", warn: true, line: "The update did not work", problems: ["The harness could not be checked."], action: "Try again" });
  });

  it("names the agents that did not take it, each once", () => {
    const failed = [{ project: "acme-app", loop: "ada", why: "again" }, { project: "acme-app", loop: "bo", why: "locked" }, { project: "acme-app", loop: "cy", why: "gone" }];
    const notice = harnessNotice(view([current(old("ada", "failed"), fresh("bo"), fresh("cy", { harness: "unknown" }))], run({ failed })))!;
    expect(notice).toMatchObject({ kind: "failed", line: "ada did not update", action: "Try again" });
    // `bo` runs the newest code by now.
    expect(notice.failed).toEqual([{ project: "acme-app", loop: "ada", why: "disk full" }, { project: "acme-app", loop: "cy", why: "gone" }]);
  });

  it("says why new code cannot be installed, in place of the button", () => {
    const notice = harnessNotice(view([stuck()]))!;
    expect(notice).toMatchObject({ kind: "blocked", warn: true, line: "An update cannot be installed", action: null, restarts: null });
    expect(notice.problems).toEqual(["The new code cannot be installed: its branch does not track origin/main. This has to be fixed on the machine first."]);
  });

  it("names the copy only when there are several", () => {
    expect(harnessNotice(view([behind(1, fresh("ada")), stuck("/h/two"), unknown("/h/three")]))).toMatchObject({
      kind: "ready",
      problems: [expect.stringContaining("cannot be installed in /h/two: "), "Could not check for new code in /h/three: git fetch failed twice."],
    });
  });

  it("names the agents that need one restart by hand", () => {
    expect(harnessNotice(view([current(old("ada", "cannot"))]))).toMatchObject({ kind: "restart", line: "ada needs a restart", action: null, cannot: [{ project: "acme-app", loop: "ada" }] });
    expect(harnessNotice(view([current(old("ada", "cannot"), old("bo", "cannot"), old("pam", "paused"))]))).toMatchObject({ line: "2 agents need a restart", progress: { done: 0, total: 1 } });
    // A press restarts the others only.
    expect(harnessNotice(view([behind(1, fresh("cy"), old("ada", "cannot"))]))).toMatchObject({ kind: "ready", restarts: "1 in acme-app", cannot: [{ loop: "ada" }] });
  });

  it("says that the check itself failed", () => {
    expect(harnessNotice(view([], { problem: "harness-version.ts did not finish", loops: "unreadable" }))).toMatchObject({
      kind: "unchecked",
      warn: true,
      line: "Could not check for updates",
      problems: ["The check failed: harness-version.ts did not finish."],
    });
    expect(harnessNotice(view([unknown()]))).toMatchObject({ kind: "unchecked", problems: ["Could not check for new code: git fetch failed twice."] });
  });
});
