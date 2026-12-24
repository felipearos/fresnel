// @vitest-environment node
/** What writes a project's files (#923): each verb, each refusal, and every place it can be interrupted. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { writeLeaseStore, type ClaimLease } from "../claims/claim-lease";
import { repoRouteOf, repoScopeOf } from "../frontier/repo-route";
import { applyRecord, parseLoopState, STATE_RELATIVE_PATH } from "../loop/loop-state";
import { loadProjectConfig, projectProblem } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { originProblem } from "../loop/push-fence";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { createFakeTracker, type FakeTracker } from "../tracker/fake";
import { MARKER_NAME, membershipOf } from "./project-file";
import { carryOut, planAdd, planAddLoop, planCap, planCreate, planRemove, planRemoveLoop, planRename, planRoute, planTracker, type AddOptions, type Plan, type StoreWorld } from "./project-store";

subprocessSuite("runs git in two clones, and the projects CLI through bun");
stripGitLocationEnv();

const HOME = join(__dirname, "..");
const BUN = process.env.RALPH_TEST_BUN ?? "bun";
const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-project-store-")));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

const NOW = Date.parse("2026-12-23T12:00:00Z");
const LINEAR = { kind: "linear", team: "ACM", workspace: "acme" };
let made = 0;

interface Host extends TwoRepos {
  world: StoreWorld;
  tracker: FakeTracker;
  /** The worktrees a supervisor runs in. */
  running: Set<string>;
  pulls: Record<string, { number: number; body: string | null }[]>;
  add: (options?: AddOptions) => Promise<Plan>;
  remove: (key: string) => Promise<Plan>;
  setConfig: (root: string, change: Record<string, unknown>) => void;
}

/** Two clones that are two projects of one repository, on one Linear team, as a host has them before any of this. */
function host(): Host {
  const two = twoRepos(join(parent, `host-${(made += 1)}`));
  rmSync(two.filePath);
  for (const root of [two.api, two.web]) rmSync(join(root, ".git", MARKER_NAME));
  vi.stubEnv("XDG_CONFIG_HOME", two.env.XDG_CONFIG_HOME!);
  const setConfig = (root: string, change: Record<string, unknown>): void => {
    const path = join(root, ".ralph", "config.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...change }, null, 2));
  };
  // Only the roles a Linear project can have.
  for (const root of [two.api, two.web]) setConfig(root, { tracker: LINEAR, loops: ["ralph", "rafa"], ciDoctor: undefined, prMedic: undefined, sentinel: undefined, verifier: undefined, reviewer: undefined, clerk: undefined });
  const tracker = createFakeTracker({
    kind: "linear",
    key: "ACM",
    issues: [{ number: 1, labels: ["ready-for-agent"] }, { number: 2, labels: ["ralph-wip"] }, { number: 3, labels: ["repo:acme-web"] }, { number: 4, state: "closed" }],
  });
  const running = new Set<string>();
  const pulls: Host["pulls"] = {};
  const world: StoreWorld = {
    env: two.env,
    now: () => NOW,
    scan: () => ({ cwds: running, sawUnknown: false }),
    tracker: () => tracker,
    pulls: async (_root, slug) => pulls[slug] ?? [],
  };
  return { ...two, world, tracker, running, pulls, setConfig, add: (options = {}) => planAdd(two.api, two.web, options, world), remove: (key) => planRemove(two.api, key, world) };
}

const lease = (issue: number, over: Partial<ClaimLease> = {}): ClaimLease => ({
  version: 1, issue, run: "ralph-run-1", owner: "o", loop: "ralph", pid: process.pid, host: "h", worktree: "/w", branch: null, claim: "ralph-wip", logs: "", usageLedger: "",
  claimedAt: new Date(NOW - 60_000).toISOString(), heartbeatAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 60_000).toISOString(), attempt: 1, history: [], ...over,
});
const leasesAt = (root: string): string => join(root, ".git", "ralph-claim-leases.json");
/** The files this writes, as they are: what a refusal and a dry run must not change. */
const filesOf = (h: Host): string[] => {
  const read = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "none");
  const dir = join(h.env.XDG_CONFIG_HOME!, "ralph", "projects");
  return [...(existsSync(dir) ? readdirSync(dir).filter((name) => !name.endsWith(".lock")).map((name) => name + read(join(dir, name))) : []), ...[h.api, h.web].map((root) => read(join(root, ".git", MARKER_NAME)))];
};
const labelsOf = (h: Host): Record<number, string[]> => Object.fromEntries([...h.tracker.issues].map(([number, issue]) => [number, issue.labels]));
const JOINED = { 1: ["ready-for-agent", "repo:acme-api"], 2: ["ralph-wip", "repo:acme-api"], 3: ["repo:acme-web"], 4: [] };

let h: Host;
beforeEach(() => {
  vi.unstubAllEnvs();
  h = host();
});

