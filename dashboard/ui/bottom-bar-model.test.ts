import { describe, expect, it } from "vitest";

import { awaitsApproval, badgeCount, barPlaceOf, keyboardOpen, mainRedWords, needsOperator } from "./bottom-bar-model";

describe("the bar", () => {
  it("has a place for four pages", () => {
    for (const page of ["agents", "backlog", "notifications", "project"]) expect(barPlaceOf(page), page).toEqual({ page, behind: false });
  });

  it("puts an agent's page behind Agents, and every other page behind Project", () => {
    expect(barPlaceOf("loop")).toEqual({ page: "agents", behind: true });
    for (const page of ["ci", "usage", "labels", "settings", "host-settings", "states"]) expect(barPlaceOf(page), page).toEqual({ page: "project", behind: true });
  });

  it("marks Project only while a main is known to be red, and says where", () => {
    expect(mainRedWords(undefined)).toBeNull();
    expect(mainRedWords([{ repo: null, state: "green" }, { repo: "web", state: "unread" }, { repo: "api", state: "unknown" }])).toBeNull();
    expect(mainRedWords([{ repo: null, state: "red" }, { repo: "web", state: "green" }])).toBe("main is red");
    expect(mainRedWords([{ repo: null, state: "green" }, { repo: "web", state: "red" }])).toBe("main is red in web");
    expect(mainRedWords([{ repo: null, state: "red" }, { repo: "web", state: "red" }])).toBe("main is red in 2 repositories");
  });

  it("writes a count in at most three characters", () => {
    expect([1, 99, 100, 4000].map(badgeCount)).toEqual(["1", "99", "99+", "99+"]);
  });
});

describe("an agent needs the operator", () => {
  const alive = { supervisor: "alive", loopStatus: "running" } as const;

  it("while a live one is held for an approval", () => {
    expect(needsOperator(alive, "approval")).toBe(true);
    expect(awaitsApproval({ supervisor: "dead" }, "approval")).toBe(false);
    expect(needsOperator({ ...alive, supervisor: "dead" }, "approval")).toBe(false);
  });

  it("when it stopped on an error or is blocked, but not when the operator paused it", () => {
    expect(needsOperator({ supervisor: "dead", loopStatus: "failed" }, null)).toBe(true);
    expect(needsOperator({ ...alive, loopStatus: "blocked" }, null)).toBe(true);
    expect(needsOperator({ ...alive, loopStatus: "blocked" }, "pause")).toBe(false);
  });

  it("not by a block whose hold is not read yet, which may be the operator's own pause", () => {
    expect(needsOperator({ ...alive, loopStatus: "blocked" }, undefined)).toBe(false);
    expect(needsOperator({ ...alive, loopStatus: "failed" }, undefined)).toBe(true);
  });

  it("not while it works, idles or is paused", () => {
    expect(needsOperator(alive, null)).toBe(false);
    expect(needsOperator({ ...alive, loopStatus: "idle" }, null)).toBe(false);
    expect(needsOperator(alive, "pause")).toBe(false);
  });
});

describe("the keyboard is open", () => {
  const whole = { height: 844, offsetTop: 0, scale: 1 };
  const page = { typing: true, frame: 844, tallest: 844, seen: whole };

  it("when it is drawn over the page", () => {
    expect(keyboardOpen({ ...page, seen: { ...whole, height: 500 } })).toBe(true);
  });

  it("when it made the page shorter", () => {
    expect(keyboardOpen({ ...page, frame: 540, seen: { ...whole, height: 540 } })).toBe(true);
    expect(keyboardOpen({ ...page, frame: 500, tallest: 500, seen: null })).toBe(true);
  });

  it("not by a field alone, a browser's bar or two fingers' zoom", () => {
    expect(keyboardOpen(page)).toBe(false);
    expect(keyboardOpen({ ...page, frame: 780, seen: { ...whole, height: 780 } })).toBe(false);
    expect(keyboardOpen({ ...page, seen: { height: 400, offsetTop: 0, scale: 2 } })).toBe(false);
  });

  it("not on a low screen with no field in focus", () => {
    expect(keyboardOpen({ ...page, typing: false, frame: 500, seen: { ...whole, height: 500 } })).toBe(false);
  });
});
