// @vitest-environment node
/** That a loop's supervisors in the repositories of one project work one at a time, in the project's order (#920). */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { exitStatus, runGate, type GateWorld, type PollAnswer, type PollContext } from "../loop/gate-runner";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { arrive, begun, bid, comesFirst, lookedInVain, loopTurn, noTurn, parseTurn, turnPath, type Self, type TurnState } from "./loop-turn";

subprocessSuite("runs git in two clones, and a process to kill");
stripGitLocationEnv();

const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-loop-turn-")));
let repos: TwoRepos;
beforeAll(() => void (repos = twoRepos(join(parent, "two"))));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

const WAIT = 60_000;
const alive = () => true;
const API: Self = { repo: "api", pid: 1, waitMs: WAIT };
const WEB: Self = { repo: "web", pid: 2, waitMs: WAIT };

describe("the turn", () => {
  it("compares places number by number", () => {
    expect(comesFirst([0, 1, 0, 9], [1, 0, -5, 1])).toBe(true);
    expect(comesFirst([1, 0, -5, 9], [1, 0, -2, 1])).toBe(true);
    expect(comesFirst([1, 0, 0, 3], [1, 0, 0, 4])).toBe(true);
    expect(comesFirst([1, 0, 0, 3], [1, 0, 0, 3])).toBe(false);
  });

  it("goes to the best ticket whichever supervisor looked first", () => {
    let state: TurnState = arrive(arrive(noTurn(), API, 0, alive).state, WEB, 0, alive).state;
    const early = bid(state, API, [1, 1, 0, 9], 1, alive);
    expect(early.wait).toContain("waiting for repository web to look");
    const better = bid(early.state, WEB, [1, 1, 0, 3], 2, alive);
    expect(better.wait).toBeNull();
    expect(better.state.holder?.repo).toBe("web");
    expect(bid(better.state, API, [0, 0, 0, 1], 3, alive).wait).toBe("this loop is working in repository web");
    // Web is done and has nothing more: api, waiting, is next.
    state = lookedInVain(better.state, WEB, 4, true);
    expect(bid(state, API, [1, 1, 0, 9], 5, alive).wait).toBeNull();
  });

  it("stays through waits on work begun, and through a look that could not be made", () => {
    const held = begun(noTurn(), API, 0, alive).state;
    expect(begun(held, API, WAIT * 50, alive).wait).toBeNull();
    expect(begun(held, WEB, WAIT * 50, alive).wait).toBe("this loop is working in repository api");
    expect(lookedInVain(held, API, 1, false).holder?.repo).toBe("api");
    expect(lookedInVain(held, API, 1, true).holder).toBeNull();
  });

  it("does not wait for a dead holder, nor over two polls for a bidder that went quiet", () => {
    const held = begun(noTurn(), API, 0, alive).state;
    expect(bid(held, WEB, [1, 1, 0, 3], 1, (pid) => pid !== 1).wait).toBeNull();
    // Paused: alive, and its better bid stands.
    const paused = bid(arrive(noTurn(), WEB, 0, alive).state, API, [0, 0, 0, 1], 0, alive).state;
    expect(bid(paused, WEB, [1, 1, 0, 3], WAIT * 2, alive).wait).toBe("this loop's next ticket is in repository api");
    expect(bid(paused, WEB, [1, 1, 0, 3], WAIT * 2 + 1, alive).wait).toBeNull();
  });
});

/** A small, seeded generator: a failure names the seed that replays it. */
const random = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);

describe("two supervisors of one loop over one backlog", () => {
  it("never work at once, take the project's tickets in order, and finish them all, however they interleave", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed);
      const backlog = Array.from({ length: 8 }, (_, n) => ({ number: n + 1, repo: next() < 0.5 ? "api" : "web" }));
      let state = noTurn();
      const working = new Map<string, number>();
      const arrived = new Set<string>();
      const taken: number[] = [];
      const asleepUntil = { api: next() * WAIT, web: next() * WAIT };
      for (let step = 0; step < 2_000 && (backlog.length > 0 || working.size > 0); step += 1) {
        const self = asleepUntil.api <= asleepUntil.web ? API : WEB;
        const repo = self.repo as "api" | "web";
        const now = asleepUntil[repo];
        const doing = working.get(repo);
        if (doing !== undefined && next() < 0.5) working.delete(repo); // Merged.
        const { state: seated, wait } = arrive(state, self, now, alive);
        state = seated;
        arrived.add(repo);
        if (wait === null) {
          const mine = backlog.find((ticket) => ticket.repo === repo);
          if (working.has(repo)) {
            const kept = begun(state, self, now, alive);
            expect(kept.wait, `seed ${seed}`).toBeNull();
            state = kept.state;
          } else if (mine === undefined) state = lookedInVain(state, self, now, true);
          else {
            const asked = bid(state, self, [1, 1, 0, mine.number], now, alive);
            state = asked.state;
            if (asked.wait === null) {
              backlog.splice(backlog.indexOf(mine), 1);
              working.set(repo, mine.number);
              if (arrived.size === 2) taken.push(mine.number);
            }
          }
        }
        expect(working.size, `seed ${seed}`).toBeLessThanOrEqual(1);
        asleepUntil[repo] = now + 1 + next() * WAIT;
      }
      expect(backlog, `seed ${seed}`).toEqual([]);
      // Whoever starts first may be alone for a while; from the moment both
      // are up, the project's order is the order.
      expect(taken, `seed ${seed}`).toEqual([...taken].sort((a, b) => a - b));
    }
  });
});