describe("a project of one repository", () => {
  it("gets a file and a name with nothing else changed, and the same again is no change", async () => {
    const before = [loadProjectConfig(h.api), currentProjectId(h.api, {})];
    const plan = planCreate(h.api, { name: "Acme" }, h.world);
    expect(plan.steps).toHaveLength(2);
    await carryOut(plan);
    expect([loadProjectConfig(h.api), currentProjectId(h.api, {})]).toEqual(before);
    expect(repoScopeOf(h.api, h.env)).toBeNull();
    expect(membershipOf(h.api, h.env)).toMatchObject({ kind: "member", isHome: true, project: { id: "acme-api", name: "Acme" } });
    expect(planCreate(h.api, { name: "Acme" }, h.world)).toMatchObject({ refusals: [], steps: [] });
    expect(planCreate(h.api, { name: "Other" }, h.world).refusals).toEqual(["this checkout already belongs to project 'Acme' (acme-api)"]);
    expect(h.tracker.writes).toEqual([]);
  });

  it("is renamed and capped, and the cap taken away again", async () => {
    await carryOut(planRename(h.api, "Acme", h.world));
    await carryOut(planCap(h.api, 6, h.world));
    expect(membershipOf(h.api, h.env)).toMatchObject({ project: { name: "Acme", maxOpenPullRequests: 6 } });
    await carryOut(planCap(h.api, null, h.world));
    expect(readFileSync(h.filePath, "utf8")).not.toContain("maxOpenPullRequests");
    expect(planCap(h.api, 0, h.world).refusals[0]).toContain("at least 1");
    expect(planRename(h.api, " ", h.world).refusals[0]).toContain("'name'");
  });

  it("goes by the id the dashboard registered it under, and never by another project's file", async () => {
    writeFileSync(join(h.env.XDG_CONFIG_HOME!, "ralph", "projects.json"), JSON.stringify([{ id: "acme-api-2", path: h.api }]));
    expect(planCreate(h.api, {}, h.world).project!.id).toBe("acme-api-2");
    rmSync(join(h.env.XDG_CONFIG_HOME!, "ralph", "projects.json"));
    writeFileSync(h.filePath, JSON.stringify({ ...h.file, home: "web", repos: [h.file.repos[1]], tracker: undefined, loops: undefined }));
    expect(() => planCreate(h.api, {}, h.world)).toThrow(/already the project of .*acme-web/);
  });

  it("goes back to having no file when its only repository is removed", async () => {
    const before = filesOf(h);
    await carryOut(planCreate(h.api, {}, h.world));
    const plan = await h.remove("acme-api");
    expect(plan.project).toBeNull();
    await carryOut(plan);
    expect(filesOf(h)).toEqual(before);
  });
});

