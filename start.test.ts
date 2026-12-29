// @vitest-environment node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { subprocessSuite } from "./test-support/test-timeouts";
import { writeProjectConfig, type RosterFixture } from "./dashboard/fixtures";

subprocessSuite("runs start.sh with real flock, sleep and pgrep, and fake systemd-run and systemctl");

const HARNESS = __dirname;
const scratchRoots: string[] = [];
const childPids: number[] = [];

afterAll(() => {
  for (const pid of childPids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  scratchRoots.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

/**
 * A project worktree (`root`) and a separate harness checkout (`home`), as
 * `~/ralph` and a project are. `start.sh` resolves the harness from its own
 * location and the project from its cwd.
 */
function scratchStarter(roster?: RosterFixture): { root: string; home: string; argvFile: string } {
  const scratch = mkdtempSync(join(tmpdir(), "loggd-ralph-start-"));
  scratchRoots.push(scratch);
  const root = join(scratch, "project");
  const home = join(scratch, "home");
  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const file of ["start.sh", "loop/project.sh"]) cpSync(join(HARNESS, file), join(home, file));
  chmodSync(join(home, "start.sh"), 0o755);
  // Only for the role case: the poll interval is read by a real
  // `loop/project-config.ts`, so the scratch harness needs that module and the
  // nine it imports. Without them the read fails and 300 stays the default,
  // which is what every other test here asserts.
  if (roster !== undefined) {
    for (const file of [
      "loop/project-config.ts",
      "loop/gate-rules.ts",
      "loop/verifier-rules.ts",
      "loop/sentinel-rules.ts",
      "loop/reviewer-rules.ts",
      "loop/paths.ts",
      "loop/project-id.ts",
      "projects/project-file.ts",
      "roles/roles.ts",
      "executor-guard/diff-guard.ts",
    ]) {
      cpSync(join(HARNESS, file), join(home, file));
    }
    writeProjectConfig(root, roster);
  }

  writeFileSync(
    join(bin, "nohup"),
    [
      "#!/usr/bin/env bash",
      'sleep "${FAKE_NOHUP_DELAY:-0}"',
      'exec "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "nohup"), 0o755);

  const argvFile = join(root, "argv.log");
  writeFileSync(argvFile, "");
  const fakeSupervisor = [
    "#!/usr/bin/env bash",
    'sleep "${FAKE_SUPERVISOR_WRITE_DELAY:-0}"',
    `printf 'wait=%s max=%s pid=%s cwd=%s\\n' "$RALPH_WAIT_FOR_WORK" "$1" "$$" "$PWD" >> ${JSON.stringify(argvFile)}`,
    'sleep "${FAKE_SUPERVISOR_SLEEP:-30}"',
    "",
  ].join("\n");
  writeFileSync(join(home, "ralph.sh"), fakeSupervisor);
  chmodSync(join(home, "ralph.sh"), 0o755);

  return { root, home, argvFile };
}

function start(root: string, env: Record<string, string> = {}) {
  return spawnSync(join(root, "..", "home", "start.sh"), {
    cwd: root,
    encoding: "utf8",
    // Ten times start.sh's limits on the calls it bounds: on a loaded host a
    // fake can take over a second to spawn. A test of a hang sets it back to 1.
    env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, RALPH_START_WAIT_FACTOR: "10", ...env },
  });
}

function publishedPid(root: string): number {
  const pid = Number(
    readFileSync(join(root, ".ralph", "logs", "supervisor.pid"), "utf8").trim(),
  );
  childPids.push(pid);
  return pid;
}

/**
 * The supervisor invocations recorded so far, once there are at least `count`.
 *
 * The fake supervisor runs in the background and records itself after
 * `start.sh` has returned, so a read straight after `start` races it; on a
 * loaded host that write took longer than the second this used to wait
 * (#187). Waits up to 10 s, then returns what is there for the assertion.
 */
function recordedInvocations(argvFile: string, count = 1): string[] {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const lines = readFileSync(argvFile, "utf8").split("\n").filter(Boolean);
    if (lines.length >= count || Date.now() > deadline) return lines;
    execFileSync("sleep", ["0.02"]);
  }
}

function recordedInvocation(argvFile: string): string {
  return recordedInvocations(argvFile).join("\n");
}

describe("the daily Ralph starter", () => {
  it("starts a detached gated supervisor with daily defaults", () => {
    const work = scratchStarter();
    const run = start(work.root);

    expect(run.status).toBe(0);
    expect(recordedInvocation(work.argvFile)).toMatch(/wait=300 max=50/);
    // The supervisor runs in the PROJECT, not in the harness checkout: its cwd
    // is what the process-table matcher tells the loops apart by.
    expect(recordedInvocation(work.argvFile)).toContain(`cwd=${work.root}`);
    expect(run.stdout).toContain("waits 300s, runs up to 50 iterations");
    expect(publishedPid(work.root)).toBeGreaterThan(0);
  });

  it("waits the interval this loop's ROLE declares when the operator names none", () => {
    // A triager's gate answers "what has nobody looked at", which nothing but a
    // human filing an issue or a coder finishing one can change, so it polls at
    // half the rate (`roles/roles.ts`'s `pollSeconds`). Read here rather than in
    // `ralph.sh`, where an empty interval means UNGATED.
    const work = scratchStarter(["codo", { name: "tria", role: "triager" }]);
    writeFileSync(join(work.root, ".ralph", "loop-name"), "tria\n");

    const run = start(work.root);
    expect(run.status).toBe(0);
    expect(recordedInvocation(work.argvFile)).toMatch(/wait=600 max=0/);
    expect(run.stdout).toContain("waits 600s, runs with no iteration cap");
    expect(publishedPid(work.root)).toBeGreaterThan(0);
  });

  it("takes the roster's first loop when the worktree names none, as the supervisor does", () => {
    // `ralph.sh` falls back to the roster's first loop, so `start.sh` has to
    // too: a default-named triager handed a coder's interval is the one case
    // the per-role interval exists for. 600 can only come from the read — the
    // fallback is 300 — so this is also what proves the read happened at all.
    const work = scratchStarter([{ name: "tria", role: "triager" }, "codo"]);
    const run = start(work.root);
    expect(run.status).toBe(0);
    expect(recordedInvocation(work.argvFile)).toMatch(/wait=600 max=0/);
    publishedPid(work.root);
  });

  it("keeps 300 for a coder, and for a worktree whose loop the roster cannot place", () => {
    // Both halves land on 300, which is also the fallback — so neither proves
    // the read ran; the two 600 cases above do that. What these pin is that a
    // coder's number did not MOVE when the interval became per-role, and that
    // an unplaceable name degrades rather than refusing the start: the refusal
    // is `ralph.sh`'s to make, a moment later, with the roster named.
    const coder = scratchStarter(["codo", { name: "tria", role: "triager" }]);
    writeFileSync(join(coder.root, ".ralph", "loop-name"), "codo\n");
    expect(start(coder.root).status).toBe(0);
    expect(recordedInvocation(coder.argvFile)).toMatch(/wait=300 max=50/);
    publishedPid(coder.root);

    const stranger = scratchStarter(["codo"]);
    writeFileSync(join(stranger.root, ".ralph", "loop-name"), "nobody\n");
    expect(start(stranger.root).status).toBe(0);
    expect(recordedInvocation(stranger.argvFile)).toMatch(/wait=300 max=50/);
    publishedPid(stranger.root);
  });

  it("caps a coder at 50 and leaves an event-driven role uncapped (`maxIterations`)", () => {
    // The coder's 50 is the fallback too, so the triager's 0 above is what
    // proves the read; this pins that an operator's explicit 0 is accepted and
    // that a positive override still beats the role's no-cap.
    const tria = scratchStarter([{ name: "tria", role: "triager" }]);
    expect(start(tria.root, { RALPH_MAX_ITERATIONS: "25" }).status).toBe(0);
    expect(recordedInvocation(tria.argvFile)).toMatch(/max=25/);
    publishedPid(tria.root);

    const codo = scratchStarter(["codo"]);
    const run = start(codo.root, { RALPH_MAX_ITERATIONS: "0" });
    expect(run.status).toBe(0);
    expect(recordedInvocation(codo.argvFile)).toMatch(/max=0/);
    expect(run.stdout).toContain("runs with no iteration cap");
    publishedPid(codo.root);
  });

  it("allows an operator to override the interval and iteration cap", () => {
    const work = scratchStarter();
    const run = start(work.root, {
      RALPH_WAIT_FOR_WORK: "60",
      RALPH_MAX_ITERATIONS: "10",
    });

    expect(run.status).toBe(0);
    expect(recordedInvocation(work.argvFile)).toMatch(/wait=60 max=10/);
    expect(publishedPid(work.root)).toBeGreaterThan(0);
  });

  it.each([
    ["RALPH_WAIT_FOR_WORK", "soon"],
    ["RALPH_WAIT_FOR_WORK", "0"],
    ["RALPH_MAX_ITERATIONS", "many"],
    ["RALPH_MAX_ITERATIONS", "-1"],
  ])("rejects invalid %s=%s before launching", (name, value) => {
    const work = scratchStarter();
    const run = start(work.root, { [name]: value });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`${name} must be a`);
    expect(readFileSync(work.argvFile, "utf8")).toBe("");
  });

  it("waits for delayed PID publication without waiting for the supervisor", () => {
    const work = scratchStarter();
    // Longer than a busy host takes over `start.sh`, and inside the suite's
    // budget, so a `start.sh` that waits it out fails below and not by timeout.
    const run = start(work.root, {
      FAKE_NOHUP_DELAY: "0.5",
      FAKE_SUPERVISOR_WRITE_DELAY: "0.75",
      FAKE_SUPERVISOR_SLEEP: "20",
    });

    expect(run.status).toBe(0);
    const pid = publishedPid(work.root);
    expect(pid).toBeGreaterThan(0);
    // Still running, so `start.sh` did not wait for it; no elapsed time says so (#774).
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("bounds startup and launches nothing when the wrapper never becomes ready", () => {
    const work = scratchStarter();
    const started = Date.now();
    // Healthy is about 2 s; waiting the wrapper out is 20 s (#774).
    const run = start(work.root, { FAKE_NOHUP_DELAY: "20" });

    expect(run.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(run.stderr).toContain("did not publish a PID");
    expect(readFileSync(work.argvFile, "utf8")).toBe("");
  });

  it("does not start a duplicate supervisor in the same worktree", () => {
    const work = scratchStarter();
    const first = start(work.root);
    const second = start(work.root);

    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("already running");
    expect(recordedInvocations(work.argvFile)).toHaveLength(1);
    expect(publishedPid(work.root)).toBeGreaterThan(0);
  });

  // The live-supervisor guard refuses a start, and the reconciler restarts
  // through it unattended: a supervisor.pid that names anything other than a
  // live supervisor of THIS worktree must never block a start.
  it.each([
    ["a recycled pid that is no supervisor", "plain"],
    ["a ralph.sh running in another worktree", "elsewhere"],
    ["a shell whose -c command only mentions ralph.sh", "shell"],
  ] as const)("starts when supervisor.pid names %s", (_label, kind) => {
    const work = scratchStarter();
    const other = join(work.root, "..", "other");
    mkdirSync(other, { recursive: true });
    const script = join(other, "ralph.sh");
    writeFileSync(script, "#!/usr/bin/env bash\nsleep 30\n");
    chmodSync(script, 0o755);
    const [command, args, cwd, marker] =
      kind === "plain"
        ? ["sleep", ["30"], work.root, "sleep"]
        : kind === "elsewhere"
          ? ["bash", [script], other, "/ralph.sh"]
          : ["bash", ["-c", `sleep 30; : ${script}`], work.root, "-c"];
    const impostor = spawn(command, args, { cwd, stdio: "ignore", detached: true });
    impostor.unref();
    const pid = impostor.pid ?? 0;
    childPids.push(pid);
    awaitCmdline(pid, marker);
    mkdirSync(join(work.root, ".ralph", "logs"), { recursive: true });
    writeFileSync(join(work.root, ".ralph", "logs", "supervisor.pid"), `${pid}\n`);

    const run = start(work.root);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Started Ralph supervisor");
    expect(publishedPid(work.root)).not.toBe(pid);
  });

  it("waits briefly for a lock held a moment, as the dashboard's recovery poll holds it", () => {
    const work = scratchStarter();
    mkdirSync(join(work.root, ".ralph", "logs"), { recursive: true });
    const lock = join(work.root, ".ralph", "logs", "supervisor.lock");
    const holder = spawn("flock", [lock, "sleep", "0.5"], { stdio: "ignore" });
    for (let i = 0; i < 50 && spawnSync("flock", ["-n", lock, "true"]).status === 0; i += 1) {
      execFileSync("sleep", ["0.02"]);
    }
    const run = start(work.root);
    holder.kill();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Started Ralph supervisor");
    expect(publishedPid(work.root)).toBeGreaterThan(0);
  });

  it("releases the lock when the supervisor dies but its descendant remains", () => {
    const work = scratchStarter();
    const first = start(work.root);
    const firstPid = publishedPid(work.root);
    // The supervisor forks its child a moment after publishing its own pid, so
    // on a loaded host an immediate pgrep can find nothing yet: poll for it.
    const descendantPid = firstChildOf(firstPid);
    childPids.push(descendantPid);

    process.kill(firstPid, "SIGTERM");
    execFileSync("sleep", ["0.3"]);
    expect(() => process.kill(descendantPid, 0)).not.toThrow();

    const second = start(work.root);
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("Started Ralph supervisor");
    expect(recordedInvocations(work.argvFile, 2)).toHaveLength(2);
    expect(publishedPid(work.root)).toBeGreaterThan(0);
  });
});

/**
 * Fake `systemd-run` and `systemctl` on the scratch PATH, so no test ever
 * creates or stops a real unit on the host of the live loops. `systemd-run`
 * records its argv, then execs the command after its options, as the real
 * `--scope` does; with FAKE_SYSTEMD_RUN_FAIL set it refuses and runs nothing.
 * `systemctl` answers `show-environment`, reports FAKE_UNIT_LOADSTATE for the
 * unit and records every other call. The unit's second name, which ends in a
 * hash of the worktree's path, answers from FAKE_SECOND_LOADSTATE and
 * FAKE_SECOND_CGROUP instead. FAKE_SET_PROPERTY says what a `set-property`
 * does (`fail`, `hang`, `old`: fails on what systemd 257 added, or `slow`:
 * hangs on that call alone), FAKE_STOP_FAIL makes a `stop` fail, and
 * FAKE_SLICE_STATE what `is-active` prints for the slice. `bun` stands in for
 * the loop-memory CLI alone, which has a time limit a loaded host could pass:
 * FAKE_LOOP_MEMORY is its line, `fail` or `hang`. `busctl` is the move into the
 * slice after a fallback launch: it records its argv, and writes the scope it
 * was asked for as the cgroup of the pids it was given, under `procRoot`
 * (RALPH_PROC_ROOT). FAKE_BUSCTL is `fail`, `hang`, or `late`: no answer to the
 * first call. While the file FAKE_STALLED names exists, `systemctl` answers
 * nothing, as with a manager that is stalled.
 */
function fakeSystemd(root: string): { runLog: string; ctlLog: string; busLog: string; procRoot: string } {
  const bin = join(root, "bin");
  const runLog = join(root, "systemd-run.log");
  const ctlLog = join(root, "systemctl.log");
  const busLog = join(root, "busctl.log");
  const procRoot = join(root, "proc");
  writeFileSync(runLog, "");
  writeFileSync(ctlLog, "");
  writeFileSync(busLog, "");
  writeFileSync(
    join(bin, "busctl"),
    [
      "#!/usr/bin/env bash",
      `printf '%s\\n' "$*" >> ${JSON.stringify(busLog)}`,
      'case "${FAKE_BUSCTL:-}" in',
      '  fail) echo "Call failed: Unit already exists"; exit 1 ;;',
      "  hang) exec sleep 20 ;;",
      // What `timeout` exits with when it has to cut the call short.
      `  late) [ "$(wc -l < ${JSON.stringify(busLog)})" -gt 1 ] || exit 124 ;;`,
      "esac",
      'sleep "${FAKE_BUSCTL_DELAY:-0}"',
      '[[ "$*" =~ StartTransientUnit\\ [^\\ ]+\\ ([^\\ ]+)\\ fail\\ 3\\ PIDs\\ au\\ [12]\\ ([0-9\\ ]+)\\ Slice\\ s\\ ([^\\ ]+) ]] || exit 0',
      "for pid in ${BASH_REMATCH[2]}; do",
      `  mkdir -p ${JSON.stringify(procRoot)}/"$pid"`,
      `  echo "0::/\${BASH_REMATCH[3]}/\${BASH_REMATCH[1]}" > ${JSON.stringify(procRoot)}/"$pid"/cgroup`,
      "done",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "busctl"), 0o755);
  writeFileSync(
    join(bin, "systemd-run"),
    [
      "#!/usr/bin/env bash",
      `printf '%s\\n' "$*" >> ${JSON.stringify(runLog)}`,
      '[ -n "${FAKE_SYSTEMD_RUN_FAIL:-}" ] && exit 1',
      // A stalled user manager: the job never starts, so nothing is exec'd.
      '[ -n "${FAKE_SYSTEMD_RUN_HANG:-}" ] && exec sleep 30',
      "while [ $# -gt 0 ]; do",
      '  case "$1" in',
      "    --unit) shift 2 ;;",
      "    -*) shift ;;",
      "    *) break ;;",
      "  esac",
      "done",
      'exec "$@"',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(bin, "systemctl"),
    [
      "#!/usr/bin/env bash",
      'while [ -e "${FAKE_STALLED:-/nonexistent}" ]; do sleep 0.05; done',
      'if [[ "$*" =~ -[0-9a-f]{8}\\.scope$ ]]; then',
      '  FAKE_UNIT_LOADSTATE="${FAKE_SECOND_LOADSTATE:-}" FAKE_UNIT_CGROUP="${FAKE_SECOND_CGROUP:-}"',
      '  [ -n "${FAKE_SECOND_HANG:-}" ] && exec sleep 60',
      'elif [[ "$*" == *.scope ]] && [ -n "${FAKE_FIRST_HANG:-}" ]; then',
      "  exec sleep 60",
      "fi",
      'case "$*" in',
      "  *show-environment*) exit 0 ;;",
      '  *"show -p LoadState"*) echo "${FAKE_UNIT_LOADSTATE:-not-found}"; exit 0 ;;',
      '  *"show -p ControlGroup"*) echo "${FAKE_UNIT_CGROUP:-}"; exit 0 ;;',
      "esac",
      `printf '%s\\n' "$*" >> ${JSON.stringify(ctlLog)}`,
      'case "$*" in',
      '  *is-active*) echo "${FAKE_SLICE_STATE:-inactive}"; [ "${FAKE_SLICE_STATE:-}" = active ]; exit ;;',
      '  *set-property*) case "${FAKE_SET_PROPERTY:-}" in',
      "    fail) exit 1 ;;",
      "    hang) exec sleep 60 ;;",
      '    old) [[ "$*" != *DurationSec* ]]; exit ;;',
      '    slow) [[ "$*" != *DurationSec* ]] || exec sleep 60 ;;',
      "  esac ;;",
      '  *"--user stop"*) exit "${FAKE_STOP_FAIL:-0}" ;;',
      "esac",
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "systemd-run"), 0o755);
  chmodSync(join(bin, "systemctl"), 0o755);
  writeFileSync(
    join(bin, "bun"),
    [
      "#!/usr/bin/env bash",
      `[[ "$*" == *loop/loop-memory.ts ]] || PATH="\${PATH#${bin}:}" exec bun "$@"`,
      'case "${FAKE_LOOP_MEMORY:=50% 25%}" in',
      "  fail) exit 1 ;;",
      "  hang) exec sleep 60 ;;",
      "esac",
      'echo "$FAKE_LOOP_MEMORY"',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "bun"), 0o755);
  return { runLog, ctlLog, busLog, procRoot };
}

/** The supervisor log `start.sh` appends its launch line to. */
function loopLog(root: string): string {
  return readFileSync(join(root, ".ralph", "logs", "loop.stdout"), "utf8");
}

/** The supervisor log once it holds `text`, which a background step writes; after 10 s, as it is. */
function awaitLoopLog(root: string, text: string): string {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const log = loopLog(root);
    if (log.includes(text) || Date.now() > deadline) return log;
    execFileSync("sleep", ["0.02"]);
  }
}

/** A process's parent pid, from `/proc/<pid>/stat` (after the `(comm)` field). */
function parentOf(pid: number): number {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
}

/** Polls until nothing holds `lock`, or throws after 10 s. */
function awaitLockFree(lock: string): void {
  const deadline = Date.now() + 10_000;
  while (spawnSync("flock", ["-n", lock, "true"]).status !== 0) {
    if (Date.now() > deadline) throw new Error(`${lock} still held after 10 s`);
    execFileSync("sleep", ["0.02"]);
  }
}

describe("the supervisor's systemd unit", () => {
  it("names the unit with the repository's key outside a project's home repository, and as ever anywhere else (#920)", () => {
    const unitOf = (marked: boolean, key: string): string => {
      const work = scratchStarter();
      const fakes = fakeSystemd(work.root);
      execFileSync("git", ["init", "-q", work.root]);
      if (marked) writeFileSync(join(work.root, ".git", "ralph-project.json"), "{}");
      mkdirSync(join(work.home, "projects"), { recursive: true });
      // What it prints is pinned by `projects/projects.test.ts`.
      writeFileSync(join(work.home, "projects", "projects.ts"), `if (process.argv[2] === "sibling-key") process.stdout.write(${JSON.stringify(key)});\n`);
      expect(start(work.root, { RALPH_LOOP_SCOPE: "", RALPH_PROJECT_ID: "acme-api" }).status).toBe(0);
      publishedPid(work.root);
      return /--unit (\S+)/.exec(readFileSync(fakes.runLog, "utf8"))![1]!;
    };
    expect(unitOf(true, "web\n")).toBe("ralph-loop-acme-api-ralph-web");
    expect(unitOf(true, "")).toBe("ralph-loop-acme-api-ralph");
    expect(unitOf(false, "web\n")).toBe("ralph-loop-acme-api-ralph");
  });

  it("falls back to nohup setsid when systemd-run is not on PATH", () => {
    const work = scratchStarter();
    // Only the tools start.sh and the fake supervisor need, as symlinks, so
    // the host's own systemd-run (and systemctl) cannot be found.
    const tools = join(work.root, "tools");
    mkdirSync(tools);
    for (const tool of ["bash", "env", "dirname", "readlink", "git", "cat", "mkdir", "flock", "setsid", "sleep", "tr", "realpath"]) {
      const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      if (found.startsWith("/")) symlinkSync(found, join(tools, tool));
    }
    const PATH = `${join(work.root, "bin")}:${tools}`;
    // The full environment, not just PATH: a bash with no SHLVL whose stdin
    // is node's socketpair takes itself for an ssh session and sources the
    // host's bashrc, which recursed without end under this narrow PATH.
    const probe = spawnSync("bash", ["-c", "command -v systemd-run"], {
      env: { ...process.env, PATH },
      stdio: "ignore",
    });
    expect(probe.status).toBe(1);

    const run = start(work.root, { PATH, RALPH_LOOP_SCOPE: "" });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    expect(publishedPid(work.root)).toBeGreaterThan(0);
    expect(loopLog(work.root)).toContain(
      "start.sh: launching with nohup setsid (systemd-run --user unavailable: systemd-run not on PATH); no memory limit",
    );
  });

  it("launches in a transient user scope named for the project and the loop", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    mkdirSync(join(work.root, ".ralph"), { recursive: true });
    writeFileSync(join(work.root, ".ralph", "loop-name"), "codo\n");

    const run = start(work.root, { RALPH_LOOP_SCOPE: "", RALPH_PROJECT_ID: "soft ware/x" });
    expect(run.status).toBe(0);
    const argv = readFileSync(fakes.runLog, "utf8");
    expect(argv).toMatch(/^--user --scope --quiet --collect --slice=ralphloops\.slice --unit ralph-loop-soft-ware-x-codo bash -c /);
    const pid = publishedPid(work.root);
    expect(recordedInvocation(work.argvFile)).toContain(`pid=${pid}`);
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(run.stdout).toContain(`Started Ralph supervisor (pid ${pid}) in unit ralph-loop-soft-ware-x-codo.scope;`);
    expect(loopLog(work.root)).toContain("start.sh: launching in transient unit ralph-loop-soft-ware-x-codo.scope");
    // Nothing loaded under the name, so nothing was stopped.
    expect(readFileSync(fakes.ctlLog, "utf8")).not.toMatch(/\bstop\b/);
  });

  it("names the unit for the worktree's basename and loop `ralph` when neither is given", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "" });
    expect(run.status).toBe(0);
    expect(readFileSync(fakes.runLog, "utf8")).toContain("--unit ralph-loop-project-ralph ");
    publishedPid(work.root);
  });

  it("stops a stale unit left by a dead supervisor before launching", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_UNIT_LOADSTATE: "loaded" });
    expect(run.status).toBe(0);
    const calls = readFileSync(fakes.ctlLog, "utf8");
    expect(calls).toContain("--user stop ralph-loop-project-ralph.scope");
    expect(calls).toContain("--user reset-failed ralph-loop-project-ralph.scope");
    expect(readFileSync(fakes.runLog, "utf8")).not.toBe("");
    expect(loopLog(work.root)).toContain("stopped stale unit ralph-loop-project-ralph.scope");
    publishedPid(work.root);
  });

  // The same unit name can belong to another worktree's loop (a worktree with
  // no loop name defaults to `ralph`): its live supervisor must survive.
  it.each([
    ["leaves a scope holding another loop's live supervisor alone, and starts under the second name", "supervisor"],
    ["still stops a scope that holds only a dead supervisor's orphans", "orphan"],
  ] as const)("%s", (_label, kind) => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const other = join(work.root, "..", "other");
    mkdirSync(other, { recursive: true });
    const script = join(other, "ralph.sh");
    writeFileSync(script, "#!/usr/bin/env bash\nsleep 30\n");
    chmodSync(script, 0o755);
    const [command, args, marker] = kind === "supervisor" ? ["bash", [script, "50"], "/ralph.sh"] : ["sleep", ["30"], "sleep"];
    const held = spawn(command, args, { cwd: other, stdio: "ignore", detached: true });
    held.unref();
    const heldPid = held.pid ?? 0;
    childPids.push(heldPid);
    awaitCmdline(heldPid, marker);
    const cgroupRoot = join(work.root, "cgroup");
    const scopeDir = join(cgroupRoot, "app.slice", "ralph-loop-project-ralph.scope");
    mkdirSync(scopeDir, { recursive: true });
    writeFileSync(join(scopeDir, "cgroup.procs"), `${heldPid}\n`);

    const run = start(work.root, {
      RALPH_LOOP_SCOPE: "",
      FAKE_UNIT_LOADSTATE: "loaded",
      FAKE_UNIT_CGROUP: "/app.slice/ralph-loop-project-ralph.scope",
      RALPH_CGROUP_ROOT: cgroupRoot,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Started Ralph supervisor");
    publishedPid(work.root);
    const calls = readFileSync(fakes.ctlLog, "utf8");
    if (kind === "supervisor") {
      expect(calls).not.toMatch(/\bstop\b/);
      expect(readFileSync(fakes.runLog, "utf8")).toContain(` --slice=ralphloops.slice --unit ${secondUnit(work.root)} `);
      expect(loopLog(work.root)).toContain(`launching in transient unit ${secondUnit(work.root)}.scope`);
      expect(() => process.kill(heldPid, 0)).not.toThrow();
    } else {
      expect(calls).toContain("--user stop ralph-loop-project-ralph.scope");
      expect(loopLog(work.root)).toContain("launching in transient unit ralph-loop-project-ralph.scope");
    }
  });

  it("refuses to start beside a live supervisor whose wrapper was killed", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const env = { RALPH_LOOP_SCOPE: "", FAKE_UNIT_LOADSTATE: "loaded" };
    expect(start(work.root, env).status).toBe(0);
    const pid = publishedPid(work.root);
    recordedInvocations(work.argvFile);
    // The wrapper holds the lock; killing it alone leaves the supervisor.
    process.kill(parentOf(pid), "SIGKILL");
    awaitLockFree(join(work.root, ".ralph", "logs", "supervisor.lock"));
    expect(() => process.kill(pid, 0)).not.toThrow();
    writeFileSync(fakes.ctlLog, "");
    writeFileSync(fakes.runLog, "");

    const second = start(work.root, env);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain(`already running (pid ${pid})`);
    expect(readFileSync(fakes.runLog, "utf8")).toBe("");
    expect(readFileSync(fakes.ctlLog, "utf8")).not.toMatch(/\bstop\b/);
    expect(recordedInvocations(work.argvFile)).toHaveLength(1);
    expect(readFileSync(join(work.root, ".ralph", "logs", "supervisor.pid"), "utf8").trim()).toBe(String(pid));
  });

  it("falls back to nohup setsid when systemd-run stalls without running anything", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_HANG: "1" });
    expect(run.status).toBe(0);
    expect(readFileSync(fakes.runLog, "utf8")).not.toBe("");
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    expect(publishedPid(work.root)).toBeGreaterThan(0);
    expect(loopLog(work.root)).toContain("systemd-run refused or stalled on unit ralph-loop-project-ralph.scope");
    expect(recordedInvocations(work.argvFile)).toHaveLength(1);
  });

  it("moves a loop that fell back into a scope in the slice, once (#1301)", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_HANG: "1", RALPH_PROC_ROOT: fakes.procRoot });
    expect(run.status).toBe(0);
    const pid = publishedPid(work.root);
    const scope = `${secondUnit(work.root)}.scope`;
    expect(awaitLoopLog(work.root, "moved the loop")).toContain(`start.sh: moved the loop into ${scope}; the memory limit of ralphloops.slice applies to it`);
    const moves = readFileSync(fakes.busLog, "utf8").trim().split("\n");
    expect(moves).toHaveLength(1);
    // The wrapper goes with its supervisor, or the scope would not hold the group Stop now signals.
    expect(moves[0]).toContain(`${scope} fail 3 PIDs au 2 ${parentOf(pid)} ${pid} Slice s ralphloops.slice CollectMode s inactive-or-failed 0`);
    expect(recordedInvocations(work.argvFile)).toHaveLength(1);
  });

  it("takes along what the supervisor had already started (#1301)", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const cgroupRoot = join(work.root, "cgroup");
    const scope = `${secondUnit(work.root)}.scope`;
    const procs = join(cgroupRoot, "ralphloops.slice", scope, "cgroup.procs");
    mkdirSync(join(procs, ".."), { recursive: true });
    // Before the move, every process sits in the dashboard's unit.
    writeFileSync(
      join(work.root, "bin", "cat"),
      ["#!/usr/bin/env bash", `[[ "$1" != ${JSON.stringify(fakes.procRoot)}/* || -e "$1" ]] || { echo "0::/app.slice/dashboard.service"; exit 0; }`, 'exec /usr/bin/env -S PATH=/usr/bin:/bin cat "$@"', ""].join("\n"),
    );
    chmodSync(join(work.root, "bin", "cat"), 0o755);
    // The child is the fake supervisor's own `sleep`, there before the move.
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_FAIL: "1", FAKE_BUSCTL_DELAY: "1", RALPH_PROC_ROOT: fakes.procRoot, RALPH_CGROUP_ROOT: cgroupRoot });
    expect(run.status).toBe(0);
    const pid = publishedPid(work.root);
    expect(awaitLoopLog(work.root, "moved the loop")).toContain(`moved the loop into ${scope}`);
    const child = Number(readFileSync(procs, "utf8").trim());
    expect(parentOf(child)).toBe(pid);
  });

  it("keeps the loop and names the cgroup it runs in when the move is refused (#1301)", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_FAIL: "1", FAKE_BUSCTL: "fail" });
    expect(run.status).toBe(0);
    const pid = publishedPid(work.root);
    const inherited = readFileSync(`/proc/${pid}/cgroup`, "utf8").split("\n").find((line) => line.startsWith("0::"))?.slice(3) ?? "";
    const log = awaitLoopLog(work.root, "the loop runs in cgroup");
    expect(log).toContain(`could not move the loop into ${secondUnit(work.root)}.scope: Call failed: Unit already exists`);
    expect(log).toContain(`the loop runs in cgroup ${inherited || "(unreadable)"}: the limits of that cgroup apply to it`);
    expect(log).not.toContain("no memory limit");
    expect(readFileSync(fakes.busLog, "utf8").trim().split("\n")).toHaveLength(1);
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("answers the start without waiting for a move that hangs (#1301)", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_FAIL: "1", FAKE_BUSCTL: "hang" });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    publishedPid(work.root);
    // Its outcome is not in the log yet, so the start did not wait for it.
    expect(loopLog(work.root)).not.toMatch(/the loop runs in cgroup|moved the loop/);
    // Nor does it hold the lock past the start: only the wrapper does.
    expect(readFileSync(fakes.runLog, "utf8")).not.toBe("");
  });

  it("answers already running for this worktree's own supervisor in the scope, when its pid file lost it", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const live = spawn(join(work.root, "..", "home", "ralph.sh"), ["50"], { cwd: work.root, stdio: "ignore", detached: true });
    live.unref();
    const livePid = live.pid ?? 0;
    childPids.push(livePid);
    awaitCmdline(livePid, "/ralph.sh");
    const cgroupRoot = join(work.root, "cgroup");
    const scopeDir = join(cgroupRoot, "app.slice", "ralph-loop-project-ralph.scope");
    mkdirSync(scopeDir, { recursive: true });
    writeFileSync(join(scopeDir, "cgroup.procs"), `${livePid}\n`);
    writeFileSync(work.argvFile, "");

    const run = start(work.root, {
      RALPH_LOOP_SCOPE: "",
      FAKE_UNIT_LOADSTATE: "loaded",
      FAKE_UNIT_CGROUP: "/app.slice/ralph-loop-project-ralph.scope",
      RALPH_CGROUP_ROOT: cgroupRoot,
      FAKE_SUPERVISOR_SLEEP: "0",
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`already running (pid ${livePid})`);
    expect(readFileSync(fakes.runLog, "utf8")).toBe("");
    expect(readFileSync(fakes.ctlLog, "utf8")).not.toMatch(/\bstop\b/);
    expect(readFileSync(join(work.root, ".ralph", "logs", "supervisor.pid"), "utf8").trim()).toBe(String(livePid));
  });

  it("prints nothing on stderr when supervisor.pid names a pid that is gone", () => {
    const work = scratchStarter();
    mkdirSync(join(work.root, ".ralph", "logs"), { recursive: true });
    // Above the default pid_max, so no live process can hold it.
    writeFileSync(join(work.root, ".ralph", "logs", "supervisor.pid"), "4194304\n");
    const run = start(work.root);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    publishedPid(work.root);
  });

  it("falls back to nohup setsid when systemd-run refuses the unit", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_FAIL: "1" });
    expect(run.status).toBe(0);
    expect(readFileSync(fakes.runLog, "utf8")).not.toBe("");
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    expect(publishedPid(work.root)).toBeGreaterThan(0);
    expect(loopLog(work.root)).toContain(
      "start.sh: systemd-run refused or stalled on unit ralph-loop-project-ralph.scope (status 1); falling back to nohup setsid",
    );
  });
});

