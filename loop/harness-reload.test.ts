/**
 * Which agents an update of the harness asks to reload, against real git (an
 * origin that is a local bare repository, and a checkout of it), the real
 * update, and a fake `/proc` that names the agents. What an agent then does is
 * `ralph-reload.test.ts`'s.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { settledOutcome, readInbox, settleInboxEntry } from "./control-inbox";
import { blankControlState } from "./controls";
import { reloadHarness, type HarnessReload } from "./harness-reload";
import { readLoops, type World } from "./harness-version";
import { applyRecord, type LoopState } from "./loop-state";
import { CANNOT_RELOAD, askedPath, blankReload, noteAsked, readAsked, type ReloadRecord } from "./reload-state";

subprocessSuite("git and bun");

const CLI = join(import.meta.dirname, "harness-reload.ts");

function host() {
  const root = realpathSync(scratchDir("ralph-reload-"));
  const proc = join(root, "proc");
  const bin = join(root, "bin");
  mkdirSync(proc);
  mkdirSync(bin);
  writeFileSync(join(proc, "stat"), "btime 1000\n");
  const realBun = spawnSync("command", ["-v", "bun"], { shell: true, encoding: "utf8" }).stdout.trim();
  // The checkout under test holds a stand-in tree, so its update script is this repository's.
  writeFileSync(join(bin, "bun"), `#!/bin/sh\ncase "$1" in */loop/harness-update.ts) shift; exec '${realBun}' '${join(import.meta.dirname, "harness-update.ts")}' "$@" ;; esac\n`, { mode: 0o755 });
  const config = join(root, "gitconfig");
  writeFileSync(config, "[user]\n\tname = t\n\temail = t@example.org\n");
  const env: NodeJS.ProcessEnv = { PATH: `${bin}:${process.env.PATH}`, HOME: root, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd: string, ...args: string[]): string => {
    const run = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const [origin, dev, home] = [join(root, "origin.git"), join(root, "dev"), join(root, "ralph")];
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", dev);
  git(dev, "remote", "add", "origin", origin);
  const merge = (file: string, content: string): string => {
    mkdirSync(dirname(join(dev, file)), { recursive: true });
    writeFileSync(join(dev, file), content);
    git(dev, "add", "-A");
    git(dev, "commit", "-q", "-m", content);
    git(dev, "push", "-q", "origin", "main");
    return git(dev, "rev-parse", "HEAD");
  };
  const first = merge("ralph.sh", "one");
  git(root, "clone", "-q", origin, home);

  let pid = 100;
  /** An agent that says it runs `commit`; `reload` is what its control record says, null for no record. */
  const agent = (name: string, commit: string | null, { reload = blankReload(true), held = false, from = home }: { reload?: ReloadRecord | null; held?: boolean; from?: string } = {}): string => {
    const worktree = join(root, name);
    mkdirSync(join(worktree, ".ralph", "logs"), { recursive: true });
    pid += 1;
    const dir = join(proc, String(pid));
    mkdirSync(dir);
    writeFileSync(join(dir, "cmdline"), `bash\0${join(from, "ralph.sh")}\0${50}\0`);
    symlinkSync(worktree, join(dir, "cwd"));
    if (commit !== null) writeFileSync(join(dir, "environ"), `RALPH_HARNESS_PID=${pid}\0RALPH_HARNESS_COMMIT=${commit}\0`);
    const run = `${name}-run`;
    const state = applyRecord(null, { event: "gate-wait", stage: "gate" }, { run, loop: name, pid, host: "h", worktree }, "2026-12-30T10:00:00.000Z");
    writeFileSync(join(worktree, ".ralph", "logs", "state.json"), JSON.stringify(state));
    record(worktree, { reload, held });
    return worktree;
  };
  const record = (worktree: string, { reload, held = false }: { reload: ReloadRecord | null; held?: boolean }): void => {
    const name = worktree.split("/").at(-1)!;
    writeFileSync(join(worktree, ".ralph", "logs", "controls.json"), JSON.stringify({
      ...blankControlState(`${name}-run`, name), reload,
      hold: held ? { kind: "pause", why: "wait", since: "", key: null, gate: null } : null,
    }));
  };
  const world = (over: NodeJS.ProcessEnv = {}): World => ({ env: { ...env, ...over }, proc, now: Date.now, limitMs: 60_000 });
  const reload = (options: { dryRun?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<HarnessReload> =>
    reloadHarness(home, { dryRun: options.dryRun, world: world(options.env) });
  const inbox = (worktree: string) => readInbox(worktree).flatMap((entry) => (entry.kind === "command" ? [entry.value] : []));
  return { root, env, git, merge, first, home, dev, agent, record, world, reload, inbox };
}

const results = ({ agents }: HarnessReload) => Object.fromEntries(agents.map(({ loop, result }) => [loop, result]));

describe("an update that worked", () => {
  it("asks every agent on older code once, and nobody else", async () => {
    const h = host();
    const second = h.merge("loop/a.ts", "two");
    const [old, fresh] = [h.agent("old", h.first), h.agent("fresh", second)];
    // Of another checkout, so not this one's to ask.
    h.git(h.root, "clone", "-q", join(h.root, "origin.git"), "elsewhere");
    const other = h.agent("other", h.first, { from: join(h.root, "elsewhere") });

    const first = await h.reload();
    expect(first).toEqual({
      version: 1, dryRun: false, checkout: h.home,
      update: { state: "updated", version: `v2-${second.slice(0, 7)}`, detail: `from v1-${h.first.slice(0, 7)}` },
      reason: null, current: 1,
      agents: [{ loop: "old", worktree: old, pid: 101, result: "asked", paused: false, why: null }],
    });
    expect(h.git(h.home, "rev-parse", "HEAD")).toBe(second);
    expect(h.inbox(old)).toEqual([expect.objectContaining({ command: "reload", run: "old-run", id: expect.stringMatching(new RegExp(`^reload-${second.slice(0, 12)}-[0-9a-f]{8}$`)) })]);
    expect([h.inbox(fresh), h.inbox(other)]).toEqual([[], []]);

    // Pressed again: the checkout is current now, and the request still waits.
    const again = await h.reload();
    expect(again.update.state).toBe("current");
    expect(results(again)).toEqual({ old: "already-asked" });
    expect(h.inbox(old)).toHaveLength(1);
    // Taken out of the inbox and accepted, it is still the same one.
    h.record(old, { reload: { ...blankReload(true), asked: { key: "k", why: "w", at: "t" } } });
    expect(results(await h.reload())).toEqual({ old: "already-asked" });
  });

  it("writes one request when it is pressed twice at once", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    const old = h.agent("old", h.first);
    const both = await Promise.all([h.reload(), h.reload()]);
    for (const { reason } of both) expect(reason).toBeNull();
    expect(h.inbox(old)).toHaveLength(1);
  });

  it("says which are paused, and which cannot reload", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    const paused = h.agent("a-paused", h.first, { held: true });
    h.agent("b-before", h.first, { reload: blankReload(false) });
    // Not polled since the controls learned to reload: it is asked, and says.
    const unknownYet = h.agent("c-new", h.first, { reload: null });
    h.agent("d-untold", null);
    const done = await h.reload();
    expect(done.agents.map(({ loop, result, paused: held, why }) => [loop, result, held, why])).toEqual([
      ["a-paused", "asked", true, null],
      ["b-before", "cannot", false, CANNOT_RELOAD],
      ["c-new", "asked", false, null],
      ["d-untold", "unknown", false, expect.stringContaining("could not be told")],
    ]);
    expect([h.inbox(paused).length, h.inbox(unknownYet).length]).toEqual([1, 1]);
  });

  it("asks the others when one agent's inbox cannot be written", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    const broken = h.agent("a-broken", h.first);
    writeFileSync(join(broken, ".ralph", "control"), "a file where the inbox should be");
    const well = h.agent("b-well", h.first);
    const done = await h.reload();
    expect(results(done)).toEqual({ "a-broken": "failed", "b-well": "asked" });
    expect(done.agents[0]?.why).toContain("could not write");
    expect(h.inbox(well)).toHaveLength(1);
  });

  it("may ask again once a reload did not happen, under another id", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    const old = h.agent("old", h.first);
    await h.reload();
    const [entry] = readInbox(old);
    settleInboxEntry(old, entry!, { key: entry!.stem, command: "reload", outcome: "applied", why: "", at: "" });
    h.record(old, { reload: { ...blankReload(true), failed: { key: entry!.stem, why: "its preflight refuses it", at: "t" } } });
    expect(results(await h.reload())).toEqual({ old: "asked" });
    const [next] = readInbox(old);
    expect(next?.stem).toBe(`${entry!.stem}-2`);
    expect(settledOutcome(old, next!.stem)).toBeNull();
  });
});

describe("an update that did not work asks nobody and says why", () => {
  it("when it is held", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    h.git(h.home, "commit", "-q", "--allow-empty", "-m", "own");
    const old = h.agent("old", h.git(h.root, "-C", h.home, "rev-parse", "HEAD~1"));
    const done = await h.reload();
    expect(done).toMatchObject({ update: { state: "held" }, agents: [], reason: expect.stringContaining("commits of its own") });
    expect(h.inbox(old)).toEqual([]);
  });

  it("when origin cannot be reached, or the checkout is no checkout", async () => {
    const h = host();
    const old = h.agent("old", h.first);
    h.git(h.home, "remote", "set-url", "origin", join(h.root, "gone.git"));
    expect(await h.reload()).toMatchObject({ update: { state: "unknown" }, agents: [], reason: expect.stringContaining("could not be fetched") });
    expect(h.inbox(old)).toEqual([]);
    expect(await reloadHarness(join(h.root, "nowhere"), { world: h.world() })).toMatchObject({ update: { state: "none" }, reason: "There is no harness at that path.", agents: [] });
  });

  it("when updates are off", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    expect(await h.reload({ env: { RALPH_HARNESS_AUTO_UPDATE: "off" } })).toMatchObject({ update: { state: "off" }, reason: expect.stringContaining("turned off"), agents: [] });
  });
});

describe("a dry run", () => {
  it("says what would happen, and changes neither the checkout nor an agent", async () => {
    const h = host();
    const second = h.merge("loop/a.ts", "two");
    const old = h.agent("old", h.first);
    h.agent("fresh", second);
    const done = await h.reload({ dryRun: true });
    expect(done).toMatchObject({ dryRun: true, update: { state: "would-update", detail: "1 merged change to take" }, reason: null, current: 1 });
    expect(results(done)).toEqual({ old: "would-ask" });
    expect(h.git(h.home, "rev-parse", "HEAD")).toBe(h.first);
    expect(existsSync(join(old, ".ralph", "control"))).toBe(false);
    expect(readdirSync(join(h.home, ".git")).filter((name) => name.startsWith("ralph-"))).toEqual([]);

    h.git(h.home, "commit", "-q", "--allow-empty", "-m", "own");
    expect(await h.reload({ dryRun: true })).toMatchObject({ update: { state: "held" }, reason: expect.stringContaining("commits of its own"), agents: [] });
  });
});

describe("the reading of an old agent", () => {
  it("says whether it was asked, is paused, or cannot", async () => {
    const h = host();
    h.merge("loop/a.ts", "two");
    const names = ["not-asked", "asked", "paused", "before", "failed"];
    const asked = { key: "k", why: "w", at: "t" };
    const worktrees = [
      h.agent("not-asked", h.first),
      h.agent("asked", h.first, { reload: { ...blankReload(true), asked } }),
      h.agent("paused", h.first, { reload: { ...blankReload(true), asked }, held: true }),
      h.agent("before", h.first, { reload: blankReload(false) }),
      h.agent("failed", h.first, { reload: { ...blankReload(true), failed: { ...asked, why: "no room" } } }),
    ];
    h.git(h.home, "pull", "-q", "--ff-only");
    const { checkouts } = await readLoops(worktrees, join(h.home, "ralph.sh"), h.world());
    expect(checkouts[0]?.loops.map(({ harness, reload }, at) => [names[at], harness, reload])).toEqual([
      ["not-asked", "old", { state: "not-asked", why: null, ticket: null }],
      ["asked", "old", { state: "asked", why: null, ticket: null }],
      ["paused", "old", { state: "paused", why: null, ticket: null }],
      ["before", "old", { state: "cannot", why: CANNOT_RELOAD, ticket: null }],
      ["failed", "old", { state: "failed", why: expect.stringContaining("no room"), ticket: null }],
    ]);
  });

  it("says who the last update asked, before and after they reload, and what one still works on", async () => {
    const h = host();
    const second = h.merge("loop/a.ts", "two");
    const [slow, quick, fresh] = [h.agent("slow", h.first), h.agent("quick", h.first), h.agent("fresh", second)];
    const worktrees = [slow, quick, fresh];
    const read = async () => (await readLoops(worktrees, join(h.home, "ralph.sh"), { ...h.world(), noFetch: true })).checkouts[0]!.loops.map(({ harness, reload, asked }) => [harness, reload?.state, asked]);
    await h.reload({ dryRun: true });
    expect(existsSync(askedPath(h.env))).toBe(false);
    await h.reload();
    expect(await read()).toEqual([["old", "asked", true], ["old", "asked", true], ["current", undefined, undefined]]);
    // It replaced itself: the same process, now on the new code.
    const reloaded = (worktree: string, commit: string): void => {
      const pid = readdirSync(join(h.root, "proc")).find((name) => /^\d+$/.test(name) && realpathSync(join(h.root, "proc", name, "cwd")) === worktree)!;
      writeFileSync(join(h.root, "proc", pid, "environ"), `RALPH_HARNESS_PID=${pid}\0RALPH_HARNESS_COMMIT=${commit}\0`);
    };
    reloaded(quick, second);
    expect(await read()).toEqual([["old", "asked", true], ["current", undefined, true], ["current", undefined, undefined]]);
    // Pressed again while one still waits: the same update, so nobody drops out of it.
    await h.reload();
    expect((await read()).filter(([, , asked]) => asked)).toHaveLength(2);

    h.git(h.root, "init", "-q", slow);
    const state = JSON.parse(readFileSync(join(slow, ".ralph", "logs", "state.json"), "utf8")) as LoopState;
    writeFileSync(join(slow, ".ralph", "logs", "state.json"), JSON.stringify({ ...state, stage: "iteration" }));
    const claimed = { issue: 6310, run: "slow-run", loop: "slow", claimedAt: "2026-12-30T10:00:00.000Z" };
    writeFileSync(join(slow, ".git", "ralph-claim-leases.json"), JSON.stringify({ version: 1, leases: { 6310: claimed } }));
    const [checkout] = (await readLoops(worktrees, join(h.home, "ralph.sh"), h.world())).checkouts;
    expect(checkout!.loops[0]!.reload).toEqual({ state: "asked", why: null, ticket: 6310 });
  });

  it("starts the list again with an update nobody waits from", async () => {
    const env = { XDG_STATE_HOME: scratchDir("ralph-asked-") };
    await noteAsked("/h", ["/a", "/b"], false, env);
    await noteAsked("/h", ["/c"], true, env);
    expect(readAsked(askedPath(env))).toEqual({ "/h": ["/a", "/b", "/c"] });
    await noteAsked("/h", ["/c"], false, env);
    await noteAsked("/other", ["/d"], false, env);
    expect(readAsked(askedPath(env))).toEqual({ "/h": ["/c"], "/other": ["/d"] });
    writeFileSync(askedPath(env), "{");
    expect(readAsked(askedPath(env))).toEqual({});
  });
});

describe("the command line", () => {
  const cli = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync("bun", [CLI, ...args], { encoding: "utf8", env: { ...env, PATH: process.env.PATH } });

  it("prints JSON and exits 0 whatever it came to, and 2 for words it does not know", () => {
    const h = host();
    const run = cli(h.env, "--home", h.home, "--dry-run");
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ version: 1, dryRun: true, checkout: h.home, update: { state: "current", version: null, detail: null }, reason: null, current: 0, agents: [] });
    expect(cli(h.env, "--home", join(h.root, "nowhere")).status).toBe(0);
    expect(cli(h.env, "--help")).toMatchObject({ status: 0, stdout: expect.stringContaining("--dry-run") });
    expect(cli(h.env, "--now")).toMatchObject({ status: 2, stdout: "" });
    expect(readFileSync(CLI, "utf8").startsWith("#!/usr/bin/env bun")).toBe(true);
  });
});