describe("adding a repository", () => {
  it("labels home's open tickets, writes the file and marks both, in that order", async () => {
    const plan = await h.add();
    expect(plan.refusals).toEqual([]);
    expect(plan.steps.map((step) => step.does)).toEqual([
      "create the labels repo:acme-api and repo:acme-web where missing",
      "label 2 open tickets repo:acme-api",
      `write ${h.filePath}`,
      `mark ${h.api} as repository 'acme-api' of project 'acme-api'`,
      `mark ${h.web} as repository 'acme-web' of project 'acme-api'`,
    ]);
    expect([h.tracker.writes, existsSync(h.filePath)]).toEqual([[], false]);

    await carryOut(plan);
    expect(labelsOf(h)).toEqual(JOINED);
    for (const root of [h.api, h.web]) {
      expect([projectProblem(root), originProblem(root, h.env), currentProjectId(root, {})]).toEqual([null, null, "acme-api"]);
      expect(loadProjectConfig(root).tracker).toMatchObject(LINEAR);
    }
    expect(repoScopeOf(h.api, h.env)!.repos.map((repo) => [repo.label, repo.ready])).toEqual([["repo:acme-api", true], ["repo:acme-web", true]]);
    expect(await h.add()).toMatchObject({ refusals: [], steps: [] });
  });

  it("keeps a live claim, its lease and the project's id as they were", async () => {
    writeLeaseStore(leasesAt(h.api), { version: 1, leases: { 2: lease(2) } });
    h.running.add(h.api);
    recordLoop(h.api, true);
    const before = [readFileSync(leasesAt(h.api), "utf8"), currentProjectId(h.api, {})];
    await carryOut(await h.add());
    expect([readFileSync(leasesAt(h.api), "utf8"), currentProjectId(h.api, {})]).toEqual(before);
    expect(h.tracker.issues.get(2)!.labels).toContain("ralph-wip");
  });

  it("is safe to interrupt after any write, and is finished by running it again", async () => {
    const steps = (await h.add()).steps.length;
    for (let done = 0; done <= steps; done += 1) {
      h = host();
      const plan = await h.add();
      await carryOut({ ...plan, steps: plan.steps.slice(0, done) });
      // A ticket opened meanwhile, with no label.
      h.tracker.put({ number: 9, labels: ["ready-for-agent"] });
      const scope = repoScopeOf(h.api, h.env);
      const routes = [["ready-for-agent"], ["repo:acme-web"], ["repo:acme-api"]].map((labels) => repoRouteOf(labels, scope).kind);
      // Either home is still a project of its own, with home not marked, or nothing without a ready repository is claimed.
      if (scope === null) expect(membershipOf(h.api, h.env).kind, `after ${done}`).toBe("none");
      else expect(routes, `after ${done}`).toEqual(["unclear", done === steps ? "elsewhere" : "unclear", "here"]);
      if (membershipOf(h.web, h.env).kind !== "none") expect(done, "the newcomer is marked last").toBe(steps);

      const rest = await h.add();
      expect(rest.refusals, `after ${done}`).toEqual([]);
      expect(rest.steps.length, `after ${done}`).toBeLessThanOrEqual(steps - done + (done < 3 ? 2 : 0));
      await carryOut(rest);
      expect(repoScopeOf(h.web, h.env)!.repos.every((repo) => repo.ready), `after ${done}`).toBe(true);
      expect(labelsOf(h), `after ${done}`).toMatchObject(JOINED);
    }
  });

  it("finishes labelling that failed halfway", async () => {
    const plan = await h.add();
    const add = h.tracker.addLabels;
    (h.tracker as { addLabels: FakeTracker["addLabels"] }).addLabels = async (number, labels) => {
      if (number === 1) throw new Error("the tracker is down");
      return add(number, labels);
    };
    await expect(carryOut(plan)).rejects.toThrow("the tracker is down");
    expect(existsSync(h.filePath)).toBe(false);
    (h.tracker as { addLabels: FakeTracker["addLabels"] }).addLabels = add;
    await carryOut(await h.add());
    expect(labelsOf(h)).toEqual(JOINED);
  });

  it("turns the scope labels two projects of one team had into their repository labels, with no ticket edited", async () => {
    h.setConfig(h.api, { tracker: { ...LINEAR, scopeLabel: "backend" } });
    h.setConfig(h.web, { tracker: { ...LINEAR, scopeLabel: "frontend" } });
    h.tracker.issues.clear();
    h.tracker.put({ number: 1, labels: ["backend"] });
    const plan = await h.add({ key: "web", homeKey: "api" });
    await carryOut(plan);
    expect(plan.project!.repos.map((repo) => [repo.key, repo.label])).toEqual([["api", "backend"], ["web", "frontend"]]);
    expect(h.tracker.writes.filter((write) => write.startsWith("label"))).toEqual([]);
    expect(loadProjectConfig(h.web).tracker).toMatchObject({ scopeLabel: null });
    // And back: nothing of the project's is left behind.
    await carryOut(await h.remove("web"));
    expect(loadProjectConfig(h.api).tracker).toMatchObject({ scopeLabel: "backend" });
  });

  it("takes the added repository off the dashboard's list, and no other", async () => {
    const list = join(h.env.XDG_CONFIG_HOME!, "ralph", "projects.json");
    const rows = [{ id: "acme-api", path: h.api, worktrees: "/srv/w" }, { id: "acme-web", path: h.web }, { id: "acme-docs", path: "/srv/docs" }];
    writeFileSync(list, JSON.stringify(rows));
    await carryOut(await h.add());
    expect(JSON.parse(readFileSync(list, "utf8"))).toEqual([rows[0], rows[2]]);
    expect(existsSync(`${list}.lock`)).toBe(false);
  });

  it("says what it does not carry over", async () => {
    h.setConfig(h.web, { tracker: { kind: "github" }, loops: ["ralph", "zoe"] });
    expect((await h.add()).notes).toEqual([
      "tickets of example-org/acme-web in the GitHub issues of example-org/acme-web are not moved: the project's tickets are in Linear team ACM",
      "zoe of example-org/acme-web is not among the project's loops",
    ]);
  });

  it("does not mark a repository whose loop was started since it was planned", async () => {
    const plan = await h.add();
    h.running.add(h.web);
    await expect(carryOut(plan)).rejects.toThrow(/is running in .*acme-web: stop it first/);
    expect(membershipOf(h.web, h.env).kind).toBe("none");
    expect(repoRouteOf(["repo:acme-web"], repoScopeOf(h.api, h.env)).kind).toBe("unclear");
  });
});

