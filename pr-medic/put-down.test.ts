// @vitest-environment node
/**
 * A pr-medic's spent backoff against a fake GitHub that keeps its labels and
 * comments, so a second try meets what the first one left (#940).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { BackoffState } from "../loop/backoff";
import { fixtureGitEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { type CaseProject, type CaseView, marker, type Ran } from "./case";
import { assess, type Rules } from "./gate";
import { duration, putDown, type PutDownDeps, readSpent, type Spent, unsavedWork, waitedFor } from "./put-down";

subprocessSuite("git, on a scratch checkout");

const LOOP = "medi";
const PR = 5908;
const HEAD = "a".repeat(40);
const SINCE = "2026-12-23T11:29:00.000Z";
const PROJECT: CaseProject = { repo: "acme/app", requiredChecks: ["ci"], maxPushes: 3, medics: [LOOP, "mede"], loops: ["rafa", LOOP, "mede"] };
const WON: Spent = { event: "backoff-exhausted", why: "shared blocker ci:ci:deploy did not clear in 21600s; waiting loops: medi, rafa; needs human triage" };
const LOST: Spent = { event: "backoff-exhausted-shared", why: "shared blocker ci:ci:deploy did not clear in 21600s; already escalated on this host" };

const state = (over: Partial<BackoffState> = {}): BackoffState => ({
  version: 1, reason: "external", pr: PR, fingerprint: "same", strikes: 7, waitedSeconds: 21600, since: SINCE,
  blocker: { key: "check:deploy", summary: "the deploy host\n is down", clearedBy: null, shared: false },
  ...over,
});

const pull = (over: Partial<CaseView> = {}): CaseView => ({
  number: PR, state: "OPEN", isDraft: false, headRefName: "felipearosr/thing", headRefOid: HEAD, baseRefName: "main", mergeStateStatus: "CLEAN",
  labels: [{ name: `${LOOP}-wip` }],
  statusCheckRollup: [{ __typename: "StatusContext", context: "ci", state: "FAILURE", targetUrl: null }] as CaseView["statusCheckRollup"],
  commits: [{ oid: HEAD, messageBody: "fix", committedDate: "2026-12-20T00:00:00Z" }] as CaseView["commits"],
  comments: [],
  ...over,
});

const THROTTLED: Ran = { status: 1, stdout: "", stderr: "GraphQL: API rate limit already exceeded for user ID 1" };
const DOWN: Ran = { status: 1, stdout: "", stderr: "dial tcp: i/o timeout" };

/** `fail(args, n)` may answer the n-th gh call in GitHub's place; `before` runs ahead of each. */
function world(pr = pull(), hooks: { fail?: (args: string[], n: number) => Ran | null; before?: (args: string[], n: number) => void } = {}) {
  const log: string[] = [];
  const pushes: string[][] = [];
  let calls = 0;
  const deps: PutDownDeps = {
    loop: LOOP,
    project: PROJECT,
    cases: {
      gh: (args) => {
        calls += 1;
        hooks.before?.(args, calls);
        const failed = hooks.fail?.(args, calls);
        if (failed) return failed;
        if (args[1] === "view") return { status: 0, stdout: JSON.stringify(pr), stderr: "" };
        log.push(args[1]!);
        if (args[1] === "comment") pr.comments!.push({ body: args[args.indexOf("--body") + 1]!, viewerDidAuthor: true });
        if (args[1] === "edit") {
          args.forEach((arg, at) => {
            if (arg === "--add-label") pr.labels = [...(pr.labels ?? []), { name: args[at + 1]! }];
            if (arg === "--remove-label") pr.labels = (pr.labels ?? []).filter((label) => label.name !== args[at + 1]);
          });
        }
        return { status: 0, stdout: "", stderr: "" };
      },
      read: () => "",
      releaseLease: () => true,
      withLock: () => Promise.reject(new Error("only wait takes the lock")),
      nowMs: () => 0,
      remember: () => Promise.resolve(),
    },
    unsaved: () => null,
    notify: (argv) => {
      log.push("notify");
      pushes.push(argv);
    },
    detach: () => void log.push("detach"),
    log: () => {},
  };
  return { pr, deps, log, pushes, labels: () => (pr.labels ?? []).map((label) => label.name) };
}
const flag = (argv: string[] | undefined, name: string) => argv?.[argv.indexOf(`--${name}`) + 1];

