import { describe, expect, it } from "vitest";
import type { ClaimLease, LeaseClock, LeaseStore } from "./claim-lease";
import { main, parseLabels, parsePrs, resumeHolder, type OpenPr, type ResumeHolderDeps, type ResumeHolderInput } from "./resume-holder";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ROSTER = ["ralph", "remo", "rafa"] as const;
// The pid check is injected so a lease's liveness does not depend on this host's processes.
const clock: LeaseClock = { nowMs: NOW, pidAlive: () => true };

const lease = (loop: string, issue: number, expiresInMs: number, pid: number | null = 4242): ClaimLease => ({
  version: 1,
  issue,
  run: `${loop}-run`,
  owner: loop,
  loop,
  pid,
  host: "acme-host",
  worktree: `/tmp/acme-${loop}`,
  branch: `${loop}/${issue}`,
  claim: "claim",
  logs: "logs",
  usageLedger: "ledger",
  claimedAt: new Date(NOW - 60_000).toISOString(),
  heartbeatAt: new Date(NOW - 1_000).toISOString(),
  expiresAt: new Date(NOW + expiresInMs).toISOString(),
  attempt: 1,
  history: [],
});

const store = (...leases: ClaimLease[]): LeaseStore => ({
  version: 1,
  leases: Object.fromEntries(leases.map((entry) => [String(entry.issue), entry])),
});

const stamped = (loop: string, number: number, headRefName: string): OpenPr => ({
  number,
  headRefName,
  // It closes the ticket its branch names, as a loop's PR does.
  body: `Closes #${/\/(\d+)/.exec(headRefName)?.[1] ?? ""}\n\n🤖 ${loop[0]!.toUpperCase()}${loop.slice(1)} loop — run 2026-12-10`,
});

const input = (over: Partial<ResumeHolderInput> = {}): ResumeHolderInput => ({
  ticket: 42,
  loop: "ralph",
  roster: ROSTER,
  labels: [],
  leases: store(),
  clock,
  prs: () => [],
  ...over,
});

describe("resumeHolder", () => {
  it("names another loop that carries -wip with a live lease", () => {
    expect(resumeHolder(input({ labels: ["Remo-WIP"], leases: store(lease("remo", 42, 60_000)) }))).toEqual({
      loop: "remo",
      why: "#42 carries remo-wip with a live lease",
    });
  });

  it("does not count another loop's -wip once its lease has expired", () => {
    const dead: LeaseClock = { nowMs: NOW, pidAlive: () => false };
    expect(resumeHolder(input({ labels: ["remo-wip"], leases: store(lease("remo", 42, -60_000)), clock: dead }))).toBeNull();
  });

  it("counts another loop's -wip with no lease, as the frontier does", () => {
    expect(resumeHolder(input({ labels: ["remo-wip"] }))).toEqual({
      loop: "remo",
      why: "#42 carries remo-wip with no lease on this host",
    });
  });

  it("does not count another loop's -wip once this loop's own lease is the expired one under it", () => {
    const dead: LeaseClock = { nowMs: NOW, pidAlive: () => false };
    expect(resumeHolder(input({ labels: ["remo-wip"], leases: store(lease("ralph", 42, -60_000)), clock: dead }))).toBeNull();
  });

  it("reads a PR that closes another repository's issue as this ticket's only when the tickets are there (#924)", () => {
    const closing = (body: string): (() => OpenPr[]) => () => [{ number: 42, headRefName: "remo/fix", body: `${body}\n\n🤖 Remo loop — run 2026-12-10` }];
    const held = (body: string, elsewhere: string | null): boolean => resumeHolder(input({ prs: closing(body), elsewhere })) !== null;
    expect([held("Closes #42", null), held("Closes acme/tickets#42", null)]).toEqual([true, false]);
    expect([held("Closes #42", "acme/tickets"), held("Closes acme/tickets#42", "acme/tickets"), held("Closes acme/tickets#421", "acme/tickets")]).toEqual([false, true, false]);
  });

  it("never counts its own -wip", () => {
    expect(resumeHolder(input({ labels: ["ralph-wip"], leases: store(lease("ralph", 42, 60_000)) }))).toBeNull();
  });

  it("names another loop whose stamped PR is open on the ticket's branch", () => {
    expect(resumeHolder(input({ prs: () => [stamped("remo", 57, "remo/42-fix-thing")] }))).toEqual({
      loop: "remo",
      why: "remo's PR #57 is open on #42",
    });
    expect(resumeHolder(input({ prs: () => [stamped("rafa", 58, "rafa/42")] }))?.loop).toBe("rafa");
  });

  it("ignores a PR for a different ticket", () => {
    expect(resumeHolder(input({ prs: () => [stamped("remo", 57, "remo/420-x")] }))).toBeNull();
  });

  it("never counts its own PR", () => {
    expect(resumeHolder(input({ prs: () => [stamped("ralph", 57, "ralph/42-x")] }))).toBeNull();
  });

  it("ignores an unstamped PR", () => {
    expect(resumeHolder(input({ prs: () => [{ number: 57, headRefName: "remo/42-x", body: "Closes #42" }] }))).toBeNull();
  });

  it("reads labels before PRs", () => {
    expect(
      resumeHolder(input({
        labels: ["rafa-wip"],
        leases: store(lease("rafa", 42, 60_000)),
        prs: () => { throw new Error("gh pr list exited 1"); },
      }))?.loop,
    ).toBe("rafa");
  });

  it("names another loop whose stamped PR closes the ticket from another branch", () => {
    const pr = { number: 59, headRefName: "remo/41-unit", body: "Fixes #41\nCloses #42\n\n🤖 Remo loop — run x" };
    expect(resumeHolder(input({ prs: () => [pr] }))).toEqual({ loop: "remo", why: "remo's PR #59 is open on #42" });
    const quoted = { ...pr, body: "Closes #41, after `Closes #42`\n\n🤖 Remo loop — run x" };
    expect(resumeHolder(input({ prs: () => [quoted] }))).toBeNull();
  });
});

