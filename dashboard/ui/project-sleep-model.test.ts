// @vitest-environment node
import { describe, expect, it } from "vitest";

import { PROJECT_SLEEP_WHY_MAX, type ProjectSleepView } from "../contracts";
import {
  asleepLine,
  settleToggle,
  sleepBody,
  sleepState,
  WAKE_BODY,
  wakeInstant,
  wakeLine,
  wakePreview,
  whyHint,
} from "./project-sleep-model";

const SINCE = "2026-11-05T03:00:00.000Z";
const format = (iso: string) => `<${iso}>`;
const AWAKE: ProjectSleepView = { asleep: false, since: null, why: null, by: null, until: null, problem: null };
const ASLEEP: ProjectSleepView = { asleep: true, since: SINCE, why: "deploy freeze", by: "dashboard", until: null, problem: null };
const at = new Date(0);

describe("the sleep state", () => {
  it("hides while loading, and on a server without the route", () => {
    expect(sleepState({ state: "loading" }, format)).toEqual({ kind: "hidden" });
    expect(sleepState({ state: "error", message: "not found", status: 404, data: null }, format)).toEqual({ kind: "hidden" });
  });

  it("reads awake and asleep, with the banner's line", () => {
    expect(sleepState({ state: "ready", data: AWAKE, at, snapshotAt: null }, format)).toEqual({ kind: "awake" });
    expect(sleepState({ state: "ready", data: ASLEEP, at, snapshotAt: null }, format)).toEqual({
      kind: "asleep",
      since: SINCE,
      why: "deploy freeze",
      by: "dashboard",
      until: null,
      line: `Asleep since <${SINCE}> — deploy freeze`,
    });
  });

  it("shows the CLI's problem rather than a state it does not know", () => {
    const data = { ...AWAKE, problem: "not a git checkout" };
    expect(sleepState({ state: "ready", data, at, snapshotAt: null }, format)).toEqual({ kind: "unknown", problem: "not a git checkout" });
  });

  it("keeps the last answer through a failed poll, and says why when there is none", () => {
    expect(sleepState({ state: "error", message: "HTTP 500", status: 500, data: ASLEEP }, format)).toMatchObject({ kind: "asleep" });
    expect(sleepState({ state: "error", message: "HTTP 500", status: 500, data: null }, format)).toEqual({ kind: "unknown", problem: "HTTP 500" });
  });
});

describe("the banner's line", () => {
  it("leaves out a reason that was not given", () => {
    expect(asleepLine({ since: SINCE, why: null }, format)).toBe(`Asleep since <${SINCE}>`);
    expect(asleepLine({ since: SINCE, why: "release" }, format)).toBe(`Asleep since <${SINCE}> — release`);
  });
});

const ZONE = "America/Santiago";
// Thu 3 Dec 2026, 04:40 in Santiago (UTC−3 in December).
const NOW = new Date("2026-12-03T07:40:00.000Z");

describe("a wake time", () => {
  it("reads each choice as an instant in the zone", () => {
    expect(wakeInstant({ kind: "never" }, ZONE, NOW)).toEqual({ ok: true, until: null });
    expect(wakeInstant({ kind: "in", hours: 4 }, ZONE, NOW)).toEqual({ ok: true, until: new Date("2026-12-03T11:40:00.000Z") });
    expect(wakeInstant({ kind: "tomorrow" }, ZONE, NOW)).toEqual({ ok: true, until: new Date("2026-12-04T11:00:00.000Z") });
    expect(wakeInstant({ kind: "at", local: "2026-12-07T08:00" }, ZONE, NOW)).toEqual({
      ok: true,
      until: new Date("2026-12-07T11:00:00.000Z"),
    });
  });

  it("reads a wall time in a spring-forward gap after the clocks move", () => {
    // Santiago skips 00:00–01:00 on 6 Sep 2026; 00:30 is read as 01:30 −03.
    const before = new Date("2026-09-01T00:00:00.000Z");
    expect(wakeInstant({ kind: "at", local: "2026-09-06T00:30" }, ZONE, before)).toEqual({
      ok: true,
      until: new Date("2026-09-06T04:30:00.000Z"),
    });
  });

  it("refuses an empty, invalid or past time", () => {
    expect(wakeInstant({ kind: "at", local: "" }, ZONE, NOW)).toMatchObject({ ok: false });
    expect(wakeInstant({ kind: "at", local: "2026-02-31T08:00" }, ZONE, NOW)).toMatchObject({ ok: false });
    expect(wakeInstant({ kind: "at", local: "2026-12-03T04:00" }, ZONE, NOW)).toEqual({
      ok: false,
      error: "Thu 3 Dec, 04:00 has already passed.",
    });
  });

  it("previews the choice before it is confirmed", () => {
    expect(wakePreview({ kind: "never" }, ZONE, NOW)).toBe("Sleeps until you wake it");
    expect(wakePreview({ kind: "tomorrow" }, ZONE, NOW)).toBe("Wakes Fri 4 Dec, 08:00 (in 1 d 3 h)");
    expect(wakePreview({ kind: "at", local: "" }, ZONE, NOW)).toBe("Pick a date and time to wake at.");
  });

  it("says when an asleep project wakes, and reads it awake once that has passed", () => {
    const until = "2026-12-03T11:00:00.000Z";
    expect(wakeLine(until, ZONE, NOW)).toBe("wakes Thu 3 Dec, 08:00 · in 3 h 20 m");
    expect(asleepLine({ since: SINCE, why: null, until }, format, ZONE, NOW)).toBe(
      `Asleep since <${SINCE}> — wakes Thu 3 Dec, 08:00 · in 3 h 20 m`,
    );
    const data = { ...ASLEEP, until };
    expect(sleepState({ state: "ready", data, at, snapshotAt: null }, format, ZONE, NOW)).toMatchObject({
      kind: "asleep",
      until,
      line: `Asleep since <${SINCE}> — deploy freeze — wakes Thu 3 Dec, 08:00 · in 3 h 20 m`,
    });
    expect(sleepState({ state: "ready", data, at, snapshotAt: null }, format, ZONE, new Date(until))).toEqual({ kind: "awake" });
  });
});