describe("putting the pull request down", () => {
  it("tells the operator, comments, swaps the label and detaches, in that order", async () => {
    const w = world();
    expect((await putDown(state(), null, w.deps)).outcome).toBe("over");
    expect(w.log).toEqual(["notify", "comment", "edit", "detach"]);
    expect(w.labels()).toEqual([`${LOOP}-blocked`]);
    const body = w.pr.comments![0]!.body!;
    expect(body.split("\n")[0]).toBe("blocked: waited 6h on something that has not cleared: the deploy host is down");
    expect(body).toContain("Remove `medi-blocked` to give this pull request back to the medics.");
    expect(flag(w.pushes[0], "kind")).toBe("ticket-blocked");
    expect(flag(w.pushes[0], "priority")).toBe("high");
    expect(flag(w.pushes[0], "occurrence")).toBe(`ticket-blocked:pr-${PR}:${SINCE}`);
    expect(flag(w.pushes[0], "subject")).toContain(`#${PR}`);
    expect(flag(w.pushes[0], "body")).toContain("waited 6h on something that has not cleared: the deploy host is down");
  });

  it("is not offered by the gate while the label is on, and is judged as usual once it is off", async () => {
    const rules: Rules = { loop: LOOP, medics: [LOOP, "mede"], loops: ["rafa", LOOP, "mede"], branches: ["felipearosr/*"], requiredChecks: ["ci"], quietMinutes: 15, maxPushes: 3, rescues: false } as unknown as Rules;
    const w = world();
    const now = Date.parse(SINCE);
    await putDown(state(), null, w.deps);
    expect(assess(w.pr, rules, now)).toMatchObject({ kind: "skip", why: "labelled medi-blocked" });
    expect(assess(w.pr, { ...rules, loop: "mede" }, now)).toMatchObject({ kind: "skip" });
    w.pr.labels = [];
    expect(assess(w.pr, rules, now)).toMatchObject({ kind: "case", resumed: false, red: ["ci"] });
  });

  it("goes on when the alert fails", async () => {
    const w = world();
    w.deps.notify = () => { throw new Error("no network"); };
    expect((await putDown(state(), null, w.deps)).outcome).toBe("over");
    expect(w.labels()).toEqual([`${LOOP}-blocked`]);
  });

  it("uses a shared episode's own words, and says when no blocker was named", async () => {
    const w = world();
    await putDown(state(), LOST, w.deps);
    expect(w.pr.comments![0]!.body).toMatch(/^blocked: shared blocker ci:ci:deploy did not clear in 21600s; already escalated/);
    expect(waitedFor(state({ blocker: null, waitedSeconds: 5400 }), null)).toBe("waited 1h 30m with no change; no blocker was named");
    expect([20, 60, 3600, 21600, 9000].map(duration)).toEqual(["20s", "1m", "1h", "6h", "2h 30m"]);
  });
});

describe("a pull request with nothing to put down", () => {
  const gone: [string, Partial<CaseView>][] = [
    ["merged", { state: "MERGED" }],
    ["closed", { state: "CLOSED" }],
    ["a draft", { isDraft: true }],
    ["no longer claimed", { labels: [{ name: "mede-wip" }] }],
  ];

  it.each(gone)("%s: no label, comment or alert, the claim dropped, and the loop goes on", async (_why, over) => {
    const w = world(pull(over));
    expect((await putDown(state(), LOST, w.deps)).outcome).toBe("over");
    expect(w.pushes).toEqual([]);
    expect(w.pr.comments).toEqual([]);
    expect(w.labels().filter((label) => label.startsWith(LOOP))).toEqual([]);
    expect(w.log.at(-1)).toBe("detach");
  });

  it.each(gone)("%s only by the time case.ts reads it: the same", async (_why, over) => {
    const pr = pull();
    const w = world(pr, { before: (_args, n) => { if (n === 2) Object.assign(pr, over); } });
    expect((await putDown(state(), null, w.deps)).outcome).toBe("over");
    expect(w.pushes).toEqual([]);
    expect(pr.comments).toEqual([]);
    expect(w.labels()).not.toContain(`${LOOP}-blocked`);
  });

  it("still sends the shared escalation this loop won, before it touches the claim", async () => {
    const w = world(pull({ state: "MERGED" }));
    expect((await putDown(state(), WON, w.deps)).outcome).toBe("over");
    expect(w.log).toEqual(["notify", "edit", "detach"]);
    expect(flag(w.pushes[0], "body")).toContain("waiting loops: medi, rafa");
    expect(w.labels()).toEqual([]);
  });

  it("tries again when the claim cannot be dropped", async () => {
    const w = world(pull({ state: "MERGED" }), { fail: (args) => (args[1] === "edit" ? THROTTLED : null) });
    expect((await putDown(state(), null, w.deps)).outcome).toBe("unanswered");
    expect(w.log).not.toContain("detach");
  });
});