/** The unit name a worktree's loop takes when another worktree's holds the first. */
function secondUnit(root: string): string {
  return `ralph-loop-project-ralph-${createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 8)}`;
}

/**
 * A live process whose command line is a supervisor's, working in `cwd`, and a
 * cgroup under `cgroupRoot` that holds it. Returns its pid and the cgroup.
 */
function heldScope(cgroupRoot: string, name: string, cwd: string): { pid: number; cgroup: string } {
  mkdirSync(cwd, { recursive: true });
  const script = join(cgroupRoot, `${name}-bin`, "ralph.sh");
  mkdirSync(join(script, ".."), { recursive: true });
  writeFileSync(script, "#!/usr/bin/env bash\nsleep 30\n");
  const held = spawn("bash", [script, "50"], { cwd, stdio: "ignore", detached: true });
  held.unref();
  const pid = held.pid ?? 0;
  childPids.push(pid);
  awaitCmdline(pid, "/ralph.sh");
  const cgroup = `/ralphloops.slice/${name}.scope`;
  mkdirSync(join(cgroupRoot, cgroup), { recursive: true });
  writeFileSync(join(cgroupRoot, cgroup, "cgroup.procs"), `${pid}\n`);
  return { pid, cgroup };
}

/**
 * A user manager that answers nothing: the first question alone would outlast
 * the dashboard's 30 s start timeout. `thaw` makes it answer.
 */
