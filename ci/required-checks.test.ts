// @vitest-environment node
/**
 * The readers #608 names take the project's required checks from the base
 * branch as it is now, not from the list the loop started with. Each
 * reader is driven through its own entry point, so a reader that goes back to
 * the startup list fails here.
 *
 * `ci/pr-wait.test.ts` holds the CI wait's own cases (#372).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { fakeActions } from "../ci-doctor/actions-fake";
import { deps as doctorDeps, scanOnce } from "../ci-doctor/gate";
import { projectCi, retryDepsFrom, retryWiring } from "../ci-doctor/retry-wiring";
import { main as scanMain } from "../ci-doctor/scan";
import { main as leaseMain } from "../claims/host-lease";
import { ghOk } from "../test-support/gh-run";
import { fixtureGitEnv } from "../test-support/test-git-env";
import { fileScratchDir, scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { configuredPipeline } from "./bk-log";
import { requiredFromBase } from "./check-reading";
import { main as ciLogMain } from "./ci-log";
import { parseArgs, run as readActionsLog, type Options } from "./gh-actions-log";
import type { Gh } from "./pr-wait";

subprocessSuite("git");

const REPO = "acme-org/acme-app";

// One scratch repository with no remote, one remote-tracking ref per case:
// never this checkout's own origin/main, and nothing to fetch from.
const root = fileScratchDir("ralph-required-checks-");
const fixture = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as Record<
  string,
  unknown
>;
const configPath = join(root, ".ralph", "config.json");
const configWith = (requiredChecks: string[]): string => JSON.stringify({ ...fixture, repo: REPO, requiredChecks }, null, 2);

const git = (...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: root,
    encoding: "utf8",
    env: fixtureGitEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
const pointAt = (branch: string, from: string): void => {
  git("update-ref", `refs/remotes/origin/${branch}`, `refs/remotes/origin/${from}`);
};
const commitAs = (branch: string, config: string): void => {
  writeFileSync(configPath, config);
  git("add", "-A");
  git("commit", "-q", "-m", branch);
  git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
};

beforeAll(() => {
  mkdirSync(join(root, ".ralph"), { recursive: true });
  git("init", "-q");
  commitAs("main", configWith(["test"]));
  commitAs("pipeline", configWith(["buildkite/acme-base"]));
  commitAs("empty", configWith([]));
  commitAs("malformed", '{ "nope": ');
  // The checkout's own config names a third list, so an answer says which of
  // the base, the startup list and the checkout it came from.
  writeFileSync(configPath, configWith(["buildkite/acme-checkout"]));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The lines written to one console stream from here on. */
const linesOf = (stream: "error" | "log"): string[] => {
  const lines: string[] = [];
  vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
  return lines;
};

/** The project's environment, with a base branch and a startup list when the case has them. */
const envWith = (over: { base?: string; startup?: string } = {}): NodeJS.ProcessEnv => ({
  RALPH_PROJECT: root,
  RALPH_PROJECT_REPO: REPO,
  ...(over.base === undefined ? {} : { RALPH_BASE_BRANCH: over.base }),
  ...(over.startup === undefined ? {} : { RALPH_REQUIRED_CHECKS: over.startup }),
});

/** `acquire` on a host whose one pending check is pull request #7's `test`. */
async function leaseOutcome(env: NodeJS.ProcessEnv): Promise<string> {
  const dir = scratchDir("ralph-required-lease-");
  const prs = [{ number: 7, statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS" }] }];
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    [
      "#!/bin/sh",
      'case "$*" in',
      `  "pr list"*) echo '${JSON.stringify(prs)}' ;;`,
      `  *"/status?"*) echo '{"statuses":[]}' ;;`,
      `  *) echo '{"check_runs":[]}' ;;`,
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(gh, 0o755);
  // `readCi` spawns gh with this process's environment, not the one `main` is given.
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH ?? ""}`);
  const request = join(dir, "request.json");
  writeFileSync(
    request,
    JSON.stringify({
      ticket: 608,
      command: "bun run build at origin/main",
      criterion: "the build time is recorded",
      whyNotCi: "no CI job prints the build time",
      fenceEvidence: "the fence listed a running suite",
    }),
  );
  const out = linesOf("log");
  const code = await leaseMain(["acquire", "--ticket", "608", "--claimed", "608", "--request", request], {
    ...env,
    // Not a git worktree, so the store is a file of this case's own.
    RALPH_STATE_ROOT: dir,
    RALPH_RUN_ID: "acme-run",
    RALPH_LOOP_NAME: "acme",
    RALPH_SUPERVISOR_PID: String(process.pid),
    RALPH_HOST_LEASE_DRAIN_SECONDS: "1",
    RALPH_HOST_LEASE_POLL_SECONDS: "1",
    RALPH_HOST_LEASE_IDLE_READS: "1",
  });
  expect(code).toBe(0);
  return (JSON.parse(out.at(-1)!) as { outcome: string }).outcome;
}

/** The run the Actions reader opens for a pull request with two red checks, `lint` listed first. */
function actionsRunRead(env: NodeJS.ProcessEnv): number {
  const red = (name: string, run: number) => ({
    __typename: "CheckRun",
    name,
    status: "COMPLETED",
    conclusion: "FAILURE",
    detailsUrl: `https://github.com/${REPO}/actions/runs/${run}/job/${run}0`,
  });
  const gh: Gh = (args) => {
    const id = /\/actions\/runs\/(\d+)$/.exec(args.at(-1) ?? "")?.[1];
    const body =
      args[0] === "pr"
        ? { statusCheckRollup: [red("lint", 11), red("test", 22)], headRefOid: "abc" }
        : id === undefined
          ? { jobs: [], total_count: 0 }
          : { id: Number(id), status: "completed", conclusion: "failure" };
    return ghOk(JSON.stringify(body));
  };
  const { json } = readActionsLog(parseArgs(["--pr", "7"]) as Options, env, gh);
  return (json as { run: { id: number } }).run.id;
}

