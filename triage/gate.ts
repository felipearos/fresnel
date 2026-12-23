#!/usr/bin/env bun
/**
 * The triager's intake gate (felipearos/ralph#397): the frontier gate, plus
 * one Jira handoff pass before every poll.
 *
 * A to-person report on a keyed tracker is moved to the team's Jira project
 * by `triage/handoff.ts`, and that move needs `RALPH_CLERK_JIRA_TOKEN`. The
 * token is a gate secret: `ralph.sh`'s `run_intake_gate` exports it to the
 * role's intake gate only, never to a model session. So the move happens
 * here. `frontier/frontier-gate.ts` writes only when the supervisor runs it with
 * `--claim`, and then only to claim the one ticket it reports (#5); this file
 * remains the one place the triager's gate writes.
 *
 * Before that, on every tracker, it closes a split spec whose children are
 * all closed (`triage/split-specs.ts`, #348): at most every ten minutes and
 * under its own lock. With no `triage.jira` block, or on a GitHub tracker,
 * that is the only pass; the rest is the frontier gate.
 *
 * The pass never ends the gate and never spawns: a tracker that is not
 * connected skips it (the frontier probe reports the tracker itself), a
 * throttle or an outage ends it until the next poll, and one report that
 * cannot be moved is logged and passed over. A denial — a revoked token, a
 * missing permission — raises a notification and queues a `stop` in the
 * loop's own inbox, which the frontier gate's inbox check hands back to the
 * supervisor to apply. Retrying a revoked token all night would only hide it.
 *
 * Usage:
 *   ralph/triage/gate.ts <poll-seconds>   hand off, wait until there is work, then exit 0
 *   ralph/triage/gate.ts --once           hand off, then report the verdict; 0 work, 1 none
 */
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";

import { projectStatePath } from "../claims/claim-lease";
import { jiraClient, parseJiraToken, type JiraClient } from "../clerk/jira";
import { writeInboxCommand } from "../loop/control-inbox";
import { runFrontierGate } from "../frontier/frontier-gate";
import { identityOf } from "../frontier/relations";
import { projectHeld } from "../loop/gate-runner";
import { projectRoot } from "../loop/paths";
import { loadProjectConfig, triageRules, type ProjectConfig, type TriageJira } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { push, type NotificationKind } from "../loop/push-notification";
import { roleDescriptor } from "../roles/roles";
import { closedCensusPath, fileClosedCensusStore } from "../tracker/closed-census";
import { createGithubTracker } from "../tracker/github";
import { createTracker, TrackerUnavailableError, type Tracker } from "../tracker/index";
import { writeSpacingMs } from "./triage-apply";
import { handOff, pendingHandoffs, type HandoffResult } from "./handoff";
import { requeueBlockedPass } from "./requeue-blocked";
import { splitSpecPass } from "./split-specs";

const PREFIX = "triage-gate";

type Denial = NonNullable<HandoffResult["denial"]>;

export interface HandoffPassDeps {
  tracker: Tracker;
  /** Null in shadow, and in live when the host holds no credential. */
  jira: JiraClient | null;
  rules: TriageJira;
  scopeLabel: string | null;
  log: (line: string) => void;
  notify: (denial: Denial) => void;
  stop: (denial: Denial) => void;
  /** One report that could not be moved: raised so it is not only a log line. */
  alert: (ref: string, problem: string) => void;
  /**
   * The pass's exclusive lock: a release function, or null when another
   * triager's gate holds it. Two triagers on one project poll the same
   * pending list, and both moving one report would file two tickets.
   */
  lock: () => (() => void) | null;
  sleep: (ms: number) => Promise<void>;
  spacingMs: number;
}

/** One result as the supervisor log keeps it. */
export function resultLine(ref: string, result: HandoffResult): string {
  switch (result.outcome) {
    case "moved":
      return `${PREFIX}: ${ref} moved to ${result.key}`;
    case "shadowed":
      return `${PREFIX}: ${ref} shadowed`;
    default:
      return `${PREFIX}: ${ref} ${result.outcome}: ${result.problem}`;
  }
}