describe("the turn on disk", () => {
  const said: string[] = [];
  const desk = (root: string, options: Partial<Parameters<typeof loopTurn>[0]> = {}) =>
    loopTurn({ root, loop: "ralph", pid: process.pid, waitSeconds: 60, once: false, say: (line) => said.push(line), env: repos.env, ...options });
  const path = (loop = "ralph") => turnPath(repos.web, loop, repos.env)!.path;

  it("is one file for both repositories, in the home one, and one for each loop", () => {
    expect(turnPath(repos.api, "ralph", repos.env)).toEqual({ path: path(), repo: "api" });
    expect(path()).toBe(join(repos.api, ".git", "ralph", "loop-turns", "ralph.json"));
    expect(desk(repos.api).take(null)).toBeNull();
    expect(desk(repos.web).arrive()).toBe("this loop is working in repository api");
    expect(desk(repos.web).over()).toBe(false);
    expect(desk(repos.web, { loop: "rafa" }).take(null)).toBeNull();
    expect(readdirSync(dirname(path())).sort()).toEqual(["rafa.json", "ralph.json"]);
  });

  it("is free again when its holder is killed", async () => {
    const holder = spawn("sleep", ["60"], { stdio: "ignore" });
    rmSync(path());
    // Taken a moment after the process started, as a supervisor's always is.
    expect(desk(repos.api, { pid: holder.pid!, now: () => Date.now() + 1_000 }).take(null)).toBeNull();
    const web = desk(repos.web);
    expect(web.arrive()).toBe("this loop is working in repository api");
    const gone = new Promise((done) => holder.on("exit", done));
    holder.kill("SIGKILL");
    await gone;
    expect(web.over()).toBe(true);
    expect(web.arrive()).toBeNull();
    expect(web.take([1, 1, 0, 3])).toBeNull();
  });

  it("never stops a loop when it is malformed or cannot be written, and says so", () => {
    for (const text of ["{ half", "[]", "null", '{"version":1,"holder":{"repo":3},"seats":{}}', '{"version":1,"holder":null,"seats":{"api":{}}}']) {
      expect(() => parseTurn(text)).toThrow();
      writeFileSync(path(), text);
      said.length = 0;
      expect(desk(repos.web).take([1, 1, 0, 3])).toBeNull();
      expect(said.join("\n")).toContain("cannot be read, so nobody has it");
      expect(parseTurn(readFileSync(path(), "utf8")).holder?.repo).toBe("web");
    }
    rmSync(dirname(path()), { recursive: true });
    writeFileSync(dirname(path()), "in the way");
    said.length = 0;
    expect(desk(repos.web).arrive()).toBeNull();
    expect(desk(repos.web).take(null)).toBeNull();
    expect(said.join("\n")).toContain("going on without it");
    rmSync(dirname(path()));
  });

  it("does not exist for a project of one repository", () => {
    const lone = join(parent, "lone");
    mkdirSync(lone);
    repos.git(lone, "init", "-q");
    const alone = desk(lone);
    expect([alone.arrive(), alone.take([1, 1, 0, 3]), alone.take(null), alone.over()]).toEqual([null, null, null, true]);
    alone.nothing(true);
    expect(existsSync(join(lone, ".git", "ralph"))).toBe(false);
  });
});