function stalledStarter() {
  const work = scratchStarter();
  const fakes = fakeSystemd(work.root);
  const stalled = join(work.root, "stalled");
  writeFileSync(stalled, "");
  return {
    ...work,
    ...fakes,
    env: { RALPH_LOOP_SCOPE: "", RALPH_START_WAIT_FACTOR: "1", RALPH_PROC_ROOT: fakes.procRoot, FAKE_STALLED: stalled },
    thaw: () => rmSync(stalled),
    scope: `${secondUnit(work.root)}.scope`,
  };
}

/** Polls until the background step of `home`'s start.sh is gone, or throws after 20 s. */
function awaitMoverGone(home: string): void {
  const deadline = Date.now() + 20_000;
  while (spawnSync("pgrep", ["-f", join(home, "start.sh")]).status === 0) {
    if (Date.now() > deadline) throw new Error("start.sh still waits for the user manager");
    execFileSync("sleep", ["0.05"]);
  }
}

describe("a stalled user manager", () => {
  it("does not stop the start, and the loop is moved into the limited slice once it answers", () => {
    const work = stalledStarter();
    const run = start(work.root, work.env);
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    publishedPid(work.root);
    expect(loopLog(work.root)).toContain("launching with nohup setsid: the systemd user manager is stalled");
    expect(readFileSync(work.busLog, "utf8")).toBe("");
    work.thaw();
    const log = awaitLoopLog(work.root, "moved the loop");
    expect(log).toContain(`moved the loop into ${work.scope}`);
    expect(log.indexOf("memory limit of ralphloops.slice: MemoryHigh=")).toBeGreaterThan(0);
    expect(log.indexOf("memory limit of ralphloops.slice: MemoryHigh=")).toBeLessThan(log.indexOf("moved the loop"));
    expect(readFileSync(work.runLog, "utf8")).toBe("");
    expect(recordedInvocations(work.argvFile)).toHaveLength(1);
  });

  it("starts nothing beside this worktree's own supervisor, when the pid file lost it", () => {
    const work = stalledStarter();
    const own = heldScope(join(work.root, "cgroup"), "first", work.root);
    const run = start(work.root, work.env);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(`Ralph supervisor already running (pid ${own.pid}).\n`);
    expect(readFileSync(work.argvFile, "utf8")).toBe("");
    expect(publishedPid(work.root)).toBe(own.pid);
  });

  it("starts beside another worktree's supervisor", () => {
    const work = stalledStarter();
    const other = heldScope(join(work.root, "cgroup"), "first", join(work.root, "..", "other"));
    const run = start(work.root, work.env);
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    expect(publishedPid(work.root)).not.toBe(other.pid);
  });

  it("asks for the move again when it got no answer", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SYSTEMD_RUN_FAIL: "1", FAKE_BUSCTL: "late", RALPH_PROC_ROOT: fakes.procRoot });
    expect(run.status).toBe(0);
    publishedPid(work.root);
    expect(awaitLoopLog(work.root, "moved the loop")).toContain(`moved the loop into ${secondUnit(work.root)}.scope`);
    expect(readFileSync(fakes.busLog, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("is given up in the end, and the log names the cgroup the loop runs in", () => {
    const work = stalledStarter();
    const run = start(work.root, { ...work.env, RALPH_MOVE_WAIT_SECONDS: "0" });
    expect(run.status).toBe(0);
    const pid = publishedPid(work.root);
    awaitMoverGone(work.home);
    const log = loopLog(work.root);
    expect(log).toContain(`could not move the loop into ${work.scope}: the user manager did not answer`);
    expect(log).toContain("the loop runs in cgroup ");
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("is not waited for once the loop has ended", () => {
    const work = stalledStarter();
    expect(start(work.root, work.env).status).toBe(0);
    const pid = publishedPid(work.root);
    process.kill(pid, "SIGTERM");
    while (existsSync(`/proc/${pid}`)) execFileSync("sleep", ["0.02"]);
    work.thaw();
    awaitMoverGone(work.home);
    expect(readFileSync(work.busLog, "utf8")).toBe("");
    expect(loopLog(work.root)).not.toContain("the loop into");
  });

  // On a loaded host the background step can get to the loop's start time only
  // after the loop is gone; its pids may by then be other programs'.
  it("moves nothing when the loop ended before the move first looked at it", () => {
    const work = stalledStarter();
    const late = join(work.root, "late");
    writeFileSync(late, "");
    writeFileSync(
      join(work.root, "bin", "cat"),
      ["#!/usr/bin/env bash", `if [[ "$1" == /proc/*/stat ]]; then while [ -e ${JSON.stringify(late)} ]; do sleep 0.02; done; fi`, 'exec /usr/bin/env -S PATH=/usr/bin:/bin cat "$@"', ""].join("\n"),
    );
    chmodSync(join(work.root, "bin", "cat"), 0o755);
    expect(start(work.root, work.env).status).toBe(0);
    const pid = publishedPid(work.root);
    process.kill(pid, "SIGTERM");
    while (existsSync(`/proc/${pid}`)) execFileSync("sleep", ["0.02"]);
    rmSync(late);
    work.thaw();
    awaitMoverGone(work.home);
    expect(readFileSync(work.busLog, "utf8")).toBe("");
    expect(loopLog(work.root)).not.toContain("the loop into");
  });

  it("moves the supervisor alone when its wrapper was killed", () => {
    const work = stalledStarter();
    expect(start(work.root, work.env).status).toBe(0);
    const pid = publishedPid(work.root);
    // The start is over, so a waiting systemctl is the move's: it knows both processes by now.
    const deadline = Date.now() + 10_000;
    while (spawnSync("pgrep", ["-f", `${join(work.root, "bin", "systemctl")} --user show-environment`]).status !== 0) {
      if (Date.now() > deadline) throw new Error("the move never asked for the manager");
      execFileSync("sleep", ["0.02"]);
    }
    const wrapper = parentOf(pid);
    process.kill(wrapper, "SIGKILL");
    while (parentOf(pid) === wrapper) execFileSync("sleep", ["0.02"]);
    work.thaw();
    expect(awaitLoopLog(work.root, "moved the loop")).toContain(`moved the loop into ${work.scope}`);
    expect(readFileSync(work.busLog, "utf8")).toContain(` PIDs au 1 ${pid} Slice s ralphloops.slice `);
  });

  it("still has the loop moved when the start is killed before the pid is published", async () => {
    const work = stalledStarter();
    const run = spawn(join(work.home, "start.sh"), {
      cwd: work.root,
      stdio: "ignore",
      env: { ...process.env, PATH: `${join(work.root, "bin")}:${process.env.PATH}`, ...work.env, FAKE_NOHUP_DELAY: "1.5" },
    });
    const ended = new Promise((done) => run.once("exit", (_code, signal) => done(signal)));
    mkdirSync(join(work.root, ".ralph", "logs"), { recursive: true });
    writeFileSync(join(work.root, ".ralph", "logs", "loop.stdout"), "", { flag: "a" });
    awaitLoopLog(work.root, "launching with nohup setsid");
    // The move's own process is the second start.sh.
    while (spawnSync("pgrep", ["-fc", join(work.home, "start.sh")], { encoding: "utf8" }).stdout.trim() === "1") execFileSync("sleep", ["0.02"]);
    run.kill("SIGTERM");
    expect(await ended).toBe("SIGTERM");
    work.thaw();
    expect(awaitLoopLog(work.root, "moved the loop")).toContain(`moved the loop into ${work.scope}`);
    publishedPid(work.root);
    expect(recordedInvocations(work.argvFile)).toHaveLength(1);
  });
});

describe("the unit's second name", () => {
  it("starts nothing beside this worktree's supervisor under it, when the pid file is empty and the first name is free", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const cgroupRoot = join(work.root, "cgroup");
    const own = heldScope(cgroupRoot, "second", work.root);
    const run = start(work.root, {
      RALPH_LOOP_SCOPE: "",
      RALPH_CGROUP_ROOT: cgroupRoot,
      FAKE_SECOND_LOADSTATE: "loaded",
      FAKE_SECOND_CGROUP: own.cgroup,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(`Ralph supervisor already running (pid ${own.pid}).\n`);
    expect(readFileSync(fakes.runLog, "utf8")).toBe("");
    expect(readFileSync(fakes.ctlLog, "utf8")).toBe("");
    expect(readFileSync(work.argvFile, "utf8")).toBe("");
    expect(publishedPid(work.root)).toBe(own.pid);
  });

  it("falls back to nohup setsid when other worktrees hold both names", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const cgroupRoot = join(work.root, "cgroup");
    const first = heldScope(cgroupRoot, "first", join(work.root, "..", "other"));
    const second = heldScope(cgroupRoot, "second", join(work.root, "..", "third"));
    const run = start(work.root, {
      RALPH_LOOP_SCOPE: "",
      RALPH_CGROUP_ROOT: cgroupRoot,
      FAKE_UNIT_LOADSTATE: "loaded",
      FAKE_UNIT_CGROUP: first.cgroup,
      FAKE_SECOND_LOADSTATE: "loaded",
      FAKE_SECOND_CGROUP: second.cgroup,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\);/);
    publishedPid(work.root);
    expect(readFileSync(fakes.runLog, "utf8")).toBe("");
    expect(readFileSync(fakes.ctlLog, "utf8")).toBe("");
    expect(loopLog(work.root)).toContain(
      `launching with nohup setsid (systemd-run --user unavailable: units ralph-loop-project-ralph.scope and ${secondUnit(work.root)}.scope each hold a live supervisor this worktree does not own); no memory limit`,
    );
    for (const { pid } of [first, second]) expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("is taken when what holds the first name cannot be stopped", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_UNIT_LOADSTATE: "loaded", FAKE_STOP_FAIL: "1" });
    expect(run.status).toBe(0);
    publishedPid(work.root);
    expect(loopLog(work.root)).toContain("could not stop stale unit ralph-loop-project-ralph.scope");
    expect(readFileSync(fakes.runLog, "utf8")).toContain(`--unit ${secondUnit(work.root)} `);
    expect(readFileSync(fakes.ctlLog, "utf8")).toContain("reset-failed ralph-loop-project-ralph.scope");
  });

  it("stops what a dead supervisor left under it, after the limit is set", () => {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", FAKE_SECOND_LOADSTATE: "loaded" });
    expect(run.status).toBe(0);
    publishedPid(work.root);
    const calls = readFileSync(fakes.ctlLog, "utf8");
    const stop = calls.indexOf(`--user stop ${secondUnit(work.root)}.scope`);
    expect(stop).toBeGreaterThan(calls.indexOf("MemoryHigh="));
    expect(readFileSync(fakes.runLog, "utf8")).toContain("--unit ralph-loop-project-ralph ");
  });
});

describe("the memory limit all loops share", () => {
  const LIMIT = "--user set-property --runtime ralphloops.slice";
  const KILL = `${LIMIT} ManagedOOMMemoryPressure=kill ManagedOOMMemoryPressureLimit=80% ManagedOOMMemoryPressureDurationSec=5min`;

  /** `percent` of this host's swap in bytes, as start.sh works it out; systemd's own reading where /proc/meminfo has none. */
  function swapBytes(percent: number): string {
    const kib = /^SwapTotal:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1];
    return kib === undefined ? `${percent}%` : String(Math.floor((Number(kib) * 1024 * percent) / 100));
  }

  /** Starts a loop on the fakes with `env`, and returns the set-property calls, the log and what systemd-run was given. */
  function limited(env: Record<string, string>): { set: string[]; log: string; ran: string } {
    const work = scratchStarter();
    const fakes = fakeSystemd(work.root);
    const hangs = Object.entries(env).some(([key, value]) => key === "FAKE_SECOND_HANG" || value === "hang" || value === "slow");
    const run = start(work.root, { RALPH_LOOP_SCOPE: "", ...(hangs ? { RALPH_START_WAIT_FACTOR: "1" } : {}), ...env });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^Started Ralph supervisor \(pid \d+\) in unit ralph-loop-project-ralph\.scope;/);
    publishedPid(work.root);
    const ran = readFileSync(fakes.runLog, "utf8");
    expect(ran).toContain("--slice=ralphloops.slice ");
    const set = readFileSync(fakes.ctlLog, "utf8").split("\n").filter((call) => call.includes("set-property"));
    return { set, log: loopLog(work.root), ran };
  }

  it("sets the default limit and, in a call of its own, the kill of last resort, and no MemoryMax", () => {
    const { set, log } = limited({});
    expect(set).toEqual([KILL, `${LIMIT} MemoryHigh=50% MemorySwapMax=${swapBytes(25)}`]);
    expect(log).not.toContain("not confirmed");
    // Set before the launch, so the scope is never in a slice without a limit.
    expect(log.indexOf("memory limit of ralphloops.slice")).toBeLessThan(log.indexOf("launching in transient unit"));
    expect(log).toContain("memory limit of ralphloops.slice");
  });

  it.each([
    ["60% 10%", `MemoryHigh=60% MemorySwapMax=${swapBytes(10)}`],
    ["12G 0G", "MemoryHigh=12G MemorySwapMax=0G"],
    ["infinity infinity", "MemoryHigh=infinity MemorySwapMax=infinity"],
  ])("sets what the setting says: %s", (line, properties) => {
    expect(limited({ FAKE_LOOP_MEMORY: line }).set).toEqual([KILL, `${LIMIT} ${properties}`]);
  });

  it("turns the kill of last resort off when its duration is refused, rather than leave a 20-second one", () => {
    const { set, log } = limited({ FAKE_SET_PROPERTY: "old" });
    expect(set.slice(0, 2)).toEqual([KILL, `${LIMIT} ManagedOOMMemoryPressure=auto`]);
    expect(set[2]).toContain("MemoryHigh=50%");
    expect(log).not.toContain("not confirmed");
  });

  it("leaves the kill of last resort alone when setting it was only slow", () => {
    const { set, log } = limited({ FAKE_SET_PROPERTY: "slow" });
    expect(set.join("\n")).not.toContain("=auto");
    expect(log).toContain("kill of last resort on ralphloops.slice not confirmed");
  });

  it.each(["fail", "hang", "12G; reboot"])("leaves an active slice's limits alone when the setting cannot be read: %s", (cli) => {
    const { set, log } = limited({ FAKE_LOOP_MEMORY: cli, FAKE_SLICE_STATE: "active" });
    expect(set).toEqual([KILL]);
    expect(log).toContain("leaving the memory limit of the active ralphloops.slice as it is");
  });

  it.each(["fail", "hang"])("sets the defaults on a slice that is not active when the setting cannot be read: %s", (cli) => {
    const { set, log } = limited({ FAKE_LOOP_MEMORY: cli, FAKE_SLICE_STATE: "inactive" });
    expect(set).toEqual([KILL, `${LIMIT} MemoryHigh=50% MemorySwapMax=${swapBytes(25)}`]);
    expect(log).toContain("using the default memory limit");
  });

  it.each(["fail", "hang"])("starts in the slice, saying so, when the limit cannot be set: %s", (how) => {
    expect(limited({ FAKE_SET_PROPERTY: how }).log).toContain("memory limit not confirmed");
  });

  // Every fake sleeps a minute, twice the suite's own limit: a call with no
  // time limit at all fails here.
  it("still starts when every call but the first one hangs", () => {
    const { log } = limited({ FAKE_FIRST_HANG: "1", FAKE_SET_PROPERTY: "hang", FAKE_LOOP_MEMORY: "hang", FAKE_SECOND_HANG: "1" });
    expect(log).toContain("memory limit not confirmed");
  });
});

/** Polls until `pid` has exec'd into a command line containing `marker`, or throws after 10 s. */
function awaitCmdline(pid: number, marker: string): void {
  const deadline = Date.now() + 10_000;
  for (;;) {
    let argv = "";
    try {
      argv = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    } catch {}
    if (argv.split("\0").some((arg) => arg.includes(marker))) return;
    if (Date.now() > deadline) throw new Error(`pid ${pid} never ran ${marker}`);
    execFileSync("sleep", ["0.02"]);
  }
}

function firstChildOf(parent: number, budgetMs = 10_000): number {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const found = spawnSync("pgrep", ["-P", String(parent)], { encoding: "utf8" });
    const pid = Number(found.stdout.trim().split("\n")[0]);
    if (found.status === 0 && pid > 0) return pid;
    if (Date.now() > deadline) throw new Error(`no child of ${parent} appeared within ${budgetMs} ms`);
    execFileSync("sleep", ["0.05"]);
  }
}