/**
 * Hand every pending to-person report over, lowest number first. Never
 * throws: a tracker that is not connected, or anything else unexpected, is
 * one log line and the end of this pass.
 */
export async function handoffPass(deps: HandoffPassDeps): Promise<void> {
  const { tracker, rules } = deps;
  let release: (() => void) | null;
  try {
    release = deps.lock();
  } catch (error) {
    deps.log(`${PREFIX}: could not take the handoff lock, skipping this pass: ${message(error)}`);
    return;
  }
  if (release === null) {
    deps.log(`${PREFIX}: another triager's gate is handing off; skipping this pass`);
    return;
  }
  try {
    const pending = await pendingHandoffs(tracker, { scopeLabel: deps.scopeLabel, mode: rules.mode });
    for (const number of pending) {
      const result = await handOff(number, { tracker, jira: deps.jira, rules, sleep: deps.sleep, spacingMs: deps.spacingMs });
      deps.log(resultLine(tracker.ref(number), result));
      // A throttle or an outage is shared by every report behind this one;
      // the next poll retries them all.
      if (result.outcome === "waiting") return;
      if (result.outcome === "failed") {
        try {
          deps.alert(tracker.ref(number), result.problem ?? "failed");
        } catch (error) {
          deps.log(`${PREFIX}: could not raise the failure notification: ${message(error)}`);
        }
      }
      if (result.outcome === "denied") {
        const denial = result.denial ?? { code: "denied", why: result.problem ?? "refused", remedy: "check the triager's Jira credential and permissions" };
        // Each best-effort: a notification that cannot be raised must not keep
        // the stop from being queued, and neither may end the gate.
        try {
          deps.notify(denial);
        } catch (error) {
          deps.log(`${PREFIX}: could not raise the denial notification: ${message(error)}`);
        }
        try {
          deps.stop(denial);
        } catch (error) {
          deps.log(`${PREFIX}: could not queue the stop: ${message(error)}`);
        }
        return;
      }
    }
  } catch (error) {
    if (error instanceof TrackerUnavailableError) {
      deps.log(`${PREFIX}: the tracker is not connected, skipping the handoff: ${error.message}`);
      return;
    }
    deps.log(`${PREFIX}: handoff pass failed: ${message(error)}`);
  } finally {
    try {
      release();
    } catch (error) {
      deps.log(`${PREFIX}: could not release the handoff lock: ${message(error)}`);
    }
  }
}

/** The lock file's name in git's common directory. */
export const HANDOFF_LOCK = "ralph-triage-handoff.lock";

/** Past this, a holder is taken to have died mid-pass whatever its pid says. */
export const HANDOFF_LOCK_STALE_MS = 10 * 60 * 1000;

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM is a live process this user cannot signal; only ESRCH is gone.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/**
 * Take the file lock at `path`: created exclusively, holding `{pid, at}`. A
 * lock older than `HANDOFF_LOCK_STALE_MS`, or whose pid is gone, is stale and
 * taken over, so a gate killed mid-pass cannot fence the handoff forever.
 * Returns the release function, or null while a live other holds it.
 */