describe("a repository that is not set up yet", () => {
  /** Its config merged, and fetched, with the main checkout left where it was: as a setup pull request ends. */
  const merge = (root: string): void => {
    const text = readFileSync(join(root, ".ralph", "config.json"), "utf8");
    h.git(root, "add", "-f", ".ralph/config.json");
    h.git(root, "commit", "-q", "-m", "set up");
    h.git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    h.git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    h.git(root, "reset", "-q", "--hard", "HEAD~1");
    expect([text.length > 0, existsSync(join(root, ".ralph", "config.json"))]).toEqual([true, false]);
  };

  it("joins, holds its tickets with that reason, and has them once its setup is merged", async () => {
    const config = readFileSync(join(h.web, ".ralph", "config.json"), "utf8");
    rmSync(join(h.web, ".ralph"), { recursive: true });
    const plan = await h.add();
    expect(plan.notes).toEqual(["example-org/acme-web is not set up yet: tickets labelled repo:acme-web wait until its setup pull request is merged"]);
    await carryOut(plan);
    const route = () => repoRouteOf(["ready-for-agent", "repo:acme-web"], repoScopeOf(h.api, h.env));
    expect(route()).toEqual({ kind: "unclear", why: "repository acme-web is not set up on this host" });

    mkdirSync(join(h.web, ".ralph"));
    writeFileSync(join(h.web, ".ralph", "config.json"), config);
    merge(h.web);
    expect(route()).toEqual({ kind: "elsewhere", repo: "acme-web" });
  });

  it("can be removed again", async () => {
    rmSync(join(h.web, ".ralph"), { recursive: true });
    h.tracker.issues.delete(3);
    await carryOut(await h.add());
    const plan = await h.remove("acme-web");
    expect(plan.notes).toEqual([`${h.web} is a project of its own again: add it to the dashboard to run loops there`]);
    await carryOut(plan);
    expect(membershipOf(h.web, h.env).kind).toBe("none");
  });

  it("can have a name, and another join it once it is merged with its checkout behind", async () => {
    merge(h.api);
    await carryOut(await h.add());
    expect(repoScopeOf(h.web, h.env)!.repos.every((repo) => repo.ready)).toBe(true);

    h = host();
    rmSync(join(h.web, ".ralph"), { recursive: true });
    await carryOut(planCreate(h.web, { name: "Acme site" }, h.world));
    expect(membershipOf(h.web, h.env)).toMatchObject({ project: { name: "Acme site", repos: [{ slug: "example-org/acme-web" }] } });
  });
});

describe("sending a ticket to a repository", () => {
  const route = (number: number, key: string) => planRoute(h.api, number, key, h.world);
  beforeEach(async () => carryOut(await h.add()));

  it("puts that repository's label on before it takes any other off", async () => {
    h.tracker.put({ number: 8, labels: ["ready-for-agent", "Repo:Acme-API", "repo:nowhere"] });
    const plan = await route(8, "acme-web");
    expect(plan.steps.map((step) => step.does)).toEqual(["create the label repo:acme-web where missing", "label ACM-8 repo:acme-web", "take Repo:Acme-API and repo:nowhere off ACM-8"]);
    await carryOut({ ...plan, steps: plan.steps.slice(0, 2) });
    expect(repoRouteOf(h.tracker.issues.get(8)!.labels, repoScopeOf(h.api, h.env)).kind).toBe("unclear");
    await carryOut(await route(8, "acme-web"));
    expect(h.tracker.issues.get(8)!.labels).toEqual(["ready-for-agent", "repo:acme-web"]);
    expect((await route(8, "acme-web")).steps).toEqual([]);
  });

  it("is refused for a claimed or closed ticket, an unknown repository, and a project of one", async () => {
    expect((await route(2, "acme-web")).refusals[0]).toContain("ticket ACM-2 is claimed (ralph-wip)");
    expect((await route(4, "acme-web")).refusals).toEqual(["ticket ACM-4 is closed"]);
    expect((await route(1, "docs")).refusals[0]).toContain("has no repository 'docs' (it has acme-api, acme-web)");
    h = host();
    expect((await route(1, "acme-api")).refusals[0]).toContain("this project is one repository");
    expect(h.tracker.writes).toEqual([]);
  });
});

/** The record a supervisor in `root` keeps. */
function recordLoop(root: string, severalRepos: boolean, loop = "ralph"): void {
  const state = applyRecord(null, { event: "loop-start" }, { run: "r", loop, pid: 1, host: "h", worktree: root, severalRepos }, new Date(NOW).toISOString());
  mkdirSync(join(root, ".ralph", "logs"), { recursive: true });
  writeFileSync(join(root, STATE_RELATIVE_PATH), JSON.stringify(state));
}

