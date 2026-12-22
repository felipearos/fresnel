// @vitest-environment node
/**
 * The journal publisher, against real git: a temp bare repository is the
 * harness origin, a clone of it is RALPH_HOME, and a fake project holds the
 * draft. Nothing here touches the network, the real remote, or $HOME — every
 * path the publisher would default under ~/.ralph is overridden.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { findEntry, type LearningEntry } from "./learnings";
import { harnessChangeRefusal } from "../review/findings";
import { commitSubject, publishJournal, publishKeptDrafts, signEntry, validateDraft, type PublishOptions } from "./publish-journal";
import { fixtureGitEnv, stripGitLocationEnv } from "../test-support/test-git-env";
import { cleanupFixtures, scratchProject } from "../dashboard/fixtures";
import { subprocessSuite } from "../test-support/test-timeouts";

// The scratch projects this file registers with the fixtures; nothing drains
// them unless the suite says so (#271).
afterAll(cleanupFixtures);

subprocessSuite("publishes journals through bun, git and flock");

// A pre-push hook runs with `GIT_DIR` pointing at the outer checkout; the
// publisher reads process.env directly, so strip it before anything is built.
stripGitLocationEnv();

const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim();
const CLI = join(dirname(__dirname), "records/publish-journal.ts");

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

const GIT_ENV: NodeJS.ProcessEnv = fixtureGitEnv({
  GIT_AUTHOR_NAME: "Journal Test",
  GIT_AUTHOR_EMAIL: "journal@example.invalid",
  GIT_COMMITTER_NAME: "Journal Test",
  GIT_COMMITTER_EMAIL: "journal@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
});
// The publisher's own git calls read identity from the environment too.
Object.assign(process.env, {
  GIT_AUTHOR_NAME: GIT_ENV.GIT_AUTHOR_NAME,
  GIT_AUTHOR_EMAIL: GIT_ENV.GIT_AUTHOR_EMAIL,
  GIT_COMMITTER_NAME: GIT_ENV.GIT_COMMITTER_NAME,
  GIT_COMMITTER_EMAIL: GIT_ENV.GIT_COMMITTER_EMAIL,
});
// The loop name is checked against the project's roster. This suite runs from
// the harness checkout, which is no project, so it names loggd's.
process.env.RALPH_PROJECT = scratchProject("publish-journal");

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: GIT_ENV });

const LOGGD_CONFIG = {
  repo: "felipearos/loggd",
  owner: "felipearosr",
  baseBranch: "main",
  displayName: "Loggd",
  secrets: { runner: "none", withhold: [] },
  refuseFiles: [".env.local"],
  envCheck: [],
  requiredChecks: ["buildkite/loggd", "Vercel"],
  gates: { test: "bun run test" },
  promptFragment: ".ralph/prompt.md",
  coderFragment: ".ralph/coder.md",
  plan: ".ralph/plan.md",
  journal: { dir: "journal/loggd" },
  loops: ["ralph", "rafa", "remo", "rulo"],
};

interface World {
  root: string;
  origin: string;
  home: string;
  project: string;
  worktree: string;
  lock: string;
  draft: (issue?: string, body?: string, session?: string) => string;
  options: (draft: string, extra?: Partial<PublishOptions>) => PublishOptions;
  /** Push an unrelated commit to origin/main from a second clone. */
  landElsewhere: (label: string) => void;
  originFiles: () => string[];
}