async function routedTo(env: NodeJS.ProcessEnv): Promise<string[]> {
  const read: string[] = [];
  const reader = (name: string) => () => {
    read.push(name);
    return 0;
  };
  await ciLogMain(["123"], env, { actions: reader("actions"), buildkite: async () => reader("buildkite")() });
  return read;
}

interface Reader {
  name: string;
  /** What its stderr line starts with. */
  prefix: string;
  read: (env: NodeJS.ProcessEnv) => unknown;
  /** A branch whose list gives `answer`, that list as a startup list, and a startup list that does not. */
  base: string;
  wanted: string;
  other: string;
  answer: unknown;
}

const onTest = { base: "main", wanted: "test", other: "buildkite/acme-startup" };

const READERS: Reader[] = [
  { name: "the host lease", prefix: "host-lease", read: leaseOutcome, ...onTest, answer: "drain-timeout" },
  {
    name: "the Buildkite log reader",
    prefix: "ci-log",
    read: configuredPipeline,
    base: "pipeline",
    wanted: "buildkite/acme-base",
    other: "buildkite/acme-startup",
    answer: "acme-base",
  },
  { name: "the Actions log reader", prefix: "ci-log", read: actionsRunRead, ...onTest, other: "lint", answer: 22 },
  { name: "the log router", prefix: "ci-log", read: routedTo, ...onTest, answer: ["actions"] },
  {
    name: "the ci-doctor's scan",
    prefix: "ci-doctor",
    read: async (env) => (await scanOnce(join(scratchDir("ralph-required-scan-"), "ci-health.json"), root, env, fakeActions([]).gh)).ok,
    ...onTest,
    answer: true,
  },
  {
    name: "the ci-doctor's scan command",
    prefix: "ci-doctor/scan",
    read: (env) => {
      linesOf("log");
      return scanMain([], env, fakeActions([]).gh);
    },
    ...onTest,
    answer: 0,
  },
  {
    name: "the ci-doctor's retry",
    prefix: "ci-doctor",
    // No Buildkite token here, so only an Actions project gets a retry.
    read: (env) => retryDepsFrom(root, env)?.retryPath?.("", "", 1, "99"),
    ...onTest,
    answer: `repos/${REPO}/actions/jobs/99/rerun`,
  },
];

describe("each reader of the required checks (#608)", () => {
  it.each(READERS)("$name uses the base's list over the startup one", async ({ read, base, other, answer }) => {
    linesOf("error");
    expect(await read(envWith({ base, startup: other }))).toEqual(answer);
  });

  it.each(READERS)("$name keeps the startup list, with one line, when the base is unreadable", async (reader) => {
    // Its own ref: the module says a line once per root and ref.
    const branch = `malformed-${READERS.indexOf(reader)}`;
    pointAt(branch, "malformed");
    const errors = linesOf("error");
    expect(await reader.read(envWith({ base: branch, startup: reader.wanted }))).toEqual(reader.answer);
    // The lease also logs its queue and its drain, under the same prefix.
    const said = reader.read === leaseOutcome ? errors.filter((line) => line.includes("requiredChecks")) : errors;
    expect(said).toHaveLength(1);
    expect(said[0]!.startsWith(`${reader.prefix}: cannot read requiredChecks at origin/${branch} (`)).toBe(true);
    expect(said[0]).toContain("using the loop's startup list");
    expect(said[0]).not.toContain("\n");
  });

  // What the two cases above rest on: the answer names the list it came from.
  it.each(READERS)("$name answers otherwise from another list", async ({ read, other, answer }) => {
    linesOf("error");
    expect(await read(envWith({ startup: other }))).not.toEqual(answer);
    expect(await read(envWith())).not.toEqual(answer);
  });
});