describe("the loops of a project of several repositories", () => {
  beforeEach(async () => carryOut(await h.add()));
  const roster = (root: string) => loadProjectConfig(root).roster.map(({ name, role }) => `${name}:${role}`);

  it("gets one in every repository at once, with no config edited, and takes it off again", async () => {
    const config = readFileSync(join(h.api, ".ralph", "config.json"), "utf8");
    await carryOut(planAddLoop(h.web, "zoe", "coder", h.world));
    await carryOut(planAddLoop(h.api, "tria", "triager", h.world));
    for (const root of [h.api, h.web]) expect(roster(root)).toEqual(["ralph:coder", "rafa:coder", "zoe:coder", "tria:triager"]);
    expect(planAddLoop(h.api, "zoe", "coder", h.world)).toMatchObject({ refusals: [], steps: [] });
    await carryOut(planRemoveLoop(h.api, "tria", h.world));
    expect(roster(h.web)).toEqual(["ralph:coder", "rafa:coder", "zoe:coder"]);
    expect(planRemoveLoop(h.api, "tria", h.world)).toMatchObject({ refusals: [], steps: [] });
    expect(readFileSync(join(h.api, ".ralph", "config.json"), "utf8")).toBe(config);
  });

  it("refuses a name that is taken by another role or is no name, and a role its tracker cannot have", () => {
    expect(planAddLoop(h.api, "rafa", "triager", h.world).refusals[0]).toContain("repeats 'rafa'");
    expect(planAddLoop(h.api, "Not A Name", "coder", h.world).refusals).toHaveLength(1);
    expect(planAddLoop(h.api, "doc", "ci-doctor", h.world).refusals[0]).toContain("runs on GitHub issues only");
  });

  it("keeps one that is running in any repository or holds a ticket, and the last one", async () => {
    h.running.add(h.web);
    mkdirSync(join(h.web, ".ralph", "logs"), { recursive: true });
    writeLeaseStore(leasesAt(h.api), { version: 1, leases: { 2: lease(2), 5: lease(5, { loop: "rafa", expiresAt: new Date(NOW - 1).toISOString() }) } });
    // Which loop runs in a worktree is its record's word; without one it goes by its folder.
    expect(planRemoveLoop(h.api, "ralph", h.world).refusals).toEqual([expect.stringContaining("holds ticket 2")]);
    writeFileSync(h.filePath, JSON.stringify({ ...JSON.parse(readFileSync(h.filePath, "utf8")), loops: ["ralph", "acme-web"] }));
    expect(planRemoveLoop(h.api, "acme-web", h.world).refusals).toEqual([expect.stringMatching(/^acme-web: loop acme-web is running in .*acme-web: stop it first$/)]);
    writeFileSync(h.filePath, JSON.stringify({ ...JSON.parse(readFileSync(h.filePath, "utf8")), loops: ["rafa"] }));
    expect(planRemoveLoop(h.api, "rafa", h.world).refusals[0]).toContain("at least one loop");
  });

  it("are the config's in a project of one repository", async () => {
    h.tracker.issues.delete(3);
    await carryOut(await h.remove("acme-web"));
    for (const plan of [planAddLoop(h.api, "zoe", "coder", h.world), planRemoveLoop(h.api, "rafa", h.world), planAddLoop(h.web, "zoe", "coder", h.world)]) expect(plan.refusals[0]).toContain("in its .ralph/config.json");
  });
});

describe("the tracker of a project of several repositories", () => {
  beforeEach(async () => carryOut(await h.add()));
  const JIRA = { kind: "jira", site: "acme.atlassian.net", project: "ACM" };
  const trackers = () => [h.api, h.web].map((root) => loadProjectConfig(root).tracker);

  it("changes for every repository at once, with no config edited, and labels nothing it was not asked to", async () => {
    const config = readFileSync(join(h.web, ".ralph", "config.json"), "utf8");
    const plan = planTracker(h.web, JIRA, h.world);
    expect(plan.steps.map((step) => step.does)).toEqual(["create the labels repo:acme-api and repo:acme-web where missing", `write ${h.filePath}`]);
    expect(plan.notes).toEqual(["the tickets in Linear team ACM are not moved: from now on the project's are in Jira project ACM, and a loop takes only those with one of the labels repo:acme-api, repo:acme-web"]);
    await carryOut(plan);
    for (const tracker of trackers()) expect(tracker).toMatchObject(JIRA);
    expect(readFileSync(join(h.web, ".ralph", "config.json"), "utf8")).toBe(config);
    expect(planTracker(h.api, JIRA, h.world)).toMatchObject({ refusals: [], steps: [], notes: [] });
  });

  it("keeps what was set by hand when the same one is connected again, also while a loop holds a ticket", async () => {
    writeLeaseStore(leasesAt(h.api), { version: 1, leases: { 2: lease(2) } });
    await carryOut(planTracker(h.api, { ...LINEAR, states: { review: "Checking" } }, h.world));
    await carryOut(planTracker(h.api, { ...LINEAR, states: { claimed: "Building" } }, h.world));
    for (const tracker of trackers()) expect(tracker).toMatchObject({ ...LINEAR, states: { claimed: "Building", review: "Checking" } });
  });

  it("stays while a loop holds a ticket in it, also one claimed since the plan was made", async () => {
    const plan = planTracker(h.api, JIRA, h.world);
    writeLeaseStore(leasesAt(h.api), { version: 1, leases: { 2: lease(2), 5: lease(5, { expiresAt: new Date(NOW - 1).toISOString() }) } });
    expect(planTracker(h.api, JIRA, h.world).refusals).toEqual(["loop ralph holds ticket 2: let it finish, or release it"]);
    await expect(carryOut(plan)).rejects.toThrow("holds ticket 2");
    for (const tracker of trackers()) expect(tracker).toMatchObject(LINEAR);
  });

  it("is refused when it is no tracker, or one repository's own", async () => {
    expect(planTracker(h.api, { kind: "jira", project: "ACM" }, h.world).refusals[0]).toContain("'tracker.site'");
    h.tracker.issues.delete(3);
    await carryOut(await h.remove("acme-web"));
    expect(planTracker(h.api, JIRA, h.world).refusals[0]).toContain("own .ralph/config.json");
  });
});