describe("the toggle's bodies", () => {
  it("sends a reason folded to one line, and none when blank", () => {
    expect(sleepBody("  release\n day ")).toEqual({ asleep: true, why: "release day" });
    expect(sleepBody("   ")).toEqual({ asleep: true });
    expect(sleepBody("", new Date("2026-12-07T11:00:00.000Z"))).toEqual({ asleep: true, until: "2026-12-07T11:00:00.000Z" });
    expect(WAKE_BODY).toEqual({ asleep: false });
  });

  it("hints at an overlong reason before the route refuses it", () => {
    expect(whyHint("x".repeat(PROJECT_SLEEP_WHY_MAX))).toBeNull();
    expect(whyHint("x".repeat(PROJECT_SLEEP_WHY_MAX + 1))).toMatch(/under 500/);
  });
});

describe("one toggle's answer", () => {
  it("is ok only when the project is now as asked", () => {
    expect(settleToggle(true, { ok: true, value: ASLEEP })).toEqual({ ok: true });
    expect(settleToggle(false, { ok: true, value: AWAKE })).toEqual({ ok: true });
    expect(settleToggle(true, { ok: true, value: AWAKE })).toEqual({ ok: false, message: "The project is still awake." });
  });

  it("fails on a refusal, an empty answer and a view with a problem", () => {
    const refused = { ok: false as const, error: { kind: "ControlRequestError", message: "'asleep' is required", status: 400 } };
    expect(settleToggle(true, refused)).toEqual({ ok: false, message: "ControlRequestError: 'asleep' is required" });
    expect(settleToggle(true, { ok: true, value: null })).toMatchObject({ ok: false });
    expect(settleToggle(true, { ok: true, value: { ...AWAKE, problem: "no bun" } })).toEqual({ ok: false, message: "no bun" });
  });

  it("is null, nothing to show, when the request was cancelled", () => {
    const cancelled = { ok: false as const, error: { kind: "Aborted", message: "the request was cancelled", status: null } };
    expect(settleToggle(true, cancelled)).toBeNull();
    expect(settleToggle(false, cancelled)).toBeNull();
  });

  it("fails a timed sleep when the standing sleep kept another wake time, or none", () => {
    const until = "2026-12-07T11:00:00.000Z";
    expect(settleToggle(true, { ok: true, value: { ...ASLEEP, until: "2026-12-07T11:00:00Z" } }, until)).toEqual({ ok: true });
    expect(settleToggle(true, { ok: true, value: ASLEEP }, until)).toEqual({
      ok: false,
      message: "The project was already asleep, with no wake time, and that sleep was kept. Wake it first to set a new wake time.",
    });
    expect(settleToggle(true, { ok: true, value: { ...ASLEEP, until: "2026-12-08T11:00:00.000Z" } }, until)).toMatchObject({ ok: false });
    // An untimed sleep over a timed one stays the idempotent no-op it was.
    expect(settleToggle(true, { ok: true, value: { ...ASLEEP, until } })).toEqual({ ok: true });
  });
});
