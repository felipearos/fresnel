// @vitest-environment node
/**
 * Which project a checkout belongs to (#916). The rule under test is that a
 * checkout with no marker is untouched by any of this, and that one with a
 * marker is never mistaken for a project of its own.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { exportLines, loadProjectConfig, projectProblem } from "../loop/project-config";
import { currentProjectId, currentRepoId, projectIdFor } from "../loop/project-id";
import { credentialPath } from "../tracker/credentials";
import { keyedProjectTracker, projectTrackerConfig } from "../tracker/project";
import { TrackerUnavailableError } from "../tracker/types";
import { gitCommonDir, membershipOf, projectFilePath, projectFileProblems } from "./project-file";

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const CONFIG = {
  owner: "example-user",
  displayName: "Repo",
  secrets: { runner: "none", withhold: [] },
  refuseFiles: [],
  envCheck: [],
  requiredChecks: [],
  promptFragment: ".ralph/prompt.md",
  coderFragment: ".ralph/coder.md",
  plan: ".ralph/plan.md",
  journal: { dir: "journal/acme" },
  loops: ["ralph"],
};

const TRACKER = { kind: "linear", team: "ACME", workspace: "example-org" };
const LOOPS = ["ralph", { name: "tria", role: "triager" }];

/** A main checkout with a config: no git process, only the files the harness reads. */
function clone(parent: string, name: string, config: Record<string, unknown>): string {
  const root = join(parent, name);
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, ".ralph"), { recursive: true });
  writeFileSync(join(root, ".ralph", "config.json"), JSON.stringify({ ...CONFIG, ...config }));
  return root;
}

/** A linked worktree of `main`, laid out as git does. */
function worktree(main: string, name: string): string {
  const admin = join(main, ".git", "worktrees", name);
  mkdirSync(admin, { recursive: true });
  writeFileSync(join(admin, "commondir"), "../..\n");
  const root = join(main, "..", name);
  mkdirSync(root, { recursive: true });
  cpSync(join(main, ".ralph"), join(root, ".ralph"), { recursive: true });
  writeFileSync(join(root, ".git"), `gitdir: ${admin}\n`);
  return root;
}

interface Scratch {
  parent: string;
  api: string;
  web: string;
  file: Record<string, unknown> & { repos: Record<string, unknown>[] };
}

let sequence = 0;

/** Two clones, not joined yet; each test writes the files it is about. */
function scratch(): Scratch {
  const parent = mkdtempSync(join(tmpdir(), "ralph-project-file-"));
  dirs.push(parent);
  // Unique: every test of this file shares one scratch config home.
  const id = `acme-api-${(sequence += 1)}`;
  const api = clone(parent, id, { repo: "example-org/acme-api", baseBranch: "main", gates: { test: "bun run test" }, merge: "human" });
  const web = clone(parent, "acme-web", { repo: "example-org/acme-web", baseBranch: "develop", gates: { e2e: "bun run e2e" } });
  const file = {
    version: 1, id, name: "Acme", home: "api", tracker: TRACKER, loops: LOOPS,
    repos: [
      { key: "api", path: api, slug: "example-org/acme-api" },
      { key: "web", path: web, slug: "example-org/acme-web", label: "Web app" },
    ],
  };
  return { parent, api, web, file };
}