describe("a gate that waits for the turn", () => {
  /** Two runs of the real runner on one clock: `sibling` is what the other supervisor does between slices. */
  const world = (options: { sibling?: (slept: number) => void; control?: (slept: number) => boolean; turn?: GateWorld["turn"] }) => {
    let slept = 0;
    const lines: string[] = [];
    const gate: GateWorld = {
      now: () => new Date(Date.parse("2026-12-23T12:00:00Z") + slept * 1000),
      nap: async (seconds) => {
        slept += seconds;
        options.sibling?.(slept);
      },
      controlPending: () => options.control?.(slept) ?? false,
      supervisorGone: () => false,
      env: {},
      ppid: 1,
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      ...(options.turn === undefined ? {} : { turn: options.turn }),
    };
    return { gate, lines, slept: () => slept };
  };
  const define = (poll: (context: PollContext) => Promise<PollAnswer>) => ({ name: "frontier-gate", defaultPollSeconds: 300, poll });
  const WORK: PollAnswer = { kind: "work", case: "frontier ticket #5", fields: { ticket: 5 } };
  const turnOf = (root: string): NonNullable<GateWorld["turn"]> => ({ waitSeconds, once }) =>
    loopTurn({ root, loop: "medi", pid: process.pid, waitSeconds, once, say: () => {}, env: repos.env });

  it("reads no tracker until the sibling is done, then goes on within a slice", async () => {
    const api = turnOf(repos.api)({ waitSeconds: 300, once: false });
    api.take(null);
    let polls = 0;
    const run = world({ turn: turnOf(repos.web), sibling: (slept) => void (slept === 45 && api.nothing(true)) });
    const outcome = await runGate(define(async () => ((polls += 1), WORK)), [], run.gate);
    expect(outcome.kind).toBe("work");
    expect(polls).toBe(1);
    expect(run.slept()).toBe(45);
    expect(run.lines).toEqual([expect.stringContaining("this loop is working in repository api")]);
    turnOf(repos.web)({ waitSeconds: 300, once: false }).nothing(true);
  });

  it.each([
    ["gives the turn back when it looked for no new work and has none begun (#1003)", { nothingBegun: true as const }, null],
    ["keeps the turn when it could not tell", {}, "this loop is working in repository web"],
  ])("%s", async (_name, over, siblingWaits) => {
    const web = turnOf(repos.web)({ waitSeconds: 300, once: false });
    web.take(null);
    const answers: PollAnswer[] = [{ kind: "idle", reason: "quota low", unread: "not-asked", ...over }, { kind: "broken", reason: "end" }];
    let seen: string | null | undefined;
    const run = world({
      turn: turnOf(repos.web),
      sibling: () => void (seen ??= turnOf(repos.api)({ waitSeconds: 300, once: false }).arrive()),
    });
    await runGate(define(async () => answers.shift()!), [], run.gate);
    expect(seen).toBe(siblingWaits);
    web.nothing(true);
  });

  it("asks before it claims, and claims nothing while a better ticket waits in the sibling", async () => {
    const api = turnOf(repos.api)({ waitSeconds: 300, once: false });
    api.arrive();
    const claims: number[] = [];
    let first: string | null = null;
    const run = world({
      turn: turnOf(repos.web),
      sibling: (slept) => {
        if (slept === 15) first = api.take([0, 1, 0, 9]);
        if (slept === 300) api.nothing(true);
      },
    });
    const poll = async ({ turn }: PollContext): Promise<PollAnswer> => {
      const wait = turn?.([1, 1, 0, 5]) ?? null;
      if (wait !== null) return { kind: "idle", reason: wait };
      claims.push(run.slept());
      return WORK;
    };
    expect((await runGate(define(poll), [], run.gate)).kind).toBe("work");
    expect(first).toBeNull();
    expect(claims).toHaveLength(1);
    expect(claims[0]).toBeGreaterThanOrEqual(300);
    turnOf(repos.web)({ waitSeconds: 300, once: false }).nothing(true);
  });

  it("still hands a pause, a stop or a stop-now back at once", async () => {
    turnOf(repos.api)({ waitSeconds: 300, once: false }).take(null);
    const run = world({ turn: turnOf(repos.web), control: (slept) => slept >= 30 });
    expect(await runGate(define(async () => WORK), [], run.gate)).toEqual({ kind: "control" });
    expect(run.slept()).toBe(30);
    const once = await runGate(define(async () => WORK), ["--once"], run.gate);
    expect([once.kind, exitStatus(once)]).toEqual(["nothing", 1]);
    turnOf(repos.api)({ waitSeconds: 300, once: false }).nothing(true);
  });

  it("does not keep its sibling waiting when its own polls only fail", async () => {
    const api = world({ turn: turnOf(repos.api), control: (slept) => slept >= 600 });
    await runGate(define(async () => { throw new Error("the tracker is down"); }), [], api.gate);
    expect(turnOf(repos.web)({ waitSeconds: 300, once: false }).take([1, 1, 0, 5])).toBeNull();
    turnOf(repos.web)({ waitSeconds: 300, once: false }).nothing(true);
  });

  it("prints what it always did where there is no turn", async () => {
    const lines = async (turn?: GateWorld["turn"]) => {
      const run = world({ ...(turn === undefined ? {} : { turn }), control: (slept) => slept >= 600 });
      await runGate(define(async () => ({ kind: "idle", reason: "the frontier is empty" })), [], run.gate);
      return run.lines;
    };
    const lone = join(parent, "lone-gate");
    mkdirSync(lone);
    repos.git(lone, "init", "-q");
    expect(await lines(turnOf(lone))).toEqual(await lines());
  });
});
