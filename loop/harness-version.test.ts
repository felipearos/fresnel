/**
 * What the harness reading may claim (#941), against real git: an origin that
 * is a local bare repository, checkouts of it, and a fake `/proc` that names
 * the loops. Commit and reflog times are set through GIT_COMMITTER_DATE, so no
 * test waits for a clock.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import {
  fetchSeconds,
  noteTold,
  readHome,
  readLoops,
  readTold,
  repositoryOf,
  toldPath,
  type HarnessCheckout,
  type HarnessReading,
  type World,
} from "./harness-version";

subprocessSuite("git and bun");

const CLI = join(import.meta.dirname, "harness-version.ts");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** When the checkouts are cloned; every other time is counted from it. */
const T0 = Date.parse("2026-12-20T12:00:00Z");
const BTIME = T0 / 1000 - 86_400;

function host() {
  const root = realpathSync(scratchDir("ralph-harness-"));
  const proc = join(root, "proc");
  mkdirSync(proc);
  writeFileSync(join(proc, "stat"), `cpu 1 2 3\nbtime ${BTIME}\n`);
  // Settings of a user's own that would change what git prints.
  const config = join(root, "gitconfig");
  writeFileSync(config, "[user]\n\tname = t\n\temail = t@example.org\n[log]\n\tshowSignature = true\n\tdate = relative\n[color]\n\tui = always\n");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: root, XDG_STATE_HOME: join(root, "state"), GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (cwd: string, at: number, ...args: string[]): string => {
    const date = `${at / 1000} +0000`;
    const run = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const origin = join(root, "origin.git");
  const dev = join(root, "dev");
  git(root, T0, "init", "-q", "--bare", "-b", "main", origin);
  git(root, T0, "init", "-q", "-b", "main", dev);
  git(dev, T0, "remote", "add", "origin", origin);

  const commit = (at: number, subject: string, ...files: string[]): string => {
    for (const file of files) {
      mkdirSync(dirname(join(dev, file)), { recursive: true });
      writeFileSync(join(dev, file), subject);
    }
    git(dev, at, "add", "-A");
    git(dev, at, "commit", "-q", "-m", subject);
    return git(dev, at, "rev-parse", "HEAD");
  };
  /** A commit on `main` that is merged, so that a checkout can be missing it. */
  const merge = (at: number, subject: string, ...files: string[]): string => {
    const sha = commit(at, subject, ...files);
    git(dev, at, "push", "-q", "origin", "main");
    return sha;
  };
  merge(T0 - HOUR, "start", "ralph.sh", "start.sh");

  const clone = (name: string, at = T0): string => {
    git(root, at, "clone", "-q", origin, name);
    return join(root, name);
  };
  const worktree = (name: string): string => {
    mkdirSync(join(root, name));
    return join(root, name);
  };
  let pid = 100;
  /** A supervisor process; `at` null leaves its start unreadable. */
  const supervisor = (cwd: string, script: string, at: number | null, said?: (pid: number) => Record<string, string | number>): void => {
    const dir = join(proc, String(pid++));
    mkdirSync(dir);
    writeFileSync(join(dir, "cmdline"), `bash\0${script}\0${50}\0`);
    symlinkSync(cwd, join(dir, "cwd"));
    if (said !== undefined) writeFileSync(join(dir, "environ"), Object.entries(said(pid - 1)).map(([name, value]) => `${name}=${value}\0`).join(""));
    if (at === null) return;
    const fields = Array.from({ length: 30 }, () => "0");
    fields[22 - 3] = String((at / 1000 - BTIME) * 100);
    writeFileSync(join(dir, "stat"), `1 (ralph (x) sh) ${fields.join(" ")}\n`);
  };
  /** Make every fetch of a checkout run `script` where git would run upload-pack. */
  const uploadPack = (checkout: string, script: string): void => {
    const path = join(root, `upload-pack-${pid++}`);
    writeFileSync(path, script);
    git(checkout, T0, "config", "remote.origin.uploadpack", `sh ${path}`);
  };
  const world = (over: Partial<World> = {}): World => ({ env, proc, now: () => T0 + HOUR, limitMs: 60_000, ...over });
  return { root, proc, env, origin, dev, git, commit, merge, clone, worktree, supervisor, uploadPack, world };
}

const only = (reading: HarnessReading): HarnessCheckout => {
  expect(reading.checkouts).toHaveLength(1);
  return reading.checkouts[0]!;
};

describe("what is missing", () => {
  it("counts the changes outside journal/ and learnings/, newest first", async () => {
    const h = host();
    const home = h.clone("ralph");
    expect(only(await readHome(home, h.world()))).toEqual({
      path: home, state: "current", reason: null, missing: null, update: null, owed: false, own: [], loops: [],
    });
    h.merge(T0 + 1 * MINUTE, "journal only", "journal/a.md");
    h.merge(T0 + 2 * MINUTE, "learning only", "learnings/a.md");
    expect(only(await readHome(home, h.world())).state).toBe("current");

    const both = h.merge(T0 + 3 * MINUTE, "journal and code", "journal/b.md", "loop/a.ts");
    h.merge(T0 + 4 * MINUTE, "a journal folder deeper down", "docs/journal/a.md");
    const read = await readHome(home, h.world());
    expect(read).toMatchObject({ version: 1, loops: "not-asked" });
    expect(only(read)).toMatchObject({
      state: "behind", reason: null, owed: false,
      missing: {
        count: 2, oldestAt: "2026-12-20T12:03:00.000Z", oldestCommit: both, more: 0,
        subjects: ["a journal folder deeper down", "journal and code"],
      },
      update: { command: `git -C ${home} pull --ff-only` },
    });
  });

  it("takes a merge commit as one change, dated by the merge", async () => {
    const h = host();
    const home = h.clone("ralph");
    const branch = (name: string, at: number, file: string): void => {
      h.git(h.dev, at, "switch", "-q", "-c", name);
      h.commit(at, `${name} one`, file);
      h.commit(at + MINUTE, `${name} two`, `${file}.more`);
      h.git(h.dev, at, "switch", "-q", "main");
    };
    branch("code", T0 + MINUTE, "loop/a.ts");
    branch("notes", T0 + MINUTE, "journal/a.md");
    // Code lands on main meanwhile, so that the notes' second parent lacks it.
    h.merge(T0 + 10 * MINUTE, "direct", "loop/b.ts");
    h.git(h.dev, T0 + 20 * MINUTE, "merge", "-q", "--no-ff", "-m", "merge the notes", "notes");
    h.git(h.dev, T0 + 30 * MINUTE, "merge", "-q", "--no-ff", "-m", "merge the code", "code");
    h.git(h.dev, T0, "push", "-q", "origin", "main");
    expect(only(await readHome(home, h.world())).missing).toMatchObject({
      count: 2, subjects: ["merge the code", "direct"], oldestAt: "2026-12-20T12:10:00.000Z",
    });
    h.git(home, T0, "fetch", "-q");
    h.git(home, T0, "reset", "-q", "--hard", "origin/main~1");
    expect(only(await readHome(home, h.world())).missing).toMatchObject({ count: 1, oldestAt: "2026-12-20T12:30:00.000Z" });
  });

  it("gives at most 20 subjects, then how many more", async () => {
    const h = host();
    const home = h.clone("ralph");
    for (let n = 1; n <= 22; n++) h.commit(T0 + n * MINUTE, `change ${n}`, "loop/a.ts");
    h.git(h.dev, T0, "push", "-q", "origin", "main");
    const { missing } = only(await readHome(home, h.world()));
    expect(missing).toMatchObject({ count: 22, more: 2 });
    expect(missing?.subjects).toHaveLength(20);
    expect(missing?.subjects[0]).toBe("change 22");
    expect(missing?.subjects[19]).toBe("change 3");
  });

  it("says why a pull cannot work in place of the command", async () => {
    const h = host();
    const home = h.clone("ralph with a 'quote'");
    h.merge(T0 + MINUTE, "code", "loop/a.ts");
    const update = async () => only(await readHome(home, h.world())).update;
    expect(await update()).toEqual({ command: `git -C '${h.root}/ralph with a '\\''quote'\\''' pull --ff-only` });

    h.git(home, T0, "commit", "-q", "--allow-empty", "-m", "own");
    expect(await update()).toEqual({ why: expect.stringContaining("commits of its own") });
    h.git(home, T0, "reset", "-q", "--hard", "HEAD~1");

    h.git(home, T0, "switch", "-q", "--no-track", "-c", "other");
    expect(await update()).toEqual({ why: expect.stringContaining("does not track origin/main") });
    h.git(home, T0, "push", "-q", "-u", "origin", "other");
    expect(await update()).toEqual({ why: expect.stringContaining("does not track origin/main") });

    h.git(home, T0, "switch", "-q", "--detach");
    const detached = await readHome(home, h.world());
    expect(only(detached)).toMatchObject({ state: "behind", missing: { count: 1 }, update: { why: expect.stringContaining("detached") } });
  });

  it("is not turned to another repository by an inherited GIT_DIR", async () => {
    const h = host();
    const home = h.clone("ralph");
    h.merge(T0 + MINUTE, "code", "loop/a.ts");
    const env = { ...h.env, GIT_DIR: join(h.dev, ".git"), GIT_WORK_TREE: h.dev, GIT_INDEX_FILE: join(h.root, "none"), GIT_LITERAL_PATHSPECS: "1" };
    expect(only(await readHome(home, h.world({ env })))).toMatchObject({ path: home, state: "behind", missing: { count: 1 } });
  });
});

describe("a fetch that fails", () => {
  it("is unknown after two tries, also when HEAD equals the last known origin/main", async () => {
    const h = host();
    const home = h.clone("ralph");
    const loop = h.worktree("loop-a");
    h.supervisor(loop, join(home, "ralph.sh"), T0 + MINUTE);
    const tries = join(h.root, "tries");
    h.uploadPack(home, `echo x >> ${tries}\necho 'fatal: secret detail' >&2\nexit 1\n`);
    const reading = await readLoops([loop], join(home, "start.sh"), h.world());
    expect(only(reading)).toMatchObject({
      state: "unknown", reason: "origin/main could not be fetched, tried twice", missing: null, update: null, owed: false,
      loops: [{ worktree: loop, harness: "current" }],
    });
    expect(readFileSync(tries, "utf8")).toBe("x\nx\n");
    expect(only(reading)).toMatchObject({ state: "unknown", reason: "origin/main could not be fetched, tried twice" });
  });

  it("is not made when the caller asks for none, and what was fetched last is compared", async () => {
    const h = host();
    const home = h.clone("ralph");
    h.merge(T0, "missing", "loop/a.ts");
    const read = () => readHome(home, { ...h.world(), noFetch: true });
    expect(only(await read()).state).toBe("current");
    h.git(home, T0, "fetch", "-q", "origin", "main");
    expect(only(await read())).toMatchObject({ state: "behind", missing: { count: 1 } });
  });

  it("is made up for by a second one that works", async () => {
    const h = host();
    const home = h.clone("ralph");
    h.merge(T0 + MINUTE, "code", "loop/a.ts");
    const tried = join(h.root, "tried");
    h.uploadPack(home, `if [ ! -e ${tried} ]; then : > ${tried}; exit 1; fi\nexec git-upload-pack "$@"\n`);
    expect(only(await readHome(home, h.world()))).toMatchObject({ state: "behind", missing: { count: 1 } });
    expect(existsSync(tried)).toBe(true);
  });

  it("is stopped after RALPH_FETCH_TIMEOUT, and the loops are judged all the same", async () => {
    const h = host();
    const home = h.clone("ralph");
    const loop = h.worktree("loop-a");
    h.supervisor(loop, join(home, "ralph.sh"), T0 + MINUTE);
    h.uploadPack(home, "exec sleep 600\n");
    const world = h.world({ env: { ...h.env, RALPH_FETCH_TIMEOUT: "0.2" } });
    expect(only(await readLoops([loop], join(home, "start.sh"), world))).toMatchObject({
      state: "unknown", reason: "origin/main could not be fetched, tried twice", loops: [{ worktree: loop, harness: "current" }],
    });
  });

  it("reads a malformed RALPH_FETCH_TIMEOUT as the default", () => {
    expect([undefined, "", "soon", "0", "-1", "30s", "1e9"].map(fetchSeconds)).toEqual([30, 30, 30, 30, 30, 30, 30]);
    expect(fetchSeconds("2")).toBe(2);
  });

  it("ends at the limit of the whole reading when it hangs, its process stopped", async () => {
    const h = host();
    const home = h.clone("ralph");
    const loop = h.worktree("loop-a");
    h.supervisor(loop, join(home, "ralph.sh"), T0 + MINUTE);
    const pidFile = join(h.root, "pid");
    h.uploadPack(home, `echo $$ > ${pidFile}\nexec sleep 600\n`);
    // Longer than a timer can hold, which would fire at once.
    const world = h.world({ limitMs: 5_000, env: { ...h.env, RALPH_FETCH_TIMEOUT: "99999999999" } });
    const reading = await readLoops([loop], join(home, "start.sh"), world);
    expect(only(reading)).toMatchObject({
      path: home, state: "unknown", reason: "the check did not finish within 5 seconds",
      // Judged before the fetch, which used the limit up.
      loops: [{ worktree: loop, harness: "current" }],
    });
    if (existsSync(pidFile)) await gone(Number(readFileSync(pidFile, "utf8")));
  });
});

/** Until a process has ended; the test's own timeout is the bound. */
async function gone(pid: number): Promise<void> {
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("which checkout", () => {
  it("is the one each loop was started from, and two spellings of one are one", async () => {
    const h = host();
    const [one, two] = [h.clone("one"), h.clone("two")];
    symlinkSync(one, join(h.root, "alias"));
    const [a, b, c] = [h.worktree("loop-a"), h.worktree("loop-b"), h.worktree("loop-c")];
    symlinkSync(c, join(h.root, "loop-c-alias"));
    h.supervisor(a, join(one, "ralph.sh"), T0 + MINUTE);
    h.supervisor(b, "../alias/ralph.sh", T0 + MINUTE);
    h.supervisor(c, join(two, "ralph.sh"), T0 + MINUTE);
    // A test suite's copy, outside every worktree that was given.
    h.supervisor(h.worktree("scratch"), join(h.clone("three"), "ralph.sh"), T0 + MINUTE);
    const given = join(h.root, "loop-c-alias");
    const reading = await readLoops([a, b, given, join(h.root, "missing")], join(h.dev, "start.sh"), h.world());
    expect(reading.loops).toBe("found");
    expect(reading.checkouts.map(({ path, loops }) => ({ path, loops }))).toEqual([
      { path: one, loops: [{ worktree: a, harness: "current" }, { worktree: b, harness: "current" }] },
      { path: two, loops: [{ worktree: given, harness: "current" }] },
    ]);
  });

  it("leaves out a harness that is not a checkout of its own", async () => {
    const h = host();
    h.merge(T0, "an old copy in the project", "ralph/ralph.sh");
    const project = h.clone("project");
    const plain = h.worktree("plain");
    writeFileSync(join(plain, "ralph.sh"), "");
    const [a, b] = [h.worktree("loop-a"), h.worktree("loop-b")];
    h.supervisor(a, join(project, "ralph", "ralph.sh"), T0 + MINUTE);
    h.supervisor(b, join(plain, "ralph.sh"), T0 + MINUTE);
    expect(await readLoops([a, b], join(project, "start.sh"), h.world())).toEqual({ version: 1, loops: "found", checkouts: [] });
    for (const home of [join(project, "ralph"), plain, join(h.root, "missing")]) expect((await readHome(home, h.world())).checkouts).toEqual([]);
  });

  it("is the starter's when no loop is found or they cannot be read", async () => {
    const h = host();
    const home = h.clone("ralph");
    symlinkSync(home, join(h.root, "alias"));
    const loop = h.worktree("loop-a");
    const read = (proc = h.proc) => readLoops([loop], join(h.root, "alias", "start.sh"), h.world({ proc }));
    const fallback = { checkouts: [{ path: home, state: "current", loops: [] }] };
    expect(await read()).toMatchObject({ loops: "none", ...fallback });
    expect(await read(join(h.root, "no-proc"))).toMatchObject({ loops: "unreadable", ...fallback });
    // A directory cannot be read as a file: a process that is there and cannot be judged.
    mkdirSync(join(h.proc, "7", "cmdline"), { recursive: true });
    expect(await read()).toMatchObject({ loops: "unreadable", ...fallback });
    h.supervisor(loop, join(home, "ralph.sh"), T0 + MINUTE);
    expect((await read()).loops).toBe("found");
  });

  it("is not read as fine when a running loop's script is not where its command line says", async () => {
    const h = host();
    const home = h.clone("ralph");
    const loop = h.worktree("loop-a");
    // As typed in a subfolder: ralph.sh then runs in the worktree's root.
    h.supervisor(loop, "../../ralph/ralph.sh", T0 + MINUTE);
    expect(await readLoops([loop], join(home, "start.sh"), h.world())).toMatchObject({ loops: "unreadable", checkouts: [{ path: home, loops: [] }] });
  });

  it("reads the repository out of origin's URL", () => {
    for (const url of [
      "https://github.com/Example-Org/Acme.git", "https://user:token@github.com/example-org/acme/", "ssh://git@github.com:22/example-org/acme.git",
      "git@github.com:example-org/acme.git", "github.com:example-org/acme",
    ]) expect(repositoryOf(url)).toBe("example-org/acme");
    for (const url of ["/srv/example-org/acme.git", "../acme", "file:///srv/acme.git", "https://github.com/acme", "host:/srv/acme.git", ""]) {
      expect(repositoryOf(url)).toBeNull();
    }
  });
});

describe("which loops are old", () => {
  it("goes by when the checkout was pulled, not by the commits' dates", async () => {
    const h = host();
    const home = h.clone("ralph");
    const [before, after, sameSecond] = [h.worktree("before"), h.worktree("after"), h.worktree("same")];
    // Committed before either loop started, and pulled between them.
    h.merge(T0 + 1 * MINUTE, "code", "loop/a.ts");
    h.supervisor(before, join(home, "ralph.sh"), T0 + 10 * MINUTE);
    h.git(home, T0 + 20 * MINUTE, "pull", "-q", "--ff-only");
    h.supervisor(after, join(home, "ralph.sh"), T0 + 30 * MINUTE);
    // Its start reads up to a second early, since btime is whole seconds.
    h.supervisor(sameSecond, join(home, "ralph.sh"), T0 + 20 * MINUTE - 500);
    expect(only(await readLoops([before, after, sameSecond], join(home, "start.sh"), h.world()))).toMatchObject({
      state: "current",
      loops: [{ worktree: before, harness: "old" }, { worktree: after, harness: "current" }, { worktree: sameSecond, harness: "current" }],
    });
  });

  it("takes the commit a supervisor says it runs over its start, which its own update came after", async () => {
    const h = host();
    const home = h.clone("ralph");
    const [updated, stale, inherited] = [h.worktree("updated"), h.worktree("stale"), h.worktree("inherited")];
    const first = h.git(home, T0, "rev-parse", "HEAD");
    const second = h.merge(T0 + MINUTE, "code", "loop/a.ts");
    // It pulled 20 minutes after it started, and execs itself under the same pid.
    h.supervisor(updated, join(home, "ralph.sh"), T0 + 10 * MINUTE, (pid) => ({ RALPH_HARNESS_PID: pid, RALPH_HARNESS_COMMIT: second }));
    h.git(home, T0 + 20 * MINUTE, "pull", "-q", "--ff-only");
    h.supervisor(stale, join(home, "ralph.sh"), T0 + 30 * MINUTE, (pid) => ({ RALPH_HARNESS_PID: pid, RALPH_HARNESS_COMMIT: first }));
    // Another loop's word, inherited: its own start decides.
    h.supervisor(inherited, join(home, "ralph.sh"), T0 + 30 * MINUTE, () => ({ RALPH_HARNESS_PID: 1, RALPH_HARNESS_COMMIT: first }));
    expect(only(await readLoops([updated, stale, inherited], join(home, "start.sh"), h.world())).loops).toEqual([
      { worktree: updated, harness: "current" }, { worktree: stale, harness: "old", reload: { state: "not-asked", why: null, ticket: null } }, { worktree: inherited, harness: "current" },
    ]);
  });

  it("names no loop for an update that brought only journal entries", async () => {
    const h = host();
    const home = h.clone("ralph");
    const loop = h.worktree("loop-a");
    h.supervisor(loop, join(home, "ralph.sh"), T0 + MINUTE);
    h.merge(T0 + 2 * MINUTE, "notes", "journal/a.md", "learnings/a.md");
    h.git(home, T0 + 3 * MINUTE, "pull", "-q", "--ff-only");
    expect(only(await readLoops([loop], join(home, "start.sh"), h.world())).loops).toEqual([{ worktree: loop, harness: "current" }]);
  });

  it("is unknown for a start the reflog does not reach, or one that cannot be read", async () => {
    const h = host();
    const home = h.clone("ralph");
    const [early, unread] = [h.worktree("early"), h.worktree("unread")];
    h.supervisor(early, join(home, "ralph.sh"), T0 - HOUR);
    h.supervisor(unread, join(home, "ralph.sh"), null);
    // It may be the older of the two, so the other one's start does not stand in for it.
    h.supervisor(unread, join(home, "ralph.sh"), T0 + MINUTE);
    expect(only(await readLoops([early, unread], join(home, "start.sh"), h.world())).loops).toEqual([
      { worktree: early, harness: "unknown" }, { worktree: unread, harness: "unknown" },
    ]);
  });

  it("takes the start and the script of the oldest process in the worktree", async () => {
    const h = host();
    const [home, other] = [h.clone("ralph"), h.clone("other")];
    const loop = h.worktree("loop-a");
    // The subshells come first in the listing.
    h.supervisor(loop, join(other, "ralph.sh"), T0 + 30 * MINUTE);
    h.supervisor(loop, join(home, "ralph.sh"), T0 + 10 * MINUTE);
    h.supervisor(loop, join(home, "ralph.sh"), T0 + 30 * MINUTE);
    h.merge(T0 + MINUTE, "code", "loop/a.ts");
    h.git(home, T0 + 20 * MINUTE, "pull", "-q", "--ff-only");
    expect(only(await readLoops([loop], join(home, "start.sh"), h.world()))).toMatchObject({ path: home, loops: [{ harness: "old" }] });
  });
});

describe("the episodes", () => {
  it("are owed after 24 hours, once each, for a checkout with a running loop", async () => {
    const h = host();
    const home = h.clone("ralph");
    const loop = h.worktree("loop-a");
    const first = h.merge(T0, "first", "loop/a.ts");
    const owed = async (now: number, worktrees = [loop]) => only(await readLoops(worktrees, join(home, "start.sh"), h.world({ now: () => now }))).owed;
    const DAY = 24 * HOUR;
    expect(await owed(T0 + 2 * DAY)).toBe(false);
    h.supervisor(loop, join(home, "ralph.sh"), T0 + MINUTE);
    expect(await owed(T0 + DAY)).toBe(false);
    expect(await owed(T0 + DAY + 1)).toBe(true);
    expect(await owed(T0 + DAY + 1, [])).toBe(false);
    expect(existsSync(toldPath(h.env))).toBe(false);

    symlinkSync(home, join(h.root, "alias"));
    await noteTold(join(h.root, "alias"), first, h.env);
    expect(await owed(T0 + 2 * DAY)).toBe(false);
    // More merges leave the oldest one what it was.
    const second = h.merge(T0 + HOUR, "second", "loop/b.ts");
    expect(await owed(T0 + 3 * DAY)).toBe(false);
    h.git(home, T0 + 2 * HOUR, "fetch", "-q");
    h.git(home, T0 + 2 * HOUR, "reset", "-q", "--hard", first);
    expect(await owed(T0 + 3 * DAY)).toBe(true);
    await noteTold(home, second, h.env);
    expect(await owed(T0 + 3 * DAY)).toBe(false);

    writeFileSync(toldPath(h.env), "{not json");
    expect(await owed(T0 + 3 * DAY)).toBe(true);
  });

  it("name the worktrees of the harness's own repository when one is owed", async () => {
    const h = host();
    const home = h.clone("ralph");
    const [own, other] = [h.worktree("own"), h.worktree("other")];
    // An `ssh` that serves the scratch origin, so that the fetch works behind a real-looking URL.
    const bin = join(h.root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "ssh"), `#!/bin/sh\nexec git upload-pack '${h.origin}'\n`, { mode: 0o755 });
    h.git(home, T0, "remote", "set-url", "origin", "git@github.invalid:example-org/acme.git");
    for (const [dir, name] of [[own, "Acme.git"], [other, "other"]] as const) {
      h.git(dir, T0, "init", "-q");
      h.git(dir, T0, "remote", "add", "origin", `https://github.invalid/example-org/${name}`);
    }
    h.merge(T0, "first", "loop/a.ts");
    h.supervisor(other, join(home, "ralph.sh"), T0 + MINUTE);
    const read = async (now: number) =>
      only(await readLoops([other, own], join(home, "start.sh"), h.world({ env: { ...h.env, PATH: `${bin}:${h.env.PATH}` }, now: () => now })));
    expect(await read(T0 + HOUR)).toMatchObject({ state: "behind", owed: false, own: [] });
    expect(await read(T0 + 25 * HOUR)).toMatchObject({ owed: true, own: [own] });
  });

  it("keep the last 50 commits of each checkout, and survive a damaged file", async () => {
    const env = { XDG_STATE_HOME: scratchDir("ralph-told-") };
    const sha = (n: number): string => n.toString(16).padStart(40, "0");
    mkdirSync(dirname(toldPath(env)), { recursive: true });
    writeFileSync(toldPath(env), '{"version":1,"checkouts":{"/x":"no","/y":["a"]}}');
    expect(readTold(toldPath(env))).toEqual({ "/y": ["a"] });
    writeFileSync(toldPath(env), "null");
    expect(readTold(toldPath(env))).toEqual({});
    await Promise.all([noteTold("/other", sha(0), env), noteTold("/x", sha(1), env)]);
    for (let n = 2; n <= 52; n++) await noteTold("/x", sha(n), env);
    const told = readTold(toldPath(env));
    expect(told["/other"]).toEqual([sha(0)]);
    expect(told["/x"]).toHaveLength(50);
    expect([told["/x"]?.[0], told["/x"]?.at(-1)]).toEqual([sha(3), sha(52)]);
    expect(existsSync(`${toldPath(env)}.lock`)).toBe(false);
  });
});

describe("the command line", () => {
  const cli = (h: ReturnType<typeof host>, ...args: string[]) => spawnSync("bun", [CLI, ...args], { encoding: "utf8", env: h.env, cwd: h.root });

  it("prints a reading from any directory, and exits 0", () => {
    const h = host();
    const home = h.clone("ralph");
    h.merge(T0 + MINUTE, "code", "loop/a.ts");
    const asked = (of: string): HarnessReading => {
      const run = cli(h, "--home", of, "--json");
      expect(run).toMatchObject({ status: 0, stderr: "" });
      return JSON.parse(run.stdout) as HarnessReading;
    };
    expect(only(asked(home))).toMatchObject({ state: "behind", missing: { count: 1 } });
    expect(asked(h.root).checkouts).toEqual([]);
    // This host's own loops run in none of these worktrees.
    const run = cli(h, "--json", "--worktree", h.worktree("a"), "--worktree", h.worktree("b"), "--start", join(home, "start.sh"));
    expect(run.status).toBe(0);
    const reading = JSON.parse(run.stdout) as HarnessReading;
    expect(["none", "unreadable"]).toContain(reading.loops);
    expect(only(reading)).toMatchObject({ path: home, state: "behind", owed: false });
    renameSync(join(home, ".git", "HEAD"), join(home, ".git", "HEAD.off"));
    writeFileSync(join(home, ".git", "HEAD"), "ref: refs/heads/none\n");
    expect(only(asked(home))).toMatchObject({ state: "unknown", reason: "the checkout's HEAD could not be read" });
  });

  it("records an episode, and exits 0 only when it is written", () => {
    const h = host();
    const commit = "a".repeat(40);
    expect(cli(h, "told", "--checkout", h.dev, "--commit", commit)).toMatchObject({ status: 0, stderr: "" });
    expect(readTold(toldPath(h.env))).toEqual({ [h.dev]: [commit] });
    rmSync(join(h.root, "state"), { recursive: true });
    writeFileSync(join(h.root, "state"), "a file where the directory goes");
    const failed = cli(h, "told", "--checkout", h.dev, "--commit", commit);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("not recorded");
  });

  it("refuses bad arguments with exit 2 and a line", () => {
    const h = host();
    for (const args of [
      [], ["--json"], ["--line", "--start", "x"], ["--home", h.dev], ["--home", h.dev, "--json", "--start", "x"], ["--home", "", "--json"],
      ["--json", "--start", "x", "--worktree", ""], ["--json", "--start", "x", "--nonsense"], ["told", "--checkout", h.dev], ["told", "--checkout", h.dev, "--commit", "abc"],
    ]) {
      const run = cli(h, ...args);
      expect({ args, status: run.status, stdout: run.stdout }).toEqual({ args, status: 2, stdout: "" });
      expect(run.stderr).toMatch(/^harness-version: .+\n$/);
    }
  });

  it("takes its git processes with it when a caller's timeout stops it", async () => {
    const h = host();
    const home = h.clone("ralph");
    const pidFile = join(h.root, "pid");
    h.uploadPack(home, `echo $$ > ${pidFile}.new\nmv ${pidFile}.new ${pidFile}\nexec sleep 600\n`);
    const child = spawn("bun", [CLI, "--home", home, "--json"], { env: h.env, cwd: h.root, stdio: "ignore" });
    const ended = new Promise((resolve) => child.on("exit", resolve));
    while (!existsSync(pidFile)) await new Promise((resolve) => setTimeout(resolve, 20));
    child.kill("SIGTERM");
    await ended;
    await gone(Number(readFileSync(pidFile, "utf8")));
  });
});