export function acquireHandoffLock(path: string, now: () => number = Date.now, alive: (pid: number) => boolean = pidAlive): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date(now()).toISOString() }));
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (attempt > 0) return null;
    let holder: { pid?: unknown; at?: unknown } = {};
    let written = Number.NaN;
    try {
      written = statSync(path).mtimeMs;
      holder = JSON.parse(readFileSync(path, "utf8")) as typeof holder;
    } catch {
      // Half-written by a holder that has just created it: judged by the
      // file's age, so a fresh one is not taken over mid-write.
    }
    if (Number.isNaN(written)) continue; // Released between the two calls: try again.
    const at = typeof holder.at === "string" ? Date.parse(holder.at) : written;
    const pid = typeof holder.pid === "number" ? holder.pid : null;
    const stale = Number.isNaN(at) || now() - at > HANDOFF_LOCK_STALE_MS || (pid !== null && !alive(pid));
    if (!stale) return null;
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The split-spec pass's lock file in git's common directory (#348). */
export const SPLIT_SPECS_LOCK = "ralph-split-specs.lock";
/** When the split-spec pass last ran on this host, in git's common directory. */
export const SPLIT_SPECS_LAST_RUN = "ralph-split-specs-last-run";
/**
 * At most one split-spec pass per this. Its open-issue read is not free, and
 * the gate polls far more often; a spec closing ten minutes late costs nothing.
 */
export const SPLIT_SPECS_INTERVAL_MS = 10 * 60 * 1000;

export interface SplitSpecGateDeps {
  /** Whether the interval has passed since the last run. */
  due: () => boolean;
  /** Record that a pass ran now. */
  markRun: () => void;
  /** As `HandoffPassDeps.lock`: two triagers both closing one spec would comment twice. */
  lock: () => (() => void) | null;
  /** The pass itself (`splitSpecPass`, or `requeueBlockedPass`). */
  run: () => Promise<void>;
  log: (line: string) => void;
  /**
   * The pass's name in log lines; "split-spec" when absent. The re-queue pass
   * (#579) runs on the same due/lock/run wiring under its own files.
   */
  name?: string;
}

/**
 * Whether the split-spec pass is due, read from the last-run file at `path`.
 * Best-effort: a missing, unreadable or malformed file means due, so a lost
 * file costs one extra pass rather than a spec that never closes.
 */
export function splitSpecsDue(path: string, now: () => number = Date.now, intervalMs = SPLIT_SPECS_INTERVAL_MS): boolean {
  try {
    const last = Date.parse(readFileSync(path, "utf8").trim());
    // A mark in the future (a clock that ran ahead) is malformed, not a
    // reason to stop the pass until the clock catches up.
    return Number.isNaN(last) || last > now() || now() - last >= intervalMs;
  } catch {
    return true;
  }
}

/** Record a split-spec pass at `now`; best-effort, since a lost mark only makes the next poll due. */
export function markSplitSpecsRun(path: string, now: () => number = Date.now): void {
  try {
    writeFileSync(path, `${new Date(now()).toISOString()}\n`);
  } catch {
    // Due again on the next poll: one extra pass, never a stuck gate.
  }
}

/**
 * One split-spec pass if it is due and no other triager holds the lock. Never
 * throws: it runs inside `beforePoll`, ahead of the handoff pass, and must end
 * neither the gate nor that pass.
 */
export async function splitSpecGatePass(deps: SplitSpecGateDeps): Promise<void> {
  try {
    if (!deps.due()) return;
    const release = deps.lock();
    if (release === null) {
      deps.log(`${PREFIX}: another triager's gate is running the ${deps.name ?? "split-spec"} pass; skipping this pass`);
      return;
    }
    try {
      // Re-asked under the lock: the holder that just let go may have run it.
      if (!deps.due()) return;
      // Marked before the run, so a pass that fails waits the interval like
      // one that succeeds instead of re-reading the census every poll.
      deps.markRun();
      await deps.run();
    } finally {
      release();
    }
  } catch (error) {
    try {
      deps.log(`${PREFIX}: ${deps.name ?? "split-spec"} pass failed: ${message(error)}`);
    } catch {
      // A log that cannot be written must not end the gate either.
    }
  }
}

/** The real I/O for the split-spec pass. The tracker is built inside `run`, so a not-due poll builds nothing. */
function wireSplitSpecs(root: string, config: ProjectConfig, env: NodeJS.ProcessEnv): SplitSpecGateDeps {
  const stateRoot = env.RALPH_STATE_ROOT ?? root;
  const lastRun = projectStatePath(SPLIT_SPECS_LAST_RUN, stateRoot);
  const log = (line: string): void => console.log(line);
  return {
    due: () => splitSpecsDue(lastRun),
    markRun: () => markSplitSpecsRun(lastRun),
    lock: () => acquireHandoffLock(projectStatePath(SPLIT_SPECS_LOCK, stateRoot)),
    run: async () => {
      let tracker: Tracker;
      try {
        tracker = createTracker(config, { projectId: currentProjectId(root) });
      } catch (error) {
        if (!(error instanceof TrackerUnavailableError)) throw error;
        log(`${PREFIX}: the tracker is not connected, skipping the split-spec pass: ${error.message}`);
        return;
      }
      // On GitHub the closed census is read the way the frontier reads it:
      // unpinned, through the same delta cache in git's common directory
      // (#115), so the pass adds no full closed read. A tracker from
      // createTracker carries no census store and would make the full one.
      const closedIssues =
        config.tracker.kind === "github"
          ? () =>
              createGithubTracker({
                repo: "",
                owner: "",
                pinned: false,
                closedCensus: fileClosedCensusStore(closedCensusPath(root)),
              }).closedIssues()
          : undefined;
      await splitSpecPass({ tracker, identity: identityOf(config), log, ...(closedIssues === undefined ? {} : { closedIssues }) });
    },
    log,
  };
}

/**
 * The re-queue pass's lock file in git's common directory (#579), per
 * triager: each pass lifts only its own loop's block, so two triagers on one
 * project sharing a last-run mark would starve whichever polls second.
 */
export const requeueBlockedLock = (triager: string): string => `ralph-requeue-blocked-${triager}.lock`;
/** When this triager's re-queue pass last ran on this host, in git's common directory. */
export const requeueBlockedLastRun = (triager: string): string => `ralph-requeue-blocked-${triager}-last-run`;
/**
 * At most one re-queue pass per this. A cross-repo blocker closing ten
 * minutes before its ticket goes back to triage costs nothing, and the pass
 * reads every blocked ticket's comments.
 */
export const REQUEUE_BLOCKED_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The real I/O for the re-queue pass (#579), or null when it cannot run here:
 * a project not on GitHub (cross-repo blockers are GitHub refs), or a gate
 * with no loop name, whose `<loop>-blocked` would be some coder's label.
 */
export function wireRequeueBlocked(
  root: string,
  config: ProjectConfig,
  env: NodeJS.ProcessEnv,
  log: (line: string) => void = (line) => console.log(line),
): SplitSpecGateDeps | null {
  if (config.tracker.kind !== "github") return null;
  const triager = env.RALPH_LOOP_NAME?.trim() ?? "";
  if (triager === "") return null;
  const stateRoot = env.RALPH_STATE_ROOT ?? root;
  const lastRun = projectStatePath(requeueBlockedLastRun(triager), stateRoot);
  return {
    name: "re-queue",
    due: () => splitSpecsDue(lastRun, Date.now, REQUEUE_BLOCKED_INTERVAL_MS),
    markRun: () => markSplitSpecsRun(lastRun),
    lock: () => acquireHandoffLock(projectStatePath(requeueBlockedLock(triager), stateRoot)),
    run: async () => {
      let tracker: Tracker;
      try {
        tracker = createTracker(config, { projectId: currentProjectId(root) });
      } catch (error) {
        if (!(error instanceof TrackerUnavailableError)) throw error;
        log(`${PREFIX}: the tracker is not connected, skipping the re-queue pass: ${error.message}`);
        return;
      }
      await requeueBlockedPass({ tracker, triager, log });
    },
    log,
  };
}

const KIND: Readonly<Record<string, NotificationKind>> = {
  no_jira_credential: "credential-expiry",
  no_jira_token: "credential-expiry",
  jira_unauthorized: "credential-expiry",
};

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The real I/O for one pass, built anew on each poll so a tracker connected
 * while the loop idles is picked up. Null skips the pass.
 */
function wire(root: string, config: ProjectConfig, rules: TriageJira, env: NodeJS.ProcessEnv): HandoffPassDeps | null {
  if (config.tracker.kind === "github") return null;
  let tracker: Tracker;
  try {
    tracker = createTracker(config, { projectId: currentProjectId(root) });
  } catch (error) {
    if (!(error instanceof TrackerUnavailableError)) throw error;
    console.log(`${PREFIX}: the tracker is not connected, skipping the handoff: ${error.message}`);
    return null;
  }
  // Shadow holds no Jira writer at all, so the token is never even parsed.
  const credential = rules.mode === "live" ? parseJiraToken(env.RALPH_CLERK_JIRA_TOKEN) : null;
  const loop = env.RALPH_LOOP_NAME?.trim() || "triager";
  const run = env.RALPH_RUN_ID?.trim() || null;
  return {
    tracker,
    jira: credential === null ? null : jiraClient(rules.site, credential),
    rules,
    scopeLabel: config.tracker.scopeLabel,
    log: (line) => console.log(line),
    notify: (denial) =>
      push(root, {
        kind: KIND[denial.code] ?? "permission-denial",
        occurrence: `triage-denied:${denial.code}`,
        subject: `The triager's Jira handoff was refused: ${denial.code}`,
        body: `${denial.why}. ${denial.remedy}.`,
        priority: "high",
        ticket: null,
      }),
    stop: (denial) => {
      const problem = writeInboxCommand(root, {
        version: 1,
        // One per denial per run: a second poll refused the same way is the
        // same command, applied once.
        id: `triage-denied-${denial.code}-${run ?? Date.now()}`.replace(/[^A-Za-z0-9_.-]/g, "-"),
        command: "stop",
        loop,
        ...(run === null ? {} : { run }),
        why: `${denial.why}; ${denial.remedy}`,
        stop: "blocked",
        issuedAt: new Date().toISOString(),
        via: PREFIX,
      });
      // Null is written; a string says why it was not.
      if (problem !== null) console.log(`${PREFIX}: the stop could not be queued: ${problem}`);
    },
    alert: (ref, problem) =>
      push(root, {
        kind: "gate-failure",
        // Deduped per run and occurrence: once per run, not once per poll.
        occurrence: `triage-handoff-failed:${ref}`,
        subject: `The triager could not move ${ref} to Jira`,
        body: `${problem}.`,
        priority: "high",
        ticket: null,
      }),
    lock: () => acquireHandoffLock(projectStatePath(HANDOFF_LOCK, env.RALPH_STATE_ROOT ?? root)),
    sleep: realSleep,
    spacingMs: writeSpacingMs(env),
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const root = projectRoot();
  // Named as the coder's gate it wraps, whose lines and outcome these are.
  if (await projectHeld("frontier-gate", argv, root, roleDescriptor("triager").pollSeconds)) return;
  const atStart = loadProjectConfig(root);
  let config = atStart;
  await runFrontierGate(argv, {
    beforePoll: async () => {
      // Read again: a project's tracker can change under a gate that waits (#928), and
      // the frontier this pass comes before already reads it afresh.
      try {
        config = loadProjectConfig(root);
      } catch {
        // The last one that could be read: the frontier's own poll says what is wrong.
      }
      const rules = triageRules(config).jira;
      // Every tracker kind: a split spec left open blocks its dependants on
      // GitHub as much as anywhere (#348). Never throws, so the handoff below
      // runs whatever happened here.
      await splitSpecGatePass(wireSplitSpecs(root, config, process.env));
      // GitHub only: a triager-blocked ticket whose cross-repo blockers have
      // all closed goes back to triage (#579). Never throws, like the above.
      const requeue = wireRequeueBlocked(root, config, process.env);
      if (requeue !== null) await splitSpecGatePass(requeue);
      if (rules === null || config.tracker.kind === "github") return;
      const deps = wire(root, config, rules, process.env);
      if (deps !== null) await handoffPass(deps);
    },
  });
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(message(error));
    process.exitCode = 2;
  }
}