describe("requiredFromBase (#608)", () => {
  it("uses the checkout's own config, silently, for a run by hand", () => {
    const errors = linesOf("error");
    expect(requiredFromBase({ RALPH_PROJECT: root }, root, "ci-log")).toEqual(["buildkite/acme-checkout"]);
    expect(configuredPipeline({ RALPH_PROJECT: root })).toBe("acme-checkout");
    expect(errors).toEqual([]);
  });

  it("uses the checkout's own config, with one line, when the base is unreadable and there is no startup list", () => {
    const errors = linesOf("error");
    // A ref that does not exist: the branch was never fetched.
    expect(requiredFromBase(envWith({ base: "never-fetched" }), root, "ci-log")).toEqual(["buildkite/acme-checkout"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^ci-log: cannot read requiredChecks at origin\/never-fetched .*using the project's own config$/);
  });

  it("uses an empty list at the base as it is", () => {
    linesOf("error");
    const env = envWith({ base: "empty", startup: "test" });
    expect(requiredFromBase(env, root, "ci-log")).toEqual([]);
    expect(projectCi(root, env).required).toEqual([]);
  });

  it("says so when a loop that started with no required checks finds some at the base", () => {
    const errors = linesOf("error");
    pointAt("grown", "main");
    expect(requiredFromBase(envWith({ base: "grown", startup: "" }), root, "ci-log")).toEqual(["test"]);
    expect(errors).toEqual(["ci-log: requiredChecks at origin/grown is [test]; the loop started with []; using the base's list"]);
    // A run by hand started with no list at all, so nothing changed under it.
    pointAt("by-hand", "main");
    expect(requiredFromBase(envWith({ base: "by-hand" }), root, "ci-log")).toEqual(["test"]);
    expect(errors).toHaveLength(1);
  });

  it("says a failure once, and again when it comes back after a good read", () => {
    const errors = linesOf("error");
    const read = (): string[] => requiredFromBase(envWith({ base: "flapping", startup: "test" }), root, "ci-log");
    pointAt("flapping", "malformed");
    read();
    read();
    expect(errors).toHaveLength(1);
    pointAt("flapping", "main");
    expect(read()).toEqual(["test"]);
    expect(errors).toHaveLength(1);
    pointAt("flapping", "malformed");
    read();
    expect(errors).toHaveLength(2);
    expect(errors[1]).toBe(errors[0]);
  });
});

describe("retryWiring (#608)", () => {
  it("keeps its wiring while the list stands, and wires the new CI once the base changes it", () => {
    linesOf("error");
    const main = git("rev-parse", "refs/remotes/origin/main").trim();
    try {
      pointAt("main", "pipeline");
      const wiring = retryWiring(root, {
        ...envWith({ base: "main", startup: "buildkite/acme-base" }),
        RALPH_BUILDKITE_READ_TOKEN: "acme-read-token",
        RALPH_BUILDKITE_RETRY_TOKEN: "acme-retry-token",
      });
      const buildkite = wiring();
      expect(buildkite).toMatchObject({ pipeline: "acme-base" });
      expect(buildkite!.retryPath).toBeUndefined();
      expect(wiring()).toBe(buildkite);

      git("update-ref", "refs/remotes/origin/main", main);
      const actions = wiring();
      expect(actions).not.toBe(buildkite);
      expect(actions!.pipeline).toBe(REPO);
      expect(actions!.retryPath!("", "", 1, "99")).toBe(`repos/${REPO}/actions/jobs/99/rerun`);
      expect(wiring()).toBe(actions);
    } finally {
      git("update-ref", "refs/remotes/origin/main", main);
    }
  });

  it("is asked again by the doctor's gate on each poll", () => {
    linesOf("error");
    pointAt("polled", "pipeline");
    for (const name of ["RALPH_BUILDKITE_READ_TOKEN", "RALPH_BUILDKITE_RETRY_TOKEN", "RALPH_BUILDKITE_PIPELINE"]) vi.stubEnv(name, undefined);
    for (const [name, value] of Object.entries(envWith({ base: "polled", startup: "buildkite/acme-base" }))) vi.stubEnv(name, value);
    const gate = doctorDeps(root, "acme");
    // No Buildkite token, so there is a retry only once the base names an Actions check.
    expect(gate.retry).toBeUndefined();
    pointAt("polled", "main");
    expect(gate.retry).toBeTypeOf("function");
  });
});