function world(): World {
  // The in-process publisher reads process.env at call time; strip the hook's
  // git variables again here so it can never be pointed at the outer checkout.
  stripGitLocationEnv();
  const root = mkdtempSync(join(tmpdir(), "ralph-publish-journal-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", origin], { env: GIT_ENV });
  const home = join(root, "home");
  execFileSync("git", ["clone", "--quiet", origin, home], { env: GIT_ENV, stdio: "ignore" });
  git(home, "checkout", "--quiet", "-B", "main");
  writeFileSync(join(home, "README.md"), "harness\n");
  git(home, "add", "README.md");
  git(home, "commit", "--quiet", "-m", "init");
  git(home, "push", "--quiet", "origin", "main");

  const other = join(root, "other");
  execFileSync("git", ["clone", "--quiet", origin, other], { env: GIT_ENV, stdio: "ignore" });

  const project = join(root, "project");
  mkdirSync(join(project, ".ralph", "logs"), { recursive: true });
  writeFileSync(join(project, ".ralph", "config.json"), JSON.stringify(LOGGD_CONFIG, null, 2));

  const worktree = join(root, "state", "journal-wt");
  const lock = join(root, "state", "journal.lock");
  let n = 0;
  return {
    root,
    origin,
    home,
    project,
    worktree,
    lock,
    draft: (issue = "849", body = "# Remo #849\n\n**Outcome: merged.**\n", session = "b6542345-b66") => {
      n += 1;
      const path = join(project, ".ralph", "logs", `journal-draft-20260913T22000${n % 10}Z-${issue}-${session}.md`);
      writeFileSync(path, body);
      return path;
    },
    options: (draft, extra = {}) => ({
      draft,
      issue: "849",
      loop: "remo",
      project,
      displayName: "Loggd",
      journalDir: "journal/loggd",
      home,
      worktree,
      ...extra,
    }),
    landElsewhere: (label) => {
      git(other, "pull", "--quiet", "--rebase", "origin", "main");
      writeFileSync(join(other, `${label}.txt`), `${label}\n`);
      git(other, "add", `${label}.txt`);
      git(other, "commit", "--quiet", "-m", label);
      git(other, "push", "--quiet", "origin", "HEAD:main");
    },
    originFiles: () =>
      execFileSync("git", ["--git-dir", origin, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" })
        .split("\n")
        .filter(Boolean),
  };
}

const originLog = (w: World): string[] =>
  execFileSync("git", ["--git-dir", w.origin, "log", "--format=%s", "main"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

describe("publishing a journal entry into the harness repository", () => {
  it("commits exactly the entry to origin/main, deletes the draft, and leaves the project alone", () => {
    const w = world();
    const draft = w.draft();
    const before = readFileSync(join(w.project, ".ralph", "config.json"), "utf8");

    const result = publishJournal(w.options(draft));

    expect(result).toMatchObject({ path: "journal/loggd/20260913T220001Z-849-b6542345-b66.md", attempts: 1 });
    expect(originLog(w)[0]).toBe("chore(remo): journal loggd #849");
    expect(w.originFiles()).toContain("journal/loggd/20260913T220001Z-849-b6542345-b66.md");
    const shown = execFileSync("git", ["--git-dir", w.origin, "show", `main:${result.path}`], { encoding: "utf8" });
    // Signed with the loop under the heading: the observer counts only signed entries.
    expect(shown).toBe("# Remo #849\n\nLoop: **remo**\n\n**Outcome: merged.**\n");
    expect(execFileSync("git", ["--git-dir", w.origin, "rev-parse", "main"], { encoding: "utf8" }).trim()).toBe(result.sha);
    const touched = execFileSync("git", ["--git-dir", w.origin, "show", "--name-only", "--format=", "main"], {
      encoding: "utf8",
    }).trim();
    expect(touched).toBe(result.path);
    expect(existsSync(draft)).toBe(false);
    expect(readFileSync(join(w.project, ".ralph", "config.json"), "utf8")).toBe(before);
    // The harness checkout itself is not moved either.
    expect(git(w.home, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
  });

  it("names none-issue entries as such", () => {
    expect(commitSubject("ralph", "Loggd", "none")).toBe("chore(ralph): journal loggd #none");
    const w = world();
    const result = publishJournal(w.options(w.draft("none"), { issue: "none", loop: "ralph" }));
    expect(result.path).toMatch(/-none-b6542345-b66\.md$/);
    expect(originLog(w)[0]).toBe("chore(ralph): journal loggd #none");
  });

  it("retries a push rejected because another writer landed first", () => {
    const w = world();
    const draft = w.draft();
    const result = publishJournal(
      w.options(draft, { beforePush: (attempt) => (attempt === 1 ? w.landElsewhere("raced") : undefined) }),
    );
    expect(result.attempts).toBe(2);
    expect(w.originFiles()).toEqual(expect.arrayContaining(["raced.txt", result.path]));
    expect(originLog(w)[0]).toBe("chore(remo): journal loggd #849");
    expect(existsSync(draft)).toBe(false);
  });

  it("gives up after five rejected pushes and keeps the draft", () => {
    const w = world();
    const draft = w.draft();
    let pushes = 0;
    expect(() =>
      publishJournal(
        w.options(draft, {
          beforePush: (attempt) => {
            pushes = attempt;
            w.landElsewhere(`raced-${attempt}`);
          },
        }),
      ),
    ).toThrow(/rejected 5 times; the draft is kept/);
    expect(pushes).toBe(5);
    expect(existsSync(draft)).toBe(true);
    expect(w.originFiles().some((file) => file.startsWith("journal/"))).toBe(false);
  });

  it("treats identical content already on origin/main as published", () => {
    const w = world();
    const first = w.draft("849", "# same\n", "sess-1");
    const published = publishJournal(w.options(first));
    // The same draft again — e.g. a publisher killed after its push landed.
    const again = join(w.project, ".ralph", "logs", `journal-draft-${published.path.split("/").pop()}`);
    writeFileSync(again, "# same\n");
    const result = publishJournal(w.options(again));
    expect(result.alreadyPublished).toBe(true);
    expect(existsSync(again)).toBe(false);
    expect(originLog(w).filter((subject) => subject.startsWith("chore("))).toHaveLength(1);

    writeFileSync(again, "# different\n");
    expect(() => publishJournal(w.options(again))).toThrow(/different content/);
    expect(existsSync(again)).toBe(true);
  });

  it("treats the same draft published unsigned by an older publisher as published", () => {
    const w = world();
    const draft = w.draft("849", "# old\n", "sess-old");
    const entry = `journal/loggd/${draft.split("/").pop()!.replace(/^journal-draft-/, "")}`;
    // What a publisher from before signing pushed: the draft byte for byte.
    git(w.home, "pull", "--quiet", "--rebase", "origin", "main");
    mkdirSync(join(w.home, "journal", "loggd"), { recursive: true });
    writeFileSync(join(w.home, entry), "# old\n");
    git(w.home, "add", entry);
    git(w.home, "commit", "--quiet", "-m", "chore(remo): journal loggd #849");
    git(w.home, "push", "--quiet", "origin", "main");
    const result = publishJournal(w.options(draft));
    expect(result.alreadyPublished).toBe(true);
    expect(existsSync(draft)).toBe(false);
  });

  it("re-creates a publishing worktree whose directory vanished", () => {
    const w = world();
    publishJournal(w.options(w.draft("849", "# one\n", "sess-a")));
    rmSync(w.worktree, { recursive: true, force: true });
    const result = publishJournal(w.options(w.draft("849", "# two\n", "sess-b")));
    expect(w.originFiles()).toContain(result.path);
  });
});

describe("signing an entry with its loop", () => {
  it("adds the signature under the first heading", () => {
    expect(signEntry("# #849 title\n\n**Outcome:** merged\n", "rulo")).toBe("# #849 title\n\nLoop: **rulo**\n\n**Outcome:** merged\n");
    expect(signEntry("# #849 title\n**Outcome:** merged\n", "rulo")).toBe("# #849 title\n\nLoop: **rulo**\n\n**Outcome:** merged\n");
    expect(signEntry("# #849 title", "rulo")).toBe("# #849 title\n\nLoop: **rulo**\n");
  });

  it("puts it first when the entry has no heading", () => {
    expect(signEntry("**Outcome:** merged\n", "rulo")).toBe("Loop: **rulo**\n\n**Outcome:** merged\n");
  });

  it("leaves an entry the agent already signed exactly as written", () => {
    const signed = "# #858 x\n\n**Outcome: merged.** Loop: **remo** (worktree `remo-loop`).\n";
    expect(signEntry(signed, "rulo")).toBe(signed);
  });
});

describe("what the publisher refuses", () => {
  it("refuses a draft outside the project's .ralph/logs", () => {
    const w = world();
    const outside = join(w.project, "journal-draft-20260913T220000Z-849-abc.md");
    writeFileSync(outside, "# x\n");
    expect(() => validateDraft({ draft: outside, issue: "849", project: w.project })).toThrow(/directly inside/);
    const nested = join(w.project, ".ralph", "logs", "sub");
    mkdirSync(nested);
    writeFileSync(join(nested, "journal-draft-20260913T220000Z-849-abc.md"), "# x\n");
    expect(() =>
      validateDraft({ draft: join(nested, "journal-draft-20260913T220000Z-849-abc.md"), issue: "849", project: w.project }),
    ).toThrow(/directly inside/);
  });

  it.each([
    "entry.md",
    "journal-draft-2026-09-13-849-abc.md",
    "journal-draft-20260913T220000Z-abc-abc.md",
    "journal-draft-20260913T220000Z-849-a_b.md",
  ])("refuses a draft named %s", (name) => {
    const w = world();
    const path = join(w.project, ".ralph", "logs", name);
    writeFileSync(path, "# x\n");
    expect(() => validateDraft({ draft: path, issue: "849", project: w.project })).toThrow(/must be named/);
  });

  it("refuses an empty draft, and an --issue that disagrees with the name", () => {
    const w = world();
    const empty = w.draft("849", "");
    expect(() => validateDraft({ draft: empty, issue: "849", project: w.project })).toThrow(/missing or empty/);
    const draft = w.draft("849", "# x\n", "other");
    expect(() => validateDraft({ draft, issue: "850", project: w.project })).toThrow(/does not match/);
  });

  it("refuses a loop name no claim fence reads", () => {
    const w = world();
    expect(() => publishJournal(w.options(w.draft(), { loop: "nova" }))).toThrow(/RALPH_LOOP_NAME/);
  });
});

const cliEnv = (w: World): NodeJS.ProcessEnv => ({
  ...GIT_ENV,
  RALPH_PROJECT: w.project,
  RALPH_LOOP_NAME: "rafa",
  RALPH_JOURNAL_HOME: w.home,
  RALPH_JOURNAL_WORKTREE: w.worktree,
  RALPH_JOURNAL_LOCK: w.lock,
  RALPH_JOURNAL_DIR: "",
  RALPH_PROJECT_DISPLAY_NAME: "",
  RALPH_JOURNAL_LOCKED: "",
});

const runCli = (w: World, draft: string, issue = "849", env: NodeJS.ProcessEnv = {}) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((resolvePromise) => {
    const child = spawn(BUN, [CLI, "--draft", draft, "--issue", issue], { env: { ...cliEnv(w), ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolvePromise({ status: code ?? -1, stdout, stderr }));
  });

describe("the CLI", () => {
  it("reads journal.dir and displayName from the project config", async () => {
    const w = world();
    const run = await runCli(w, w.draft());
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/journal published: journal\/loggd\/.*-849-.*\.md at [0-9a-f]{40}/);
    expect(originLog(w)[0]).toBe("chore(rafa): journal loggd #849");
  });

  it("serialises two concurrent publishers behind the lock, and both land", async () => {
    const w = world();
    const one = w.draft("849", "# one\n", "sess-one");
    const two = w.draft("850", "# two\n", "sess-two");
    const [first, second] = await Promise.all([runCli(w, one, "849"), runCli(w, two, "850")]);
    expect([first.status, second.status, first.stderr, second.stderr]).toEqual([0, 0, "", ""]);
    const journals = w.originFiles().filter((file) => file.startsWith("journal/loggd/"));
    expect(journals).toHaveLength(2);
    // Serialised, not raced: neither needed a retry.
    expect(first.stdout + second.stdout).not.toContain("attempt");
    expect(existsSync(one) || existsSync(two)).toBe(false);
  }, 30_000);

  it("fails with the draft kept when the lock stays held", () => {
    const w = world();
    const draft = w.draft();
    mkdirSync(join(w.root, "state"), { recursive: true });
    const holder = spawn("flock", [w.lock, "sleep", "5"]);
    try {
      execFileSync("sleep", ["0.3"]);
      const run = spawnSync(BUN, [CLI, "--draft", draft, "--issue", "849"], {
        env: { ...cliEnv(w), RALPH_JOURNAL_LOCK_SECONDS: "1" },
        encoding: "utf8",
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("stayed locked");
      expect(existsSync(draft)).toBe(true);
    } finally {
      holder.kill();
    }
  });
});

describe("the drafts an earlier publish left (#779)", () => {
  /** A draft from an earlier run: written long before any publisher now waiting. */
  const kept = (w: World, stamp: string, body: string): string => {
    const path = join(w.project, ".ralph", "logs", `journal-draft-${stamp}-700-old.md`);
    writeFileSync(path, body);
    const then = new Date(Date.now() - 3_600_000);
    utimesSync(path, then, then);
    return path;
  };

  it("publishes a kept draft after the new entry, under its own name", async () => {
    const w = world();
    const old = kept(w, "20260901T000000Z", "# old\n");
    const draft = w.draft();
    const run = await runCli(w, draft);
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split("\n")).toHaveLength(1);
    expect(run.stderr).toMatch(/kept draft published: journal\/loggd\/20260901T000000Z-700-old\.md/);
    expect(w.originFiles()).toEqual(
      expect.arrayContaining(["journal/loggd/20260901T000000Z-700-old.md", "journal/loggd/20260913T220001Z-849-b6542345-b66.md"]),
    );
    expect(originLog(w).slice(0, 2)).toEqual(["chore(rafa): journal loggd #700", "chore(rafa): journal loggd #849"]);
    expect([existsSync(old), existsSync(draft)]).toEqual([false, false]);
  });

  it("removes a kept draft that is already on the journal, without a second commit", async () => {
    const w = world();
    const old = kept(w, "20260901T000000Z", "# old\n");
    publishJournal(w.options(old, { issue: "700", loop: "rafa" }));
    kept(w, "20260901T000000Z", "# old\n");
    const run = await runCli(w, w.draft());
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("kept draft was already published");
    expect(existsSync(old)).toBe(false);
    expect(originLog(w).filter((subject) => subject.endsWith("#700"))).toHaveLength(1);
  });

  it("reports an empty one, leaves it, and still exits 0", async () => {
    const w = world();
    const empty = kept(w, "20260901T000000Z", "");
    const run = await runCli(w, w.draft());
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`kept draft not published: ${empty}: the draft is missing or empty`);
    expect(existsSync(empty)).toBe(true);
  });

  /** What `publishKeptDrafts` reported; no time budget unless given, so a loaded host changes nothing. */
  const publishKept = (w: World, budgetMs = Infinity): string[] => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      publishKeptDrafts(w.options(w.draft()), budgetMs);
      return said.mock.calls.map((call) => String(call[0]));
    } finally {
      said.mockRestore();
    }
  };

  it("publishes the drafts behind one that is refused every time", () => {
    const w = world();
    const changed = kept(w, "20260901T000000Z", "# first\n");
    publishJournal(w.options(changed, { issue: "700" }));
    kept(w, "20260901T000000Z", "# not what was published\n");
    const named = kept(w, "20260902T000000Z", "# names a client\n");
    const good = kept(w, "20260903T000000Z", "# good\n");
    // The name guard's shape: a pre-push hook that judges what is pushed.
    const hook = join(w.home, ".git", "hooks", "pre-push");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\n! git show HEAD | grep -q 'names a client'\n", { mode: 0o755 });
    const said = publishKept(w);
    expect(said).toHaveLength(3);
    expect(said[0]).toMatch(/not published: .*20260901T000000Z.*different content/);
    expect(said[1]).toMatch(/not published: .*20260902T000000Z.*rejected/);
    expect(said[2]).toMatch(/published: .*20260903T000000Z/);
    expect([changed, named, good].map((path) => existsSync(path))).toEqual([true, true, false]);
  });

  it("publishes the oldest three per run, and starts none once the time is up", () => {
    const w = world();
    const drafts = [1, 2, 3, 4].map((day) => kept(w, `2026090${day}T000000Z`, `# ${day}\n`));
    expect(publishKept(w, 0)).toEqual([]);
    expect(drafts.map((path) => existsSync(path))).toEqual([true, true, true, true]);
    expect(publishKept(w)).toHaveLength(3);
    expect(drafts.map((path) => existsSync(path))).toEqual([false, false, false, true]);
  });

  it("leaves a draft another publisher may be waiting with", async () => {
    const w = world();
    const waiting = join(w.project, ".ralph", "logs", "journal-draft-20260901T000000Z-700-now.md");
    writeFileSync(waiting, "# mine\n");
    const run = await runCli(w, w.draft());
    expect([run.status, run.stderr]).toEqual([0, ""]);
    expect(existsSync(waiting)).toBe(true);
  });
});

describe("a git lock file left by a killed publish (#779)", () => {
  const ownGitDir = (w: World): string => git(w.worktree, "rev-parse", "--absolute-git-dir").trim();

  it("removes a stale index.lock from the journal worktree, and from nowhere else", async () => {
    const w = world();
    publishJournal(w.options(w.draft("849", "# one\n", "one")));
    git(w.project, "init", "--quiet");
    const dead = join(ownGitDir(w), "index.lock");
    const others = [join(w.home, ".git", "index.lock"), join(w.project, ".git", "index.lock")];
    for (const path of [dead, ...others]) writeFileSync(path, "");
    const run = await runCli(w, w.draft("849", "# two\n", "two"));
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`removed ${dead}`);
    expect(existsSync(dead)).toBe(false);
    expect(others.map((path) => existsSync(path))).toEqual([true, true]);
  });

  it("removes nothing when the machine-wide lock is not held, whatever the environment says", async () => {
    const w = world();
    publishJournal(w.options(w.draft("849", "# one\n", "one")));
    const live = join(ownGitDir(w), "index.lock");
    writeFileSync(live, "");
    const run = await runCli(w, w.draft("849", "# two\n", "two"), "849", { RALPH_JOURNAL_LOCKED: "1" });
    expect(run.status).toBe(1);
    expect(existsSync(live)).toBe(true);
  });

  it.each(["main", "linked"])("removes nothing when the publishing worktree is the harness checkout itself (%s)", async (kind) => {
    const w = world();
    const linked = join(w.root, "linked");
    if (kind === "linked") git(w.home, "worktree", "add", "--quiet", "--detach", linked);
    const harness = kind === "linked" ? linked : w.home;
    const live = join(git(harness, "rev-parse", "--absolute-git-dir").trim(), "index.lock");
    writeFileSync(live, "");
    const run = await runCli(w, w.draft(), "849", { RALPH_JOURNAL_HOME: harness, RALPH_JOURNAL_WORKTREE: harness });
    expect(run.status).toBe(1);
    expect(existsSync(live)).toBe(true);
  });

  it("waits while a git child of a killed publisher still runs", async () => {
    const w = world();
    // `git commit` holds the real index.lock while its pre-commit hook runs. The
    // hook names the publisher (git's grandparent, over `timeout`) and holds on until it is released.
    const publisher = join(w.root, "publisher");
    const release = join(w.root, "release");
    const hook = join(w.home, ".git", "hooks", "pre-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      `#!/bin/sh\nps -o ppid= -p $(ps -o ppid= -p $PPID) > "${publisher}.tmp" && mv "${publisher}.tmp" "${publisher}"\nwhile [ ! -e "${release}" ] && [ -d "${w.root}" ]; do sleep 0.1; done\n`,
      { mode: 0o755 },
    );
    const first = w.draft("849", "# one\n", "one");
    const second = w.draft("849", "# two\n", "two");
    const killed = runCli(w, first);
    try {
      await vi.waitUntil(() => existsSync(publisher), { timeout: 20_000, interval: 50 });
      process.kill(Number(readFileSync(publisher, "utf8").trim()), "SIGKILL");
      expect((await killed).status).not.toBe(0);

      const live = join(ownGitDir(w), "index.lock");
      expect(existsSync(live)).toBe(true);
      const early = await runCli(w, second, "849", { RALPH_JOURNAL_LOCK_SECONDS: "1" });
      expect(early.status).toBe(1);
      expect(early.stderr).toContain("stayed locked");
      expect(existsSync(live)).toBe(true);
    } finally {
      writeFileSync(release, "");
    }
    const late = await runCli(w, second);
    expect(late.status).toBe(0);
    expect(existsSync(second)).toBe(false);
  });
});

describe("harnessChangeRefusal (#815)", () => {
  const entry = (change: string | null, fix = "no issue yet."): LearningEntry => {
    const text = [
      "### A learning (2026-11-17)",
      "<!-- learning: a-learning -->",
      "- **Seen:** pr-wait.ts timed out on ralph.sh's watch",
      "- **Workaround:** waited by hand",
      `- **Fix:** ${fix}`,
      ...(change === null ? [] : [`- **Change:** ${change}`]),
    ].join("\n");
    return findEntry(`# Learnings\n\n## Open\n\n${text}\n`, "a-learning") as LearningEntry;
  };
  const repos = { projectRepo: "felipearos/loggd", harnessRepo: "felipearos/ralph" };

  it.each([
    ["pr-wait.ts", "make pr-wait.ts poll the merge queue"],
    ["ci/pr-wait.ts", "make ci/pr-wait.ts poll the merge queue"],
    ["ralph.sh", "have ralph.sh retry the gate"],
    ["frontier/", "teach frontier/next-tasks.ts the new label"],
    ["$RALPH_HOME", "read $RALPH_HOME/models/models.json for the runner"],
    ["${RALPH_HOME}", "read ${RALPH_HOME}/models/models.json for the runner"],
    ["supervisor", "Supervisor's CI wait learns a queued outcome"],
  ])("refuses a project Change naming %s", (marker, change) => {
    const refusal = harnessChangeRefusal(entry(change), { scope: "project", ...repos });
    expect(refusal).toContain(marker);
    expect(refusal).toContain("felipearos/loggd");
    expect(refusal).toContain("--scope harness");
  });

  it("never refuses --scope harness", () => {
    expect(harnessChangeRefusal(entry("make pr-wait.ts poll"), { scope: "harness", ...repos })).toBeNull();
  });

  it("refuses nothing whose ticket is already filed", () => {
    const linked = entry("make pr-wait.ts poll", "https://github.com/felipearos/loggd/issues/3451");
    expect(harnessChangeRefusal(linked, { scope: "project", ...repos })).toBeNull();
  });

  it("refuses nothing without a Change line, even when other fields name the harness", () => {
    expect(harnessChangeRefusal(entry(null), { scope: "project", ...repos })).toBeNull();
  });

  it("allows a Change naming only project files, a project frontier/ directory included", () => {
    expect(harnessChangeRefusal(entry("guard apps/web/foo.ts against a null user"), { scope: "project", ...repos })).toBeNull();
    expect(harnessChangeRefusal(entry("split apps/web/frontier/map.ts"), { scope: "project", ...repos })).toBeNull();
  });

  it("allows a harness Change when the project is the harness, whatever the repo's case", () => {
    const same = { projectRepo: "FelipeAros/ralph", harnessRepo: "felipearos/ralph" };
    expect(harnessChangeRefusal(entry("make pr-wait.ts poll"), { scope: "project", ...same })).toBeNull();
  });

  it("refuses nothing when either repo is unknown", () => {
    expect(harnessChangeRefusal(entry("make pr-wait.ts poll"), { scope: "project", projectRepo: null, harnessRepo: "felipearos/ralph" })).toBeNull();
    expect(harnessChangeRefusal(entry("make pr-wait.ts poll"), { scope: "project", projectRepo: "felipearos/loggd", harnessRepo: null })).toBeNull();
  });
});
