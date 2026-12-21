import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { FrontierRead, FrontierView } from "./contracts";
import { readTicketTrails } from "./ticket-trails";

const NOW = Date.parse("2026-12-03T16:00:00.000Z");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const view = (numbers: number[]): FrontierView =>
  ({
    inFlight: numbers.map((number) => ({ number, title: `ticket ${number}`, loop: "remo", claim: "remo-wip", queued: false })),
  }) as unknown as FrontierView;

const read = (numbers: number[], prs: { issue: number; pr: number }[] = []): FrontierRead => ({
  readAt: new Date(NOW).toISOString(),
  view: view(numbers),
  problem: null,
  prs: prs.map((pull) => ({ ...pull, state: "failing" as const, draft: false, mergedAt: null })),
});

/** A main checkout with a ledger, and a loop worktree with wait results. */
function project(ledger: object[], waits: { name: string; body: object; at: string }[]) {
  const root = mkdtempSync(join(tmpdir(), "ticket-trails-"));
  dirs.push(root);
  const main = join(root, "main");
  mkdirSync(join(main, ".git", "ralph", "speed"), { recursive: true });
  writeFileSync(join(main, ".git", "ralph", "speed", "remo.jsonl"), `${ledger.map((line) => JSON.stringify(line)).join("\n")}\n{torn`);
  const loop = join(root, "remo-loop");
  mkdirSync(join(loop, ".ralph", "logs"), { recursive: true });
  for (const wait of waits) {
    const path = join(loop, ".ralph", "logs", wait.name);
    writeFileSync(path, JSON.stringify(wait.body));
    utimesSync(path, new Date(wait.at), new Date(wait.at));
  }
  return { main, loop };
}

const event = (kind: string, at: string, over: object = {}) => ({
  v: 1,
  at,
  kind,
  loop: "remo",
  project: "acme-widgets",
  ticket: "42",
  session: null,
  run: "run-1",
  iteration: null,
  ...over,
});

const red = (pr: string) => ({ outcome: "red", mode: "ci", pr, checks: [{ name: "buildkite/acme", state: "fail", url: "https://ci.example/builds/1" }], elapsedSeconds: 300 });