describe("when GitHub does not answer", () => {
  it.each([["throttled", THROTTLED], ["down", DOWN]])("%s: tells the operator, leaves the checkout, and says so", async (_why, ran) => {
    const w = world(pull(), { fail: () => ran });
    expect((await putDown(state(), null, w.deps)).outcome).toBe("unanswered");
    expect(w.log).toEqual(["notify"]);
    // Nothing was released, so the alert must not say it was.
    expect(flag(w.pushes[0], "body")).toContain("GitHub did not confirm");
    expect(flag(w.pushes[0], "body")).not.toContain("takes other work");
  });

  it("goes on when only the first read failed, alerting once", async () => {
    const w = world(pull(), { fail: (_args, n) => (n === 1 ? DOWN : null) });
    expect((await putDown(state(), null, w.deps)).outcome).toBe("over");
    expect(w.log).toEqual(["notify", "comment", "edit", "detach"]);
  });

  it("finishes a swap that lost the claim, with the same occurrence and no second comment", async () => {
    let first = true;
    const pr = pull();
    const w = world(pr, {
      fail: (args) => {
        if (args[1] !== "edit" || !first) return null;
        first = false;
        pr.labels = [];
        return DOWN;
      },
    });
    expect((await putDown(state(), null, w.deps)).outcome).toBe("unanswered");
    expect(pr.comments).toHaveLength(1);
    expect((await putDown(state({ strikes: 8 }), null, w.deps)).outcome).toBe("over");
    expect(pr.comments).toHaveLength(1);
    expect(pr.comments![0]!.body).toContain(marker("blocked", LOOP, HEAD));
    expect(w.labels()).toEqual([`${LOOP}-blocked`]);
    // `push-notification.ts` sends one occurrence once in a run.
    expect(new Set(w.pushes.map((argv) => flag(argv, "occurrence"))).size).toBe(1);
  });
});

describe("what it leaves for a person", () => {
  it.each([
    ["no readable backoff", null, null],
    ["a backoff with no pull request", state({ pr: null }), null],
    ["a checkout holding unsaved work", state(), "uncommitted changes"],
  ])("%s: writes nothing", async (_why, backoff, unsaved) => {
    const w = world();
    w.deps.unsaved = () => unsaved;
    expect((await putDown(backoff, WON, w.deps)).outcome).toBe("halt");
    expect(w.log).toEqual([]);
    expect(w.labels()).toEqual([`${LOOP}-wip`]);
  });

  it("a git that cannot say, before the writes or after them", async () => {
    const blind = world();
    blind.deps.unsaved = () => { throw new Error("not a repository"); };
    expect(await putDown(state(), null, blind.deps)).toEqual({ outcome: "halt", why: "not a repository" });
    expect(blind.log).toEqual([]);
    const stuck = world();
    stuck.deps.detach = () => { throw new Error("no such ref"); };
    expect((await putDown(state(), null, stuck.deps)).outcome).toBe("halt");
  });

  it("a loop that is not a medic", async () => {
    const w = world();
    w.deps.project = { ...PROJECT, medics: ["mede"] };
    expect((await putDown(state(), null, w.deps)).outcome).toBe("halt");
    expect(w.log).toEqual([]);
  });
});

describe("the checkout and the record, read for real", () => {
  const dir = mkdtempSync(join(tmpdir(), "ralph-put-down-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const out = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, ...fixtureGitEnv() } });
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
    return out.stdout.trim();
  };
  const commit = (text: string) => {
    writeFileSync(join(dir, "a.txt"), text);
    git("add", "a.txt");
    git("commit", "-qm", text);
  };

  it("counts what only this checkout holds, and not commits a branch keeps", () => {
    git("init", "-qb", "main");
    commit("base");
    expect(unsavedWork(dir)).toBeNull();
    git("switch", "-qc", "medi/pr-5908");
    commit("medic");
    expect(unsavedWork(dir)).toBeNull();
    git("switch", "-q", "--detach");
    expect(unsavedWork(dir)).toBeNull();
    commit("loose");
    expect(unsavedWork(dir)).toBe("commits on no branch and no remote");

    git("switch", "-q", "main");
    writeFileSync(join(dir, "new.txt"), "x");
    expect(unsavedWork(dir)).toBe("uncommitted changes or untracked files");
    rmSync(join(dir, "new.txt"));
    commit("main moves");
    git("switch", "-q", "medi/pr-5908");
    expect(() => git("rebase", "main")).toThrow();
    expect(unsavedWork(dir)).toBe("a rebase in progress");
    git("rebase", "--abort");
    expect(unsavedWork(dir)).toBeNull();
  });

  it("reads only a record it can trust", () => {
    const file = join(dir, "record.json");
    expect(readSpent(file)).toBeNull();
    for (const bad of ["nope", "null", JSON.stringify({ event: "stop", why: "x" }), JSON.stringify({ event: "backoff-exhausted", why: " " })]) {
      writeFileSync(file, bad);
      expect(readSpent(file)).toBeNull();
    }
    writeFileSync(file, JSON.stringify(WON));
    expect(readSpent(file)).toEqual(WON);
  });
});
