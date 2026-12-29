/**
 * The waiting poll over a shared reading, with the real frontier under it: one
 * process per poll, as a loop's gate makes them, and GitHub's issues behind a
 * fake `gh` (`test-support/fake-issues.ts`). And the dashboard's read of the
 * same backlog, as its adapter makes it: `backlog-mark.ts`, then the frontier.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { fakeIssue, type FakeIssue } from "../test-support/fake-issues";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { ORDER_ENV } from "./shared-backlog";

subprocessSuite("the frontier under a gate's poll, with a fake gh");

const HOME = join(import.meta.dirname, "..");
const REPO = "example-org/app";
// The binary itself: `bun` on PATH may be a wrapper, or the fake below.
const BUN = spawnSync("bun", ["-e", "console.log(process.execPath)"], { encoding: "utf8" }).stdout?.trim() || "bun";

/** Answers the mark and the pull requests, and leaves the issues to `fake-issues.ts`. */
const GH = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const world = process.env.FAKE_WORLD, args = process.argv.slice(2), all = args.join(" ");
const log = (what) => appendFileSync(world + "/calls", what + "\\n");
const file = (name) => readFileSync(world + "/" + name, "utf8");
if (all.includes("sort=updated")) { log("mark"); if (existsSync(world + "/no-mark")) { console.error("HTTP 502"); process.exit(1); } process.stdout.write(file("mark")); }
else if (args[0] === "pr" && args[1] === "list") { log(all.includes("closingIssuesReferences") ? "frontier pulls" : "gate pulls"); if (all.includes("closingIssuesReferences") && existsSync(world + "/dropped")) { console.error("connection reset by peer"); process.exit(1); } console.log(file("pulls")); }
else {
  log(all.includes("issues(states: OPEN") ? "backlog" : args[0] === "issue" ? args.slice(0, 2).join(" ") + (all.includes("--label") ? " by label" : "") : "other");
  const run = spawnSync(process.execPath, [process.env.FAKE_ISSUES_CLI, ${JSON.stringify(REPO)}, ...args], { encoding: "utf8", env: { ...process.env, FAKE_ISSUES: world + "/issues.json" } });
  process.stdout.write(run.stdout); process.stderr.write(run.stderr); process.exit(run.status ?? 1);
}
`;

const POLL = `
import { claimFrontier, probeLimits, probeWaiting } from ${JSON.stringify(join(HOME, "frontier", "frontier-gate.ts"))};
process.chdir(process.env.RALPH_PROJECT);
const limits = probeLimits(process.env);
const probed = await probeWaiting(process.env.ROLE ?? "coder", limits, { code: process.env.CODE ?? "code" });
const claimed = process.env.CLAIM && probed.claim ? await claimFrontier(probed.claim, limits) : null;
console.log(JSON.stringify({ why: probed.verdict.why, work: probed.verdict.work, sharing: probed.sharing === true, claimable: probed.claim !== null, claimed: claimed?.why ?? null }));
`;

interface Poll {
  why: string;
  work: boolean;
  sharing: boolean;
  claimable: boolean;
  claimed: string | null;
  /** What GitHub was asked, sorted. */
  asked: string[];
}

const LIVE = ["backlog", "frontier pulls", "gate pulls", "issue list by label"];

function host(config: object = {}) {
  const root = scratchDir("probe-waiting-");
  const world = join(root, "world");
  const project = join(root, "project");
  const bin = join(root, "bin");
  for (const dir of [world, bin, join(project, ".ralph")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(world, "gh.ts"), GH);
  writeFileSync(join(world, "poll.ts"), POLL);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${BUN}" "${world}/gh.ts" "$@"\n`);
  // The launcher would run the frontier of `origin/main`; this suite is about this checkout's.
  writeFileSync(
    join(bin, "bun"),
    `#!/bin/sh\nprintf '%s\\n' "\${${ORDER_ENV}:-none}" >> "${world}/orders"\nshift\nexec "${BUN}" "${HOME}/frontier/next-tasks.ts" "$@"\n`,
  );
  for (const name of ["gh", "bun"]) chmodSync(join(bin, name), 0o755);
  // Loggd's, without the blocks of the roles this project has no loop for.
  const { ciDoctor, prMedic, sentinel, reviewer, ...rest } = JSON.parse(readFileSync(join(HOME, "fixtures", "loggd", ".ralph", "config.json"), "utf8"));
  void [ciDoctor, prMedic, sentinel, reviewer];
  writeFileSync(
    join(project, ".ralph", "config.json"),
    JSON.stringify({ ...rest, repo: REPO, owner: "someone", loops: ["ralph", "rafa", { name: "tria", role: "triager" }], ...config }),
  );
  const git = (...args: string[]): void => {
    const run = spawnSync("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
  };
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "start");
  git("remote", "add", "origin", `https://github.com/${REPO}.git`);
  git("update-ref", "refs/remotes/origin/main", "HEAD");

  const issues = (list: FakeIssue[]): void => writeFileSync(join(world, "issues.json"), JSON.stringify({ [REPO]: list }));
  let changes = 0;
  /** GitHub stamps a change. `ageSeconds`: how long ago, on its own clock. */
  const stamp = (ageSeconds = 600): void => {
    changes += 1;
    const now = Date.now();
    const row = { number: changes, updated_at: new Date(now - ageSeconds * 1000).toISOString() };
    writeFileSync(join(world, "mark"), `HTTP/2.0 200 OK\nDate: ${new Date(now).toUTCString()}\n\n${JSON.stringify([row])}`);
  };
  const pulls = (list: object[]): void => writeFileSync(join(world, "pulls"), JSON.stringify(list));
  issues([]);
  pulls([]);
  stamp();

  const poll = async (loop = "ralph", env: Record<string, string> = {}): Promise<Poll> => {
    writeFileSync(join(world, "calls"), "");
    return { ...(await quietPoll(loop, env)), asked: readFileSync(join(world, "calls"), "utf8").split("\n").filter((line) => line !== "").sort() };
  };
  const quietPoll = (loop: string, env: Record<string, string> = {}): Promise<Omit<Poll, "asked">> =>
    new Promise((resolve, reject) => {
      const child = spawn(BUN, [join(world, "poll.ts")], {
        cwd: project,
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, RALPH_PROJECT: project, RALPH_LOOP_NAME: loop, RALPH_MERGE_HANDOFF_MAX: "",
          FAKE_WORLD: world, FAKE_ISSUES_CLI: join(HOME, "test-support", "fake-issues.ts"), ...env,
        },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (text) => (out += text));
      child.stderr.on("data", (text) => (err += text));
      child.on("error", reject);
      child.on("close", () => {
        try {
          resolve(JSON.parse(out.trim().split("\n").at(-1)!));
        } catch {
          reject(new Error(`no answer: ${out}${err}`));
        }
      });
    });
  /** The dashboard's refresh: what the mark CLI printed, the frontier under the order it gave, and what both asked GitHub. */
  const page = (env: Record<string, string> = {}) => {
    writeFileSync(join(world, "calls"), "");
    const run = (script: string, args: string[], extra: Record<string, string> = {}): unknown => {
      const done = spawnSync(BUN, [join(HOME, "frontier", script), ...args], {
        cwd: project,
        encoding: "utf8",
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, RALPH_PROJECT: project,
          FAKE_WORLD: world, FAKE_ISSUES_CLI: join(HOME, "test-support", "fake-issues.ts"), ...env, ...extra,
        },
      });
      if (done.status !== 0) throw new Error(done.stderr);
      return JSON.parse(done.stdout);
    };
    const mark = run("backlog-mark.ts", []) as { mark: string; settled: boolean; order: string | null } | null;
    const view = run("next-tasks.ts", ["--dry-run", "--json"], mark?.order == null ? {} : { [ORDER_ENV]: mark.order }) as { ready: { tickets: { number: number }[] }[] };
    return { mark, ready: view.ready.flatMap(({ tickets }) => tickets.map(({ number }) => number)), asked: readFileSync(join(world, "calls"), "utf8").split("\n").filter((line) => line !== "").sort() };
  };
  const records = (): string[] => readdirSync(join(project, ".git")).filter((name) => name.startsWith("ralph-shared-backlog")).map((name) => join(project, ".git", name));
  return { world, project, issues, stamp, pulls, poll, quietPoll, page, records, orders: () => (existsSync(join(world, "orders")) ? readFileSync(join(world, "orders"), "utf8").trim().split("\n") : []) };
}

