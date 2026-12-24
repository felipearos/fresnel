// @vitest-environment node
/** Which repository of a project each role works in, and that what it says and starts names the right one (#922). */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { exec, pathsFor, runNow, save, type Paths } from "../automations/automations";
import { ownRepoLabels } from "../frontier/repo-route";
import { homeOnlyProblem, runGate, type GateWorld } from "../loop/gate-runner";
import { parseSpeedLine, recordSpeedEvent } from "../loop/speed";
import { registeredProject } from "../push/choices";
import { ROLES, roleDescriptor } from "../roles/roles";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { severalReposKey } from "./project-file";

subprocessSuite("runs role gates through bun, and scheduled runs, in two clones");
stripGitLocationEnv();

const HOME = join(__dirname, "..");
const BUN = process.env.RALPH_TEST_BUN ?? "bun";
const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-role-homes-")));
const LOOPS = ["ralph", { name: "tria", role: "triager" }, { name: "clara", role: "clerk" }, { name: "senti", role: "sentinel" }, { name: "medi", role: "pr-medic" }];
const HOME_ONLY = ["tria", "clara", "senti"];

let two: TwoRepos;
/** A checkout of a project of one repository, with the same roster. */
let alone: string;
const bin = join(parent, "bin");
const log = join(parent, "gh.log");
const pulls = join(parent, "pulls.json");

const script = (name: string, body: string): void => {
  writeFileSync(join(bin, name), body);
  chmodSync(join(bin, name), 0o755);
};