describe("main", () => {
  const deps = (over: Partial<ResumeHolderDeps> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const value: ResumeHolderDeps = {
      env: { RALPH_LOOP_NAME: "ralph" },
      roster: () => ROSTER,
      labels: () => ["remo-wip"],
      leases: () => store(lease("remo", 42, 60_000)),
      prs: () => [],
      now: () => NOW,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      ...over,
    };
    return { value, out, err };
  };

  it("prints held with the holder and why", () => {
    // A lease whose pid is null and not yet expired is "reconnecting": live without probing a pid.
    const d = deps({ leases: () => store(lease("remo", 42, 60_000, null)) });
    expect(main(["42"], d.value)).toBe(0);
    expect(d.out).toEqual(["held\tremo\t#42 carries remo-wip with a live lease"]);
  });

  it("prints free when nobody else holds the ticket", () => {
    const d = deps({ labels: () => [] });
    expect(main(["42"], d.value)).toBe(0);
    expect(d.out).toEqual(["free"]);
  });

  it("exits 1 with nothing on stdout when a read fails", () => {
    const d = deps({ prs: () => { throw new Error("gh pr list exited 1"); }, labels: () => [] });
    expect(main(["42"], d.value)).toBe(1);
    expect(d.out).toEqual([]);
    expect(d.err.join("\n")).toContain("gh pr list exited 1");
  });

  it("exits 1 without RALPH_LOOP_NAME or a ticket", () => {
    const missing = deps({ env: {} });
    expect(main(["42"], missing.value)).toBe(1);
    expect(missing.out).toEqual([]);
    const bad = deps();
    expect(main(["x"], bad.value)).toBe(1);
    expect(main([], bad.value)).toBe(1);
    expect(bad.out).toEqual([]);
  });

  it("refuses malformed tracker and gh output", () => {
    expect(() => parseLabels({ labels: [{ name: "remo-wip" }] })).toThrow();
    expect(parseLabels({ labels: ["remo-wip"] })).toEqual(["remo-wip"]);
    expect(() => parsePrs({})).toThrow();
    expect(parsePrs([{ number: 1, headRefName: "remo/1", body: null }])).toEqual([{ number: 1, headRefName: "remo/1", body: "" }]);
  });
});
