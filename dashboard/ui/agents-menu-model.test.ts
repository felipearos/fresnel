// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { JavView, VerifierView } from "../contracts";
import { agentEntry, routingEntry, rulesGlance, ruleWords, worstTone } from "./agents-menu-model";

const VIEW: VerifierView = { baseBranch: "main", rostered: true, configured: true, rules: { mode: "report" }, pending: null, configChanges: "commit" };
const JAV = { config: { enabled: true, labels: ["difficulty:easy", "difficulty:hard"], routes: {} }, problems: [] } as unknown as JavView;

describe("agentEntry", () => {
  it("says why there is no sheet: no loop holds the role, or the dashboard is remote", () => {
    expect(agentEntry("verifier", { rostered: false, remote: false, view: null })).toMatchObject({ state: "no loop", available: false });
    expect(agentEntry("sentinel", { rostered: true, remote: true, view: null })).toMatchObject({ state: "local only", available: false });
  });

  it("names the mode while on, and warns while off or not set up", () => {
    expect(agentEntry("verifier", { rostered: true, remote: false, view: VIEW })).toMatchObject({ state: "on · report", tone: "good" });
    expect(agentEntry("verifier", { rostered: true, remote: false, view: { ...VIEW, rules: { enabled: false } } })).toMatchObject({ state: "off", tone: "warn" });
    expect(agentEntry("verifier", { rostered: true, remote: false, view: { ...VIEW, configured: false, rules: null } })).toMatchObject({
      state: "not set up",
      tone: "warn",
      available: true,
    });
  });
});

describe("routingEntry", () => {
  it("puts problems first, then on with its label count, then off", () => {
    expect(routingEntry({ ...JAV, problems: ["x"] })).toMatchObject({ state: "1 problem", tone: "bad" });
    expect(routingEntry(JAV)).toMatchObject({ state: "on · 2 labels", tone: "good" });
    expect(routingEntry({ ...JAV, config: { ...JAV.config, enabled: false } })).toMatchObject({ state: "off", tone: "idle" });
    expect(routingEntry(null)).toMatchObject({ state: "…", tone: "idle" });
  });
});

describe("a failed read", () => {
  it("is a warning row, never a neutral \"…\" or the last state it read", () => {
    expect(agentEntry("verifier", { rostered: true, remote: false, view: null, failed: true })).toMatchObject({ state: "unreadable", tone: "bad" });
    expect(agentEntry("verifier", { rostered: true, remote: false, view: VIEW, failed: true })).toMatchObject({ state: "unreadable", tone: "bad" });
    expect(routingEntry(JAV, true)).toMatchObject({ state: "unreadable", tone: "bad" });
  });
});

describe("worstTone", () => {
  it("is the worst row's tone", () => {
    expect(worstTone([routingEntry(JAV), routingEntry({ ...JAV, problems: ["x"] })])).toBe("bad");
    expect(worstTone([])).toBe("idle");
  });
});

describe("rulesGlance", () => {
  const rule = (sheet: "verifier" | "sentinel", over: { view?: VerifierView | null; failed?: boolean; remote?: boolean; rostered?: boolean } = {}) =>
    agentEntry(sheet, { rostered: true, remote: false, view: VIEW, ...over });
  const off = rule("verifier", { view: { ...VIEW, rules: { enabled: false } } });
  const unset = rule("sentinel", { view: { ...VIEW, configured: false, rules: null } });
  const routingOff = routingEntry({ ...JAV, config: { ...JAV.config, enabled: false } });

  it("says the worst first: a problem, a setup that is missing, a read that failed", () => {
    expect(rulesGlance([unset, routingEntry({ ...JAV, problems: ["x"] })])).toEqual({ text: "1 problem", tone: "bad" });
    expect(rulesGlance([unset, rule("verifier", { failed: true })])).toEqual({ text: "1 needs setup", tone: "warn" });
    expect(rulesGlance([unset, unset])).toMatchObject({ text: "2 need setup" });
    expect(rulesGlance([rule("verifier", { failed: true }), routingEntry(JAV)])).toEqual({ text: "Not read", tone: "warn", unread: true });
  });

  it("counts what is on once every row is read, and leaves what somebody switched off alone", () => {
    expect(rulesGlance([rule("verifier"), routingEntry(null)])).toBeNull();
    expect(rulesGlance([rule("verifier"), off, routingEntry(JAV)])).toEqual({ text: "2 on", tone: "quiet" });
    expect(rulesGlance([off, routingOff])).toEqual({ text: "All off", tone: "quiet" });
    expect(rulesGlance([rule("verifier", { rostered: false }), routingEntry(JAV)])).toEqual({ text: "1 on", tone: "quiet" });
  });

  it("speaks for the routing alone on the hosted page, which reads no other rule", () => {
    expect(rulesGlance([rule("verifier", { remote: true }), routingOff])).toEqual({ text: "Routing off", tone: "quiet" });
  });

  it("words each state for a list", () => {
    expect([rule("verifier"), off, unset, rule("verifier", { failed: true }), rule("verifier", { remote: true }), rule("verifier", { rostered: false }), routingEntry(null)].map(ruleWords)).toEqual([
      "On · report",
      "Off",
      "Needs setup",
      "Not read",
      "Local dashboard only",
      "No loop",
      null,
    ]);
  });
});