describe("readTicketTrails", () => {
  it("counts the iterations since the claim and the red CI waits on the ticket's PR", () => {
    const { main, loop } = project(
      [
        event("claimed", "2026-12-01T10:00:00.000Z"),
        event("iteration-start", "2026-12-01T10:00:01.000Z", { iteration: 1 }),
        event("released", "2026-12-01T11:00:00.000Z"),
        event("claimed", "2026-12-03T13:00:00.000Z"),
        event("iteration-start", "2026-12-03T13:00:01.000Z", { iteration: 1 }),
        event("iteration-end", "2026-12-03T14:00:00.000Z", { iteration: 1, outcome: "RETRY_LATER" }),
        // A restart claims it again: still the same trail.
        event("claimed", "2026-12-03T14:30:00.000Z", { run: "run-2" }),
        event("iteration-start", "2026-12-03T14:30:01.000Z", { iteration: 1, run: "run-2" }),
        event("iteration-start", "2026-12-03T14:00:00.000Z", { ticket: "7", iteration: 1 }),
      ],
      [
        { name: "pr-wait-20261203T130000-1-1-1.json", body: red("90"), at: "2026-12-03T13:40:00.000Z" },
        { name: "pr-wait-20261203T130000-1-1-2.json", body: red("90"), at: "2026-12-03T14:50:00.000Z" },
        { name: "pr-wait-20261203T130000-1-1-3.json", body: { outcome: "green", mode: "ci", pr: "90", checks: [], elapsedSeconds: 200 }, at: "2026-12-03T15:20:00.000Z" },
        // Before the claim, and on another PR: neither counts.
        { name: "pr-wait-20261201T100000-1-1-1.json", body: red("90"), at: "2026-12-01T10:30:00.000Z" },
        { name: "pr-wait-20261203T130000-1-2-1.json", body: red("91"), at: "2026-12-03T14:00:00.000Z" },
        { name: "pr-wait-history.jsonl", body: red("90"), at: "2026-12-03T14:00:00.000Z" },
      ],
    );
    const [trail] = readTicketTrails(read([42], [{ issue: 42, pr: 90 }]), main, [main, loop], NOW)!;
    expect(trail).toMatchObject({ issue: 42, claimedAt: "2026-12-03T13:00:00.000Z", bounces: 2 });
    expect(trail!.iterations).toEqual([
      { loop: "remo", iteration: 1, startedAt: "2026-12-03T13:00:01.000Z", endedAt: "2026-12-03T14:00:00.000Z", outcome: "RETRY_LATER" },
      { loop: "remo", iteration: 1, startedAt: "2026-12-03T14:30:01.000Z", endedAt: null, outcome: null },
    ]);
    expect(trail!.waits.map((wait) => [wait.outcome, wait.failed, wait.failedUrl])).toEqual([
      ["red", ["buildkite/acme"], "https://ci.example/builds/1"],
      ["red", ["buildkite/acme"], "https://ci.example/builds/1"],
      ["green", [], null],
    ]);
  });

  it("counts a cancelled build as no bounce and names no failed check", () => {
    const { main, loop } = project(
      [event("claimed", "2026-12-03T13:00:00.000Z")],
      [{ name: "pr-wait-20261203T130000-1-1-1.json", body: { ...red("90"), outcome: "cancelled" }, at: "2026-12-03T13:40:00.000Z" }],
    );
    const [trail] = readTicketTrails(read([42], [{ issue: 42, pr: 90 }]), main, [loop], NOW)!;
    expect(trail).toMatchObject({ bounces: 0, waits: [{ outcome: "cancelled", failed: [], failedUrl: null }] });
  });

  it("starts afresh on a claim after a block, and keeps a merged PR's waits", () => {
    const { main, loop } = project(
      [
        event("claimed", "2026-12-02T10:00:00.000Z"),
        event("iteration-start", "2026-12-02T10:00:01.000Z", { iteration: 1 }),
        event("blocked", "2026-12-02T11:00:00.000Z"),
        event("claimed", "2026-12-03T13:00:00.000Z", { run: "run-2" }),
        event("iteration-start", "2026-12-03T13:00:01.000Z", { iteration: 1, run: "run-2" }),
      ],
      [{ name: "pr-wait-20261203T130000-1-1-1.json", body: red("90"), at: "2026-12-03T13:40:00.000Z" }],
    );
    const merged = read([42]);
    merged.prs = [{ issue: 42, pr: 90, state: "merged", draft: false, mergedAt: "2026-12-03T14:00:00Z" }];
    const [trail] = readTicketTrails(merged, main, [loop], NOW)!;
    expect(trail).toMatchObject({ claimedAt: "2026-12-03T13:00:00.000Z", bounces: 1 });
    expect(trail!.iterations).toHaveLength(1);
  });

  it("counts the iteration that claimed the ticket, whose start was recorded before the claim", () => {
    const { main, loop } = project(
      [
        // Another loop's work on the ticket is not this claim's.
        event("claimed", "2026-12-03T09:00:00.000Z", { loop: "rafa" }),
        event("iteration-start", "2026-12-03T09:00:01.000Z", { loop: "rafa", iteration: 1 }),
        event("iteration-start", "2026-12-03T12:59:58.000Z", { ticket: null, iteration: 1 }),
        event("claimed", "2026-12-03T13:00:00.000Z"),
        event("iteration-end", "2026-12-03T13:30:00.000Z", { ticket: null, iteration: 1, outcome: "RETRY_LATER" }),
        event("iteration-start", "2026-12-03T14:00:00.000Z", { ticket: null, iteration: 2 }),
      ],
      [],
    );
    const [trail] = readTicketTrails(read([42]), main, [loop], NOW)!;
    expect(trail!.claimedAt).toBe("2026-12-03T13:00:00.000Z");
    expect(trail!.iterations.map((iteration) => [iteration.loop, iteration.iteration, iteration.outcome])).toEqual([
      ["remo", 1, "RETRY_LATER"],
      ["remo", 2, null],
    ]);
  });

  it("leaves bounces unknown when the PR read failed, and opens only web links", () => {
    const { main, loop } = project(
      [event("claimed", "2026-12-03T13:00:00.000Z")],
      [
        {
          name: "pr-wait-20261203T130000-1-1-1.json",
          body: { ...red("90"), checks: [{ name: "buildkite/acme", state: "fail", url: "javascript:alert(1)" }] },
          at: "2026-12-03T13:40:00.000Z",
        },
      ],
    );
    const unread = { ...read([42]), prs: null };
    expect(readTicketTrails(unread, main, [loop], NOW)![0]).toMatchObject({ waits: [], bounces: null });
    const [trail] = readTicketTrails(read([42], [{ issue: 42, pr: 90 }]), main, [loop, join(loop, ".")], NOW)!;
    // One checkout named two ways is read once, and a non-web build link is dropped.
    expect(trail!.waits).toHaveLength(1);
    expect(trail!.waits[0]!.failedUrl).toBeNull();
  });

  it("reads an empty trail when nothing was recorded, and null with no frontier view", () => {
    const { main } = project([], []);
    expect(readTicketTrails(read([42]), main, [main], NOW)).toEqual([{ issue: 42, claimedAt: null, iterations: [], waits: [], bounces: 0 }]);
    expect(readTicketTrails({ ...read([]), view: null }, main, [main], NOW)).toBeNull();
    expect(readTicketTrails(read([42]), join(main, "missing"), [join(main, "missing")], NOW)).toEqual([
      { issue: 42, claimedAt: null, iterations: [], waits: [], bounces: 0 },
    ]);
  });
});