beforeAll(() => {
  two = twoRepos(parent, { loops: LOOPS });
  alone = twoRepos(join(parent, "one")).api;
  rmSync(join(alone, ".git", "ralph-project.json"));
  const config = join(alone, ".ralph", "config.json");
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), loops: LOOPS }));
  mkdirSync(bin);
  // Its pull requests are those of the clone it is asked in, as gh's own are.
  script("gh", `#!/usr/bin/env bash
echo "$(basename "$PWD") $*" >> ${JSON.stringify(log)}
[ "$1 $2" = "api graphql" ] && exec ${JSON.stringify(process.execPath)} -e 'console.log(JSON.stringify({ data: { repository: { pullRequests: { nodes: JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]] ?? [] } } } }))' ${JSON.stringify(pulls)} "$(basename "$PWD")"
echo "[]"
`);
  script("curl", `#!/usr/bin/env bash\necho "$(basename "$PWD") curl $*" >> ${JSON.stringify(log)}\nexit 1\n`);
});
afterAll(() => rmSync(parent, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

function gate(path: string, root: string, loop: string, ...args: string[]): Promise<{ code: number | null; out: string; asked: string[] }> {
  writeFileSync(log, "");
  return new Promise((done) => {
    let out = "";
    const child = spawn(BUN, [join(HOME, path), "--once", ...args], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      // Empty tokens: the host's own must never reach a gate under test.
      env: { ...two.env, PATH: `${bin}:${process.env.PATH ?? ""}`, RALPH_PROJECT: root, RALPH_LOOP_NAME: loop, RALPH_RUN_ID: `${loop}-run-1`, RALPH_SUPERVISOR_PID: String(process.pid), RALPH_BASE_BRANCH: "main", RALPH_BUILDKITE_READ_TOKEN: "", RALPH_BUILDKITE_RETRY_TOKEN: "" },
    });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("close", (code) => done({ code, out, asked: readFileSync(log, "utf8").split("\n").filter(Boolean) }));
  });
}

describe("a role that works on the whole project's backlog", () => {
  it("is the triager, the clerk or the sentinel", () => {
    expect(ROLES.filter((role) => roleDescriptor(role).homeOnly)).toEqual(["triager", "clerk", "sentinel"]);
  });

  it("is told to run at home everywhere else, and no other role is", () => {
    // The roster is read off the environment itself, as in a gate.
    vi.stubEnv("XDG_CONFIG_HOME", two.env.XDG_CONFIG_HOME!);
    const problem = (root: string, loop: string) => homeOnlyProblem(root, { ...two.env, RALPH_LOOP_NAME: loop });
    for (const loop of HOME_ONLY) {
      expect(problem(two.web, loop), loop).toContain("runs only in its home repository, api; this is web");
      expect(problem(two.api, loop), loop).toBeNull();
      expect(problem(alone, loop), loop).toBeNull();
    }
    for (const loop of ["ralph", "medi", "nobody"]) expect(problem(two.web, loop), loop).toBeNull();
  });

  it.each([
    ["tria", "triage/gate.ts"],
    ["clara", "clerk/gate.ts"],
    ["senti", "sentinel/gate.ts"],
  ])("waits in a second repository, saying why, before it asks anything (%s)", async (loop, path) => {
    const { code, out, asked } = await gate(path, two.web, loop);
    expect(out).toContain("runs only in its home repository, api; this is web");
    expect(code).toBe(1);
    expect(asked).toEqual([]);
    expect(existsSync(join(two.api, ".git", "ralph-claim-leases.json"))).toBe(false);
  });

  it("looks for work at home", async () => {
    const { out, asked } = await gate("triage/gate.ts", two.api, "tria");
    expect(out).not.toContain("home repository");
    expect(asked.length).toBeGreaterThan(0);
  });

  it("is held by the runner too, and is not counted as a loop that cannot read", async () => {
    let polled = 0;
    const told: unknown[] = [];
    const world = {
      controlPending: () => false,
      now: () => 0,
      sleep: async () => {},
      log: () => {},
      warn: () => {},
      watchSecrets: () => {},
      notePoll: (poll: unknown) => (told.push(poll), null),
      roleProblem: () => "elsewhere",
    } as unknown as GateWorld;
    const outcome = await runGate({ name: "g", defaultPollSeconds: 1, poll: async () => ((polled += 1), { kind: "work", case: "x" }) }, ["--once"], world);
    expect(outcome.kind).not.toBe("work");
    expect(polled).toBe(0);
    expect(JSON.stringify(told)).not.toContain("detail");
  });
});

describe("the pr-medic of each repository", () => {
  const pull = (mergeStateStatus: string) => ({
    number: 7, isDraft: false, headRefName: "someone/fix", headRefOid: "a".repeat(40), mergeStateStatus, labels: { nodes: [] },
    commits: { nodes: [{ commit: { oid: "a".repeat(40), messageHeadline: "fix", messageBody: "", committedDate: "2026-01-01T00:00:00Z" } }] },
    head: { nodes: [{ commit: { statusCheckRollup: null } }] },
  });

  it("takes that repository's pull request, not the other's of the same number", async () => {
    writeFileSync(pulls, JSON.stringify({ "acme-api": [pull("CLEAN")], "acme-web": [pull("DIRTY")] }));
    const configs = [two.api, two.web].map((root) => join(root, ".ralph", "config.json"));
    const before = configs.map((path) => readFileSync(path, "utf8"));
    for (const [at, path] of configs.entries()) {
      const config = JSON.parse(before[at]!);
      writeFileSync(path, JSON.stringify({ ...config, prMedic: { ...config.prMedic, branches: ["someone/*"] } }));
    }
    try {
      const web = await gate("pr-medic/gate.ts", two.web, "medi", "--dry-run");
      const api = await gate("pr-medic/gate.ts", two.api, "medi", "--dry-run");
      expect(web.out).toContain("#7");
      expect(web.code, web.out).toBe(0);
      expect(api.code, api.out).toBe(1);
      expect(web.asked.every((line) => line.startsWith("acme-web "))).toBe(true);
      expect(api.asked.every((line) => line.startsWith("acme-api "))).toBe(true);
    } finally {
      configs.forEach((path, at) => writeFileSync(path, before[at]!));
    }
  });
});

describe("what a role says of its repository", () => {
  it("labels a ticket about its own repository, and none in a project of one", () => {
    expect(ownRepoLabels(two.web, two.env)).toEqual(["repo:web"]);
    expect(ownRepoLabels(two.api, two.env)).toEqual(["repo:api"]);
    expect(ownRepoLabels(alone, two.env)).toEqual([]);
  });

  it("raises its alerts as the project, whatever the clone's folder is called", () => {
    expect(registeredProject(two.web, two.env)).toBe("acme-api");
    expect(registeredProject(two.web, { ...two.env, RALPH_PROJECT_ID: "acme-web" })).toBe("acme-api");
    expect(registeredProject(alone, { ...two.env, RALPH_PROJECT_ID: "acme-solo" })).toBe("acme-solo");
    expect([two.web, two.api, alone].map((root) => severalReposKey(root, two.env))).toEqual(["web", "api", null]);
  });

  it("names it in the speed ledger, in a project with several only", () => {
    vi.stubEnv("XDG_CONFIG_HOME", two.env.XDG_CONFIG_HOME!);
    const recorded = (cwd: string) => {
      const dir = mkdtempSync(join(parent, "speed-"));
      recordSpeedEvent("claimed", { ticket: "1" }, { cwd, env: { RALPH_SPEED_DIR: dir, RALPH_LOOP_NAME: "ralph" } });
      return parseSpeedLine(readFileSync(join(dir, "ralph.jsonl"), "utf8").trim())!;
    };
    expect(recorded(two.web).repo).toBe("web");
    expect(recorded(alone)).not.toHaveProperty("repo");
  });
});

describe("an automation of a project with several repositories", () => {
  let paths: Paths;
  const started = join(parent, "started.log");
  const spec = (action: object) => ({ id: null, name: "nightly", project: "acme-api", action, schedule: "0 9 * * *", timezone: "UTC", graceMinutes: 60, precheck: null, enabled: true });
  const run = (action: object) => exec(paths, runNow(paths, save(paths, spec(action)).id).id)!;

  beforeAll(() => {
    paths = pathsFor({ HOME: parent, XDG_CONFIG_HOME: two.env.XDG_CONFIG_HOME, XDG_STATE_HOME: join(parent, "state"), XDG_DATA_HOME: join(parent, "data") });
    writeFileSync(paths.projects, JSON.stringify([{ id: "acme-api", path: two.api }]));
    for (const [root, key] of [[two.api, "api"], [two.web, "web"]] as const) {
      const loop = join(parent, `ralph-${key}`);
      two.git(root, "worktree", "add", "-q", "--detach", loop);
      mkdirSync(join(loop, ".ralph", "logs"), { recursive: true });
      writeFileSync(join(loop, ".ralph", "logs", "state.json"), JSON.stringify({ version: 1, owner: { loop: "ralph" } }));
    }
    // `bash start.sh` alone is faked: no supervisor may start here.
    script("bash", `#!/bin/bash
case "$1" in */start.sh) echo "$(basename "$PWD") $RALPH_LOOP_NAME \${RALPH_PROJECT_ID-unset}" >> ${JSON.stringify(started)}; exit 0;; esac
exec /bin/bash "$@"
`);
    script("claude", "#!/bin/bash\ncat > /dev/null\necho \"ran in $(git remote get-url origin)\"\n");
  });
  const onHost = () => {
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    vi.stubEnv("XDG_CONFIG_HOME", two.env.XDG_CONFIG_HOME!);
    vi.stubEnv("RALPH_PROJECT_ID", undefined);
  };

  it("starts a loop's supervisor in every repository, as one project", () => {
    onHost();
    expect(run({ kind: "loop", op: "start", loops: ["ralph"] })).toMatchObject({ status: "done", summary: "acme-api: started 2 loops" });
    expect(readFileSync(started, "utf8").trim().split("\n")).toEqual(["ralph-api ralph acme-api", "ralph-web ralph acme-api"]);
  });

  it("stops the loops of the other repositories when one's clone is gone, and says which it could not reach", () => {
    onHost();
    const real = readFileSync(two.filePath, "utf8");
    writeFileSync(two.filePath, real.replace(JSON.stringify(two.web), JSON.stringify(join(parent, "gone"))));
    try {
      const result = run({ kind: "loop", op: "stop", loops: [] });
      expect(result.status).toBe("failed");
      expect(result.summary).toContain("web: could not list the loops to stop");
      expect(readdirSync(join(parent, "ralph-api", ".ralph", "control", "inbox"))).toHaveLength(1);
      writeFileSync(two.filePath, "{ half");
      expect(run({ kind: "loop", op: "stop", loops: [] })).toMatchObject({ status: "failed", summary: expect.stringContaining("could not list the loops to stop") });
    } finally {
      writeFileSync(two.filePath, real);
    }
  });

  it("runs a prompt in the repository it names, else at home, and refuses one the project has not", () => {
    onHost();
    const prompt = { kind: "prompt", prompt: "audit", runner: "claude", base: null, keepWorkspace: false };
    expect(run({ ...prompt, repo: "web" }).summary).toContain("example-org/acme-web.git");
    expect(run(prompt).summary).toContain("example-org/acme-api.git");
    expect(() => save(paths, spec({ ...prompt, repo: "docs" }))).toThrow(/has no repository 'docs'/);
    expect(() => save(paths, { ...spec({ ...prompt, repo: "web" }), project: null })).toThrow(/needs one project/);
  });
});