describe("a project on GitHub issues", () => {
  const GITHUB = { kind: "github", repo: "example-org/acme-api" };
  const OWN = { kind: "github" };
  const trackers = (): unknown[] => [h.api, h.web].map((root) => loadProjectConfig(root).tracker);

  it("keeps the tickets of every repository in the home one's issues, and is its own again when alone", async () => {
    for (const root of [h.api, h.web]) h.setConfig(root, { tracker: OWN });
    const before = [h.api, h.web].map((root) => loadProjectConfig(root));
    const plan = await h.add();
    expect(plan).toMatchObject({ refusals: [], notes: ["tickets of example-org/acme-web in the GitHub issues of example-org/acme-web are not moved: the project's tickets are in the GitHub issues of example-org/acme-api"] });
    await carryOut(plan);
    expect(trackers()).toEqual([GITHUB, GITHUB]);
    expect([h.api, h.web].map((root) => projectProblem(root))).toEqual([null, null]);

    h.tracker.issues.delete(3);
    await carryOut(await h.remove("acme-web"));
    expect([h.api, h.web].map((root) => loadProjectConfig(root))).toEqual(before);
    expect(JSON.parse(readFileSync(h.filePath, "utf8"))).not.toHaveProperty("tracker");
  });

  it("is moved to and from them, whichever repository the block or the command is about", async () => {
    await carryOut(await h.add());
    const plan = planTracker(h.web, OWN, h.world);
    expect(plan.notes[0]).toMatch(/^the tickets in Linear team ACM are not moved: from now on the project's are in the GitHub issues of example-org\/acme-api, /);
    await carryOut(plan);
    expect(trackers()).toEqual([GITHUB, GITHUB]);
    expect(planTracker(h.api, OWN, h.world)).toMatchObject({ refusals: [], steps: [], notes: [] });
    expect(planTracker(h.api, { ...OWN, repo: "example-org/acme-web" }, h.world)).toMatchObject({ refusals: [], steps: [] });
    await carryOut(planTracker(h.api, LINEAR, h.world));
    for (const tracker of trackers()) expect(tracker).toMatchObject(LINEAR);
  });

  it("is trusted only when the file names the home repository, and one repository's own config names none", async () => {
    for (const root of [h.api, h.web]) h.setConfig(root, { tracker: OWN });
    await carryOut(await h.add());
    const file = JSON.parse(readFileSync(h.filePath, "utf8")) as Record<string, unknown>;
    for (const tracker of [OWN, { ...OWN, repo: "example-org/acme-web" }, { ...OWN, repo: 7 }]) {
      writeFileSync(h.filePath, JSON.stringify({ ...file, tracker }));
      expect(projectProblem(h.web)).toContain("'tracker.repo' must be the home repository example-org/acme-api");
      expect(() => loadProjectConfig(h.api)).toThrow("'tracker.repo' must be the home repository");
    }
    writeFileSync(h.filePath, JSON.stringify({ ...file, tracker: { ...GITHUB, repo: "Example-Org/Acme-API" } }));
    expect(projectProblem(h.web)).toBeNull();
    h.setConfig(h.web, { tracker: { ...GITHUB, repo: "example-org/acme-web" } });
    expect(() => loadProjectConfig(h.web)).toThrow("unknown key 'tracker.repo'");
  });
});

describe("a repository that may not be added", () => {
  const cases: [name: string, arrange: () => void | AddOptions, why: RegExp][] = [
    ["whose loop is running", () => { h.running.add(h.web); recordLoop(h.web, true, "rafa"); }, /^loop rafa is running in .*acme-web: stop it first$/],
    ["with a live claim", () => writeLeaseStore(leasesAt(h.web), { version: 1, leases: { 7: lease(7) } }), /^loop ralph holds ticket 7: let it finish, or release it$/],
    ["with a dead loop's claim still on its ticket", () => {
      h.tracker.put({ number: 7, labels: ["ralph-wip"] });
      writeLeaseStore(leasesAt(h.web), { version: 1, leases: { 7: lease(7, { pid: null, expiresAt: new Date(NOW - 1).toISOString() }) } });
    }, /^ticket 7 is still claimed for loop ralph, which is not running: release it first$/],
    ["with a loop's open pull request", () => { h.pulls["example-org/acme-web"] = [{ number: 12, body: "🤖 Ralph loop" }, { number: 13, body: "by hand" }]; }, /^pull request #12 of example-org\/acme-web is a loop's and still open/],
    ["whose pull requests cannot be read", () => { h.world.pulls = async () => { throw new Error("HTTP 502"); }; }, /could not be read: HTTP 502$/],
    ["when its running loops cannot be told", () => { h.world.scan = () => null; }, /cannot be told whether a loop is running/],
    ["whose origin is another repository than its config says", () => void h.git(h.web, "remote", "set-url", "origin", "https://github.com/example-org/acme-api.git"), /says repository 'acme-web' is example-org\/acme-web, but origin is example-org\/acme-api/],
    ["with home's key", () => ({ key: "acme-api", label: "repo:other" }), /key' repeats 'acme-api'/],
    ["with home's label in other letters", () => ({ label: "Repo:Acme-API" }), /label' repeats 'repo:acme-api'/],
    ["with home's address", () => h.setConfig(h.web, { repo: "Example-Org/Acme-API" }), /slug' repeats 'example-org\/acme-api'/],
    ["with a config that is not one", () => writeFileSync(join(h.web, ".ralph", "config.json"), "{"), /config\.json is not valid JSON/],
    ["with no config and no origin to say what it is", () => { rmSync(join(h.web, ".ralph"), { recursive: true }); h.git(h.web, "remote", "remove", "origin"); }, /acme-web has no readable remote 'origin'/],
    ["to a project whose own repository is not set up", () => rmSync(join(h.api, ".ralph"), { recursive: true }), /acme-api is not set up yet: merge its setup pull request first/],
    ["whose label the tracker refuses", () => { h.tracker.failNext("ensureLabels", new Error("no permission")); }, /no permission/],
    ["while a loop at home was started by an older harness", () => { h.running.add(h.api); recordLoop(h.api, false); }, /^loop ralph in .*acme-api was started by a harness that does not know projects with several repositories/],
  ];
  it.each(cases)("%s", async (_name, arrange, why) => {
    const options = arrange() ?? {};
    const before = filesOf(h);
    let said: string[];
    try {
      const plan = await h.add(options);
      said = plan.refusals;
      if (said.length === 0) await carryOut(plan);
    } catch (error) {
      said = [(error as Error).message];
    }
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(why);
    expect(filesOf(h)).toEqual(before);
  });

  it("is home, a folder that is no clone, or another project's", async () => {
    expect((await planAdd(h.api, h.api, {}, h.world)).refusals[0]).toContain("home repository already");
    expect((await planAdd(h.api, parent, {}, h.world)).refusals[0]).toContain("not a git checkout");
    await carryOut(planCreate(h.web, { name: "Web" }, h.world));
    expect((await h.add()).refusals).toEqual([expect.stringContaining("belongs to project 'Web' (acme-web): remove it there first")]);
  });

  it("is told everything in the way at once", async () => {
    h.running.add(h.web);
    h.pulls["example-org/acme-web"] = [{ number: 12, body: "🤖 ralph loop" }];
    writeLeaseStore(leasesAt(h.web), { version: 1, leases: { 7: lease(7) } });
    expect((await h.add()).refusals).toHaveLength(3);
  });
});

describe("removing a repository", () => {
  beforeEach(async () => {
    await carryOut(await h.add());
    h.tracker.issues.delete(3);
  });

  it("gives back two projects of one repository, wherever it was interrupted", async () => {
    const before = { config: loadProjectConfig(h.api), web: [h.web].map((root) => loadProjectConfig(root)) };
    const steps = (await h.remove("acme-web")).steps.length;
    expect(steps).toBe(2);
    const plan = await h.remove("acme-web");
    await carryOut({ ...plan, steps: plan.steps.slice(0, 1) });
    expect(repoRouteOf(["repo:acme-web"], repoScopeOf(h.api, h.env)).kind).toBe("unclear");
    await carryOut(await h.remove("acme-web"));

    expect([membershipOf(h.web, h.env).kind, currentProjectId(h.web, {})]).toEqual(["none", "acme-web"]);
    expect([projectProblem(h.api), originProblem(h.api, h.env), repoScopeOf(h.api, h.env), currentProjectId(h.api, {})]).toEqual([null, null, null, "acme-api"]);
    expect(membershipOf(h.api, h.env)).toMatchObject({ project: { repos: [{ key: "acme-api" }] } });
    expect(readFileSync(h.filePath, "utf8")).not.toContain("tracker");
    expect(loadProjectConfig(h.api)).toEqual(before.config);
    await carryOut(await h.remove("acme-api"));
    expect(filesOf(h)).toEqual(["none", "none"]);
  });

  it("is refused while anything of it is in flight, or a ticket is sent there", async () => {
    h.running.add(h.web);
    h.tracker.put({ number: 8, labels: ["repo:acme-web"] });
    h.pulls["example-org/acme-web"] = [{ number: 12, body: "🤖 ralph loop" }];
    // In home's store, as every claim of the project: home's own is no reason.
    writeLeaseStore(leasesAt(h.api), { version: 1, leases: { 2: lease(2), 7: lease(7, { repo: "acme-web" }) } });
    const before = filesOf(h);
    const { refusals } = await h.remove("acme-web");
    expect(refusals.map((line) => line.split(":")[0])).toEqual([
      expect.stringContaining("is running in"),
      "loop ralph holds ticket 7",
      "pull request #12 of example-org/acme-web is a loop's and still open",
      "1 open ticket is labelled repo",
    ]);
    expect(filesOf(h)).toEqual(before);
  });

  it("takes home last, and knows no repository the project has not", async () => {
    expect((await h.remove("acme-api")).refusals[0]).toContain("goes last: remove acme-web first");
    expect((await h.remove("docs")).refusals[0]).toContain("has no repository 'docs' (it has acme-api, acme-web)");
  });

  it("keeps the project's loops when they are no longer the home config's", async () => {
    writeFileSync(h.filePath, JSON.stringify({ ...JSON.parse(readFileSync(h.filePath, "utf8")), loops: ["ralph", "zoe"] }));
    const plan = await h.remove("acme-web");
    expect(plan.notes[0]).toContain("keeps its own tracker and loops");
    await carryOut(plan);
    expect(loadProjectConfig(h.api).loops).toEqual(["ralph", "zoe"]);
    expect((await h.remove("acme-api")).refusals[0]).toContain("change them there first");
  });
});

describe("the record that says a supervisor knows such projects", () => {
  it("is read back, and is not carried from an earlier supervisor's", () => {
    const base = { run: "r", loop: "ralph", pid: 1, host: "h", worktree: "/w" };
    const first = applyRecord(null, { event: "loop-start" }, { ...base, severalRepos: true }, new Date(NOW).toISOString());
    expect(parseLoopState(JSON.stringify(first))!.severalRepos).toBe(true);
    expect(applyRecord(first, { event: "heartbeat" }, base, new Date(NOW).toISOString())).not.toHaveProperty("severalRepos");
  });

  it("is what ralph.sh sends with every event", () => {
    expect(readFileSync(join(HOME, "ralph.sh"), "utf8")).toMatch(/^ {2}RALPH_SEVERAL_REPOS=1 bun "\$\{RALPH_HOME\}\/loop\/loop-state\.ts" record "\$@"/m);
  });
});

describe("the command line", () => {
  const bin = join(parent, "bin");
  const cli = (cwd: string, ...args: string[]) => {
    const ran = spawnSync(BUN, [join(HOME, "projects/projects.ts"), ...args], { cwd, encoding: "utf8", env: { ...h.env, PATH: `${bin}:${process.env.PATH ?? ""}` } });
    return { code: ran.status, out: ran.stdout, err: ran.stderr };
  };
  beforeEach(() => {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "gh"), "#!/usr/bin/env bash\necho '[]'\n", { mode: 0o755 });
    const file = join(h.api, "..", "tickets.json");
    writeFileSync(file, JSON.stringify({ version: 1, key: "ACM", labels: [], issues: [{ number: 1, title: "One", body: "", state: "open", status: "Todo", labels: [], assignees: [], author: null, parent: null, blockers: [], subIssues: [], comments: [], linkedPullRequests: [], pullRequests: [] }] }));
    for (const root of [h.api, h.web]) h.setConfig(root, { tracker: { kind: "local", key: "ACM", file } });
  });

  it("says what it would do, does it, and undoes it", () => {
    const before = filesOf(h);
    const dry = cli(h.api, "add", "../acme-web", "--key", "web", "--home-key", "api", "--dry-run");
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain("would label 1 open ticket repo:api");
    expect(filesOf(h)).toEqual(before);

    const added = cli(h.api, "add", "../acme-web", "--key", "web", "--home-key", "api", "--json");
    expect(added.code, added.err).toBe(0);
    expect(JSON.parse(added.out)).toMatchObject({ ok: true, dryRun: false, refusals: [], project: { id: "acme-api", home: "api", repos: [{ key: "api" }, { key: "web", label: "repo:web" }] } });
    expect(JSON.parse(cli(h.web, "show").out)).toMatchObject({ id: "acme-api", repo: "web", maxOpenPullRequests: null });
    expect(cli(h.web, "cap", "3").code).toBe(0);
    expect(JSON.parse(cli(h.api, "show").out).maxOpenPullRequests).toBe(3);
    expect(cli(h.api, "cap", "3").out).toBe("nothing to do\n");
    expect(cli(h.api, "route", "ACM-1", "web").out).toContain("take repo:api off ACM-1");
    expect(cli(h.api, "route", "1", "api").code).toBe(0);
    expect(cli(h.web, "add-loop", "tria", "--role", "triager").code).toBe(0);
    expect(cli(h.web, "tracker", JSON.stringify({ kind: "local", states: { claimed: "Building" } })).code).toBe(0);
    expect(loadProjectConfig(h.api).tracker).toMatchObject({ kind: "local", key: "ACM", states: { claimed: "Building" } });
    expect(cli(h.api, "remove-loop", "tria").code).toBe(0);

    const kept = cli(h.api, "remove", "api");
    expect([kept.code, kept.err]).toEqual([1, "projects: 'api' is the home repository, which goes last: remove web first\n"]);
    expect(cli(h.api, "remove", "web").code).toBe(0);
    expect(membershipOf(h.web, h.env).kind).toBe("none");
  });

  it("refuses bad usage with status 2, having written nothing", () => {
    const before = filesOf(h);
    for (const args of [["add"], ["cap", "many"], ["rename"], ["create", "extra"], ["remove", "web", "--force"], ["route", "1"], ["route", "one", "web"], ["tracker"], ["tracker", "linear"], ["add-loop"], ["add-loop", "zoe", "--role", "boss"], ["list"]]) expect(cli(h.api, ...args).code, args.join(" ")).toBe(2);
    expect(filesOf(h)).toEqual(before);
  });
});