const ready = (number: number, labels: string[] = []): FakeIssue => fakeIssue(number, { labels: ["ready-for-agent", ...labels] });
const EMPTY = /^the frontier is empty/;

describe("a waiting loop's poll", () => {
  it("reads the backlog once for two loops, and again when something changed", async () => {
    const h = host();
    h.issues([fakeIssue(1, { labels: ["needs-info"] })]);
    const first = await h.poll("ralph");
    expect(first).toMatchObject({ why: expect.stringMatching(EMPTY), work: false, sharing: true });
    expect(first.asked).toEqual(expect.arrayContaining([...LIVE, "mark"]));
    const second = await h.poll("rafa");
    expect(second).toEqual({ ...first, asked: ["mark"] });

    // A new ticket is seen by the very next poll, and offered from a live reading.
    h.issues([fakeIssue(1, { labels: ["needs-info"] }), ready(2)]);
    h.stamp();
    const third = await h.poll("rafa");
    expect(third).toMatchObject({ why: "frontier ticket #2 — Issue 2", work: true, claimable: true });
    expect(third.asked).toEqual(expect.arrayContaining(LIVE));
  });

  it("asks live again for whatever a shared reading shows as work", async () => {
    const h = host();
    h.issues([ready(2)]);
    expect(await h.poll("ralph")).toMatchObject({ why: "frontier ticket #2 — Issue 2" });
    // Taken since, and GitHub's stamp not there yet: the reading still offers it.
    h.issues([ready(2, ["ralph-wip"])]);
    const other = await h.poll("rafa");
    expect(other).toMatchObject({ why: expect.stringMatching(EMPTY), work: false, claimable: false });
    expect(other.asked).toEqual(expect.arrayContaining(LIVE));
  });

  it("never wakes a loop for its own pull request or claim on a shared reading's word", async () => {
    const h = host();
    h.pulls([{ number: 9, isDraft: false, body: "🤖 Ralph (ralph)", labels: [], headRefName: "ralph/7", closingIssuesReferences: [] }]);
    h.issues([ready(4, ["ralph-wip"])]);
    expect((await h.poll("rafa")).work).toBe(false);
    // Both are gone, unstamped. The reading rafa made still has them.
    h.pulls([]);
    h.issues([]);
    const own = await h.poll("ralph");
    expect(own).toMatchObject({ why: "the frontier is empty", work: false });
    expect(own.asked).toEqual(expect.arrayContaining(LIVE));
  });

  it("finds its own claim in a shared reading, and says so from a live one", async () => {
    const h = host();
    h.issues([ready(4, ["ralph-wip"])]);
    expect((await h.poll("rafa")).work).toBe(false);
    const own = await h.poll("ralph");
    expect(own).toMatchObject({ why: expect.stringContaining("issue #4 carries this loop's unfinished claim"), work: true });
    expect(own.asked).toEqual(["gate pulls", "issue list by label", "mark"]);
  });

  it("claims from a live reading, with no word of the shared one", async () => {
    const h = host();
    h.issues([ready(2), ready(3)]);
    await h.poll("rafa");
    h.issues([ready(2, ["rafa-wip"]), ready(3)]);
    const claimed = await h.poll("ralph", { CLAIM: "1" });
    expect(claimed.claimed).toContain("#3");
    expect(claimed.asked.filter((call) => call === "backlog")).toHaveLength(2);
    expect(h.orders().at(-1)).toBe("none");
  });

  it("keeps nothing while the last change is seconds old", async () => {
    const h = host();
    h.stamp(3);
    await h.poll();
    expect(h.records()).toEqual([]);
    expect((await h.poll()).asked).toEqual(expect.arrayContaining(LIVE));
  });

  it("reads live, as it always did, when the mark or the record is no use", async () => {
    const h = host();
    writeFileSync(join(h.world, "no-mark"), "");
    const blind = await h.poll();
    expect(blind).toMatchObject({ why: "the frontier is empty", sharing: false });
    expect(blind.asked).toEqual(expect.arrayContaining(LIVE));
    expect(h.records()).toEqual([]);
    rmSync(join(h.world, "no-mark"));

    await h.poll();
    const [record] = h.records();
    writeFileSync(record!, readFileSync(record!, "utf8").slice(0, -20));
    const damaged = await h.poll();
    expect(damaged).toMatchObject({ why: "the frontier is empty" });
    expect(damaged.asked).toEqual(expect.arrayContaining(LIVE));
    // Which also mended it.
    expect((await h.poll()).asked).toEqual(["mark"]);

    chmodSync(join(h.project, ".git"), 0o555);
    try {
      h.stamp();
      expect(await h.poll()).toMatchObject({ why: "the frontier is empty" });
    } finally {
      chmodSync(join(h.project, ".git"), 0o755);
    }
  });

  it("keeps nothing of a reading whose connection dropped halfway", async () => {
    const h = host();
    writeFileSync(join(h.world, "dropped"), "");
    expect(await h.poll()).toMatchObject({ why: expect.stringContaining("the frontier could not be read"), work: false });
    expect(h.records()).toEqual([]);
    rmSync(join(h.world, "dropped"));
    expect((await h.poll("rafa")).asked).toEqual(expect.arrayContaining(LIVE));
    expect(h.records()).toHaveLength(1);
  });

  it("shares nothing with a loop on other code or another account", async () => {
    const h = host();
    await h.poll("ralph");
    for (const env of [{ CODE: "newer" }, { GH_TOKEN: "placeholder" }] as Record<string, string>[]) {
      expect((await h.poll("rafa", env)).asked).toEqual(expect.arrayContaining(LIVE));
    }
    expect((await h.poll("rafa")).asked).toEqual(["mark"]);
    expect(h.records()).toHaveLength(3);
  });

  it("serves a triager from a coder's reading", async () => {
    const h = host();
    h.issues([fakeIssue(1, { labels: ["needs-info"] })]);
    await h.poll("ralph");
    expect(await h.poll("tria", { ROLE: "triager" })).toMatchObject({ work: false, asked: ["mark"] });
  });

  // Three, not a host's worth: each is a handful of processes, on a machine other loops need (house rule 4).
  it("holds nobody up when loops find it out of date at once", async () => {
    const h = host();
    h.issues([fakeIssue(1, { labels: ["needs-info"] })]);
    const all = await Promise.all(["ralph", "rafa", "ralph"].map((loop) => h.quietPoll(loop)));
    expect(all.every(({ why }) => EMPTY.test(why))).toBe(true);
    expect(h.records()).toHaveLength(1);
    expect((await h.poll()).asked).toEqual(["mark"]);
  });
});