const writeFile = (file: Record<string, unknown>, text = JSON.stringify(file), id = file.id as string): void => {
  const path = projectFilePath(id);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const mark = (root: string, marker: Record<string, unknown>): void =>
  writeFileSync(join(gitCommonDir(root)!, "ralph-project.json"), JSON.stringify({ version: 1, ...marker }));

function joined(): Scratch {
  const made = scratch();
  writeFile(made.file);
  for (const [root, repo] of [[made.api, "api"], [made.web, "web"]] as const) {
    mark(root, { project: made.file.id, repo, homeGitDir: join(made.api, ".git") });
  }
  return made;
}

describe("a checkout with no marker", () => {
  it("is its own project, whatever project files the host has", () => {
    const { api, file } = scratch();
    const exports = (): string[] => exportLines(loadProjectConfig(api), api);
    const before = { exports: exports(), id: currentProjectId(api, {}), named: currentProjectId(api, { RALPH_PROJECT_ID: "other" }) };
    // The file names this very checkout, and is not even valid: without a marker nobody opens it.
    writeFile(file, "{ not json");
    expect({ exports: exports(), id: currentProjectId(api, {}), named: currentProjectId(api, { RALPH_PROJECT_ID: "other" }) }).toEqual(before);
    expect(before.id).toBe(projectIdFor(api).id);
    expect(before.named).toBe("other");
    expect(membershipOf(api)).toEqual({ kind: "none" });
    expect(projectProblem(api)).toBeNull();
    expect(loadProjectConfig(api).tracker).toEqual({ kind: "github" });
    expect(credentialPath(currentProjectId(api, {}), {})).toBe(credentialPath(projectIdFor(api).id, {}));
    expect(currentRepoId(api, { RALPH_PROJECT_ID: "other" })).toBe("other");
  });

  it("includes a directory that is no checkout", () => {
    const parent = mkdtempSync(join(tmpdir(), "ralph-project-file-"));
    dirs.push(parent);
    expect(gitCommonDir(parent)).toBeNull();
    expect(membershipOf(parent)).toEqual({ kind: "none" });
  });
});

describe("two repositories of one project", () => {
  it("share the id, the tracker and the roster, and keep their own base branch, gates and merge rule", () => {
    const { api, web, file } = joined();
    expect([currentProjectId(api, {}), currentProjectId(web, {})]).toEqual([file.id, file.id]);
    const [a, w] = [loadProjectConfig(api), loadProjectConfig(web)];
    for (const config of [a, w]) {
      expect(config.tracker).toMatchObject({ kind: "linear", team: "ACME", scopeLabel: null });
      expect(config.loops).toEqual(["ralph", "tria"]);
      expect(config.roster).toEqual([{ name: "ralph", role: "coder" }, { name: "tria", role: "triager" }]);
    }
    expect([a.baseBranch, w.baseBranch]).toEqual(["main", "develop"]);
    expect([a.gates, w.gates]).toEqual([{ test: "bun run test" }, { e2e: "bun run e2e" }]);
    expect([a.merge, w.merge]).toEqual(["human", "loop"]);
    expect([a.repo, w.repo]).toEqual(["example-org/acme-api", "example-org/acme-web"]);
  });

  it("answers the same from a linked worktree", () => {
    const { web, file } = joined();
    const loop = worktree(web, "rafa-loop");
    expect(membershipOf(loop)).toMatchObject({ kind: "member", repo: { key: "web", label: "Web app" }, isHome: false });
    expect(currentProjectId(loop, {})).toBe(file.id);
    expect(exportLines(loadProjectConfig(loop), loop)).toContain(`export RALPH_PROJECT_ID='${file.id}'`);
  });

  it("keeps the project's id over one the environment carries from before it joined", () => {
    const { web, file } = joined();
    expect(currentProjectId(web, { RALPH_PROJECT_ID: "acme-web" })).toBe(file.id);
  });

  it("keeps what belongs to one app apart: home's under the project's id, another's under its folder's", () => {
    const { api, web, file } = joined();
    expect(currentRepoId(api, {})).toBe(file.id);
    expect(currentRepoId(web, {})).toBe("acme-web");
  });

  it("gives a repository `repo:<key>` as its label unless the file names one", () => {
    const { api } = joined();
    const membership = membershipOf(api);
    expect(membership.kind === "member" && membership.project.repos.map((repo) => repo.label)).toEqual(["repo:api", "Web app"]);
  });

  it("leaves a lone repository's own tracker and roster alone when the file names neither", () => {
    const { api, file } = joined();
    const { tracker: _tracker, loops: _loops, ...rest } = file;
    writeFile({ ...rest, repos: [file.repos[0]!], maxOpenPullRequests: 3 });
    expect(projectProblem(api)).toBeNull();
    expect(loadProjectConfig(api)).toMatchObject({ tracker: { kind: "github" }, loops: ["ralph"] });
  });
});

describe("a marked checkout whose project cannot be trusted", () => {
  const cases: [string, (made: Scratch) => void, RegExp][] = [
    ["the project file is missing", ({ file }) => rmSync(projectFilePath(file.id as string)), /cannot be read \(ENOENT\)/],
    ["it is not JSON", ({ file }) => writeFile(file, "{"), /not valid JSON/],
    ["it is from a newer harness", ({ file }) => writeFile({ ...file, version: 2 }), /'version' must be 1; got 2/],
    ["it is another project's", ({ file }) => writeFile({ ...file, id: "other" }, undefined, file.id as string), /is project 'other'/],
    ["it does not list this repository", ({ file }) => writeFile({ ...file, repos: [file.repos[0]!] }), /does not list .*'web'/],
    ["it has this repository somewhere else", ({ parent, file }) => {
      const copy = clone(parent, "elsewhere", { repo: "example-org/acme-web", baseBranch: "develop", gates: {} });
      writeFile({ ...file, repos: [file.repos[0]!, { ...file.repos[1], path: copy }] });
    }, /which is not this checkout/],
    ["the marker names another home", ({ web, file }) => mark(web, { project: file.id, repo: "web", homeGitDir: join(web, ".git") }), /as the home repository/],
    ["the tracker block is wrong", ({ file }) => writeFile({ ...file, tracker: { kind: "linear", team: "acme" } }), /'tracker\.team'/],
    ["the roster is wrong", ({ file }) => writeFile({ ...file, loops: ["ralph", "ralph"] }), /repeats 'ralph'/],
    ["the marker is malformed", ({ web }) => writeFileSync(join(web, ".git", "ralph-project.json"), "{}"), /is not a project marker/],
  ];

  it.each(cases)("says so, and never answers as its own project: %s", (_name, breakIt, reason) => {
    const made = joined();
    breakIt(made);
    expect(projectProblem(made.web)).toMatch(reason);
    expect(projectProblem(made.web)).not.toContain("\n");
    expect(() => loadProjectConfig(made.web)).toThrow(reason);
    // GitHub is what these answer for a checkout with no config, and this one's tickets are not there.
    expect(() => projectTrackerConfig(made.web)).toThrow(TrackerUnavailableError);
    expect(() => keyedProjectTracker(made.web)).toThrow(TrackerUnavailableError);
    let id: string | null = null;
    try {
      id = currentProjectId(made.web, {});
    } catch {
      // The marker itself was unreadable.
    }
    expect([null, made.file.id]).toContain(id);
  });
});

describe("the project file's rules", () => {
  const repo = (key: string, over: Record<string, unknown> = {}) => ({ key, path: `/srv/${key}`, slug: `example-org/${key}`, ...over });
  const good = { version: 1, id: "acme", name: "Acme", home: "api", tracker: TRACKER, loops: LOOPS, repos: [repo("api"), repo("web")] };

  it("accepts a good one", () => {
    expect(projectFileProblems(good)).toEqual([]);
    expect(projectFileProblems({ ...good, maxOpenPullRequests: 6 })).toEqual([]);
  });

  it.each([
    ["an unknown key", { ...good, colour: "red" }, "unknown key 'colour'"],
    ["an unknown repository key", { ...good, repos: [repo("api", { branch: "main" }), repo("web")] }, "unknown key 'repos[0].branch'"],
    ["a repeated key", { ...good, repos: [repo("api"), repo("api", { path: "/srv/b", slug: "example-org/b", label: "b" })] }, "'repos[1].key' repeats 'api'"],
    ["a repeated path", { ...good, repos: [repo("api"), repo("web", { path: "/srv/web/../api" })] }, "'repos[1].path' repeats '/srv/api'"],
    ["a repeated slug in another case", { ...good, repos: [repo("api"), repo("web", { slug: "Example-Org/API" })] }, "'repos[1].slug' repeats 'example-org/api'"],
    ["a label that is another's default", { ...good, repos: [repo("api"), repo("web", { label: "Repo:API" })] }, "'repos[1].label' repeats 'repo:api'"],
    ["a home that is not listed", { ...good, home: "mobile" }, "'home' must be the key of one of 'repos'; got \"mobile\""],
    ["no tracker for two repositories", { ...good, tracker: undefined, repos: good.repos }, null],
    ["a cap of zero", { ...good, maxOpenPullRequests: 0 }, "'maxOpenPullRequests' must be a whole number of at least 1; got 0"],
    ["a relative path", { ...good, repos: [repo("api", { path: "srv" }), repo("web")] }, "'repos[0].path' must be an absolute path"],
  ])("refuses %s by name", (_name, raw, problem) => {
    const text = JSON.parse(JSON.stringify(raw)) as unknown;
    expect(projectFileProblems(text)).toEqual([problem ?? "'tracker' is required with more than one repository"]);
  });

  it("lists every problem at once", () => {
    expect(projectFileProblems({ version: 1, id: "Acme", name: "", home: 1, repos: [repo("api", { slug: "x" })] })).toHaveLength(4);
  });
});