describe("a project whose tickets are not GitHub issues", () => {
  it("is asked for no mark", async () => {
    const h = host({ tracker: { kind: "linear", team: "ACME", workspace: "acme" } });
    const answer = await h.poll();
    expect(answer).toMatchObject({ work: false, sharing: false });
    expect(answer.asked).not.toContain("mark");
  });
});

describe("the dashboard's read of the backlog", () => {
  it("asks GitHub for the backlog once, and again when something changed", () => {
    const h = host();
    h.issues([ready(2)]);
    const first = h.page();
    expect(first).toMatchObject({ ready: [2], mark: { settled: true } });
    expect(first.asked).toEqual(expect.arrayContaining(["backlog", "frontier pulls", "mark"]));
    expect(h.page()).toMatchObject({ ready: [2], asked: ["mark"] });

    h.issues([ready(2), ready(3)]);
    h.stamp();
    const moved = h.page();
    expect(moved.ready).toEqual([2, 3]);
    expect(moved.asked).toEqual(expect.arrayContaining(["backlog", "frontier pulls"]));
  });

  it.each([
    ["the last change is seconds old", (h: ReturnType<typeof host>) => h.stamp(3), { settled: false, order: null }],
    ["GitHub gives no mark", (h: ReturnType<typeof host>) => writeFileSync(join(h.world, "no-mark"), ""), null],
  ])("reads live, and keeps nothing, when %s", (_why, spoil, mark) => {
    const h = host();
    h.issues([ready(2)]);
    spoil(h);
    const { mark: given, ...read } = h.page();
    if (mark === null) expect(given).toBeNull();
    else expect(given).toMatchObject(mark);
    expect(read.ready).toEqual([2]);
    expect(read.asked).toEqual(expect.arrayContaining(["backlog"]));
    expect(h.records()).toEqual([]);
  });

  it("still learns what changed last on a Linear project, whose pull requests are GitHub's", () => {
    const h = host({ tracker: { kind: "linear", team: "ACME", workspace: "acme" } });
    const asked = spawnSync(BUN, [join(HOME, "frontier", "backlog-mark.ts")], {
      cwd: h.project,
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(h.world, "..", "bin")}:${process.env.PATH}`, RALPH_PROJECT: h.project, FAKE_WORLD: h.world },
    });
    expect(JSON.parse(asked.stdout)).toMatchObject({ settled: true, order: null });
  });
});
