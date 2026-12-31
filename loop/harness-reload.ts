#!/usr/bin/env bun
/**
 * Updates a harness checkout and asks every agent on older code to go on with it.
 *
 *   harness-reload.ts [--home <checkout>] [--dry-run] [--help]
 *
 * The checkout is this one unless `--home` names another. The update is the one
 * every start of a loop makes (`loop/harness-update.ts`, under the same lock).
 * Then each supervisor that was started from the checkout and runs older code
 * gets a `reload` in its inbox, which it answers at its next iteration boundary
 * by replacing itself (`loop/controls.ts`, `loop/reload.sh`): nothing is stopped
 * here. A checkout that could not be updated asks nobody and `reason` says why.
 *
 * It prints one JSON object ({@link HarnessReload}) and exits 0, also when
 * nothing could be updated; 2 is a command line it does not know. `--dry-run`
 * fetches and prints what would happen, and writes nothing else. Run twice, the
 * second asks nobody again. How far the agents have got is
 * `loop/harness-version.ts`'s to say, from who was asked, which is recorded
 * here (`noteAsked`).
 *
 * It ends within {@link UPDATE_LIMIT_MS} and {@link JUDGE_LIMIT_MS} together.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { boundedRun, type BoundedRun } from "./bounded-run";
import { settledOutcome, writeInboxCommand } from "./control-inbox";
import {
  gitEnv, gitIn, isCommit, judgeLoops, loopIn, readHome, realOrNull, stateOf, stopGitsOnSignal, systemWorld,
  type StartedLoop, type World,
} from "./harness-version";
import { UPDATE_STATES, type UpdateState } from "./harness-update";
import { listSupervisors } from "./loop-state";
import { CANNOT_RELOAD, noteAsked, reloadStanding } from "./reload-state";

/** `ralph.sh`'s own bound on the same update, its wait for the lock included. */
export const UPDATE_LIMIT_MS = 240_000;
/** On telling old loops from current ones, which is local git. */
export const JUDGE_LIMIT_MS = 30_000;

export interface ReloadedAgent {
  /** The agent's name; null when its worktree does not say. */
  loop: string | null;
  worktree: string;
  pid: number;
  /**
   * - `asked`          it has been asked now.
   * - `would-ask`      the same, under `--dry-run`.
   * - `already-asked`  an earlier request is still waiting.
   * - `cannot`         its script has no reload; `why` says what to do.
   * - `failed`         it could not be asked; `why` says what went wrong.
   * - `unknown`        which code it runs could not be told, so it is not asked.
   */
  result: "asked" | "would-ask" | "already-asked" | "cannot" | "failed" | "unknown";
  /** An operator's hold or a question is on it: it reloads once that is lifted. */
  paused: boolean;
  why: string | null;
}

export interface HarnessReload {
  version: 1;
  dryRun: boolean;
  /** The real path; as given when there is nothing there. */
  checkout: string;
  update: {
    /** `harness-update.ts`'s word, or `would-update` under `--dry-run`. */
    state: UpdateState | "would-update";
    /** `v412-abc1234`, when it was said. */
    version: string | null;
    detail: string | null;
  };
  /** Why nobody was asked, in one sentence; null when the checkout is up to date. */
  reason: string | null;
  /** How many running agents of the checkout are on its code already. */
  current: number;
  /** The ones that are not, or may not be. */
  agents: ReloadedAgent[];
}

type Updated = HarnessReload["update"] & { commit: string | null };

const updateFailed = (detail: string): Updated => ({ state: "unknown", version: null, detail, commit: null });

const exitOf = ({ end }: BoundedRun): number | null => (end.how === "exited" ? end.code : null);

/** Update the checkout as a start of a loop does: the same script, lock and bounds. */
async function update(home: string, env: NodeJS.ProcessEnv): Promise<Updated> {
  const common = await boundedRun("git", ["-C", home, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeoutMs: 10_000, env: gitEnv(env) });
  if (exitOf(common) !== 0) return { ...updateFailed("it is not a git checkout"), state: "none" };
  const lock = join(common.stdout.trim(), "ralph-harness-update.lock");
  const script = ["bun", join(home, "loop", "harness-update.ts"), "--home", home];
  const flock = await boundedRun("flock", ["--version"], { timeoutMs: 5_000, env });
  const locked = exitOf(flock) === 0 ? ["flock", "-o", "-w", "60", "-E", "75", lock, ...script] : script;
  // `timeout` ends the whole group; a signal to `flock` alone would leave the update running.
  const run = await boundedRun("timeout", ["-k", "5", String(UPDATE_LIMIT_MS / 1000), ...locked], { timeoutMs: UPDATE_LIMIT_MS + 10_000, env });
  if (exitOf(run) === 75) return updateFailed("another update of it was still running after a minute");
  const [state, version, commit, detail] = (run.stdout.split("\n")[0] ?? "").split("\t").map((field) => (field === "-" ? "" : field));
  if (exitOf(run) !== 0 || !(UPDATE_STATES as readonly string[]).includes(state ?? "")) return updateFailed("the update did not answer");
  return { state: state as UpdateState, version: version || null, detail: detail || null, commit: isCommit(commit ?? "") ? commit! : null };
}

/** What {@link update} would come to, from a fetch alone. */
async function wouldUpdate(home: string, world: World): Promise<Updated> {
  const checkout = (await readHome(home, world)).checkouts[0];
  if (checkout === undefined) return { ...updateFailed("it is not a git checkout"), state: "none" };
  if (checkout.state === "unknown") return updateFailed(checkout.reason ?? "the check failed");
  const held = checkout.update !== null && "why" in checkout.update ? checkout.update.why : null;
  const ref = checkout.state === "behind" && held === null ? "refs/remotes/origin/main" : "HEAD";
  const { code, out } = await gitIn(home, gitEnv(world.env), AbortSignal.timeout(JUDGE_LIMIT_MS))(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return {
    state: checkout.state === "current" ? "current" : held === null ? "would-update" : "held",
    version: null,
    detail: held ?? (checkout.missing === null ? null : `${checkout.missing.count} merged ${checkout.missing.count === 1 ? "change" : "changes"} to take`),
    commit: code === 0 ? out.trim() : null,
  };
}

/** Why an update that came to this asks nobody; null when it does ask. */
function reasonFor({ state, detail, commit }: Updated): string | null {
  const because = detail === null ? "" : `: ${detail}`;
  if (state === "held") return `The harness is missing merged changes and could not take them${because}.`;
  if (state === "unknown") return `The harness could not be checked for merged changes${because}.`;
  if (state === "off") return `Updates of the harness are turned off${because}.`;
  if (state === "none") return "The harness is not a git checkout, so it cannot update.";
  return commit === null ? "The harness's version could not be read." : null;
}

/** Every loop whose supervisor was started from `home`; null when the processes cannot be listed. */
function loopsOf(home: string, world: World): StartedLoop[] | null {
  const listed = listSupervisors(world.proc);
  if (listed === null) return null;
  return [...new Set(listed.supervisors.map(({ cwd }) => cwd))].sort().flatMap((cwd) => {
    const running = loopIn(cwd, cwd, listed.supervisors, world.proc);
    return running?.home === home ? [running.loop] : [];
  });
}

function nameOf(worktree: string, pid: number): string | null {
  const recorded = stateOf(worktree, pid)?.owner.loop;
  if (recorded !== undefined) return recorded;
  try {
    return readFileSync(join(worktree, ".ralph", "loop-name"), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * The id of the request for this run and this commit. Derived, so that two
 * presses at once write one file; counted on past the ones already answered,
 * which a loop that could not replace itself may be asked again after.
 */
function commandId(worktree: string, of: string, commit: string): string {
  const base = `reload-${commit.slice(0, 12)}-${createHash("sha256").update(of).digest("hex").slice(0, 8)}`;
  let id = base;
  for (let n = 2; settledOutcome(worktree, id) !== null; n += 1) id = `${base}-${n}`;
  return id;
}

function ask({ worktree, pid }: StartedLoop, commit: string, dryRun: boolean): Pick<ReloadedAgent, "result" | "paused" | "why"> {
  const run = stateOf(worktree, pid)?.run ?? null;
  const { able, asked, held: paused } = reloadStanding(worktree, run);
  if (asked) return { result: "already-asked", paused, why: null };
  if (able === false) return { result: "cannot", paused, why: CANNOT_RELOAD };
  if (dryRun) return { result: "would-ask", paused, why: null };
  const failed = writeInboxCommand(worktree, {
    id: commandId(worktree, run ?? `pid-${pid}`, commit),
    command: "reload",
    // A run that has ended by the time this is read is not this one.
    ...(run === null ? {} : { run }),
    why: `the harness is now at ${commit.slice(0, 7)}`,
    issuedAt: new Date().toISOString(),
  });
  return failed === null ? { result: "asked", paused, why: null } : { result: "failed", paused, why: failed };
}

export async function reloadHarness(home: string, { dryRun = false, world = systemWorld() }: { dryRun?: boolean; world?: World } = {}): Promise<HarnessReload> {
  const checkout = realOrNull(home);
  if (checkout === null || !existsSync(join(checkout, "ralph.sh"))) {
    return { version: 1, dryRun, checkout: checkout ?? home, update: { state: "none", version: null, detail: null }, reason: "There is no harness at that path.", current: 0, agents: [] };
  }
  const { commit, ...said } = await (dryRun ? wouldUpdate(checkout, world) : update(checkout, world.env));
  const answer = (reason: string | null, current = 0, agents: ReloadedAgent[] = []): HarnessReload =>
    ({ version: 1, dryRun, checkout, update: said, reason, current, agents });
  const reason = reasonFor({ ...said, commit });
  if (reason !== null || commit === null) return answer(reason);

  const loops = loopsOf(checkout, world);
  if (loops === null) return answer("The running agents could not be listed, so none was asked.");
  const judged = await judgeLoops(gitIn(checkout, gitEnv(world.env), AbortSignal.timeout(JUDGE_LIMIT_MS)), commit, loops);
  const agents: ReloadedAgent[] = [];
  let current = 0;
  for (const [at, { harness }] of judged.entries()) {
    const loop = loops[at]!;
    if (harness === "current") {
      current += 1;
      continue;
    }
    const agent = { loop: nameOf(loop.worktree, loop.pid), worktree: loop.worktree, pid: loop.pid };
    try {
      agents.push({
        ...agent,
        ...(harness === "old" ? ask(loop, commit, dryRun) : { result: "unknown", paused: false, why: "which version it runs could not be told, so it was not asked" }),
      });
    } catch (error) {
      // One worktree that cannot be read must not keep the others from being asked.
      agents.push({ ...agent, result: "failed", paused: false, why: error instanceof Error ? error.message : String(error) });
    }
  }
  const asked = agents.filter(({ result }) => result === "asked" || result === "already-asked");
  if (asked.length > 0 && !dryRun) {
    // Only how far the update has got is lost without it: the agents are asked.
    await noteAsked(checkout, asked.map(({ worktree }) => worktree), asked.some(({ result }) => result === "already-asked"), world.env)
      .catch((error: unknown) => console.error(`harness-reload: who was asked was not recorded: ${error instanceof Error ? error.message : String(error)}`));
  }
  return answer(null, current, agents);
}

const USAGE = `usage: harness-reload.ts [--home <checkout>] [--dry-run] [--help]

Updates the harness checkout (this one, unless --home names another) and asks
every agent started from it that runs older code to start again on the new one
at its next iteration boundary. No agent is stopped. Prints JSON.

  --dry-run  fetch, and print what would happen; nothing is updated or asked`;

async function main(argv: string[]): Promise<number> {
  let values: { home?: string; "dry-run"?: boolean; help?: boolean };
  try {
    values = parseArgs({ args: argv, options: { home: { type: "string" }, "dry-run": { type: "boolean" }, help: { type: "boolean" } } }).values;
    if (values.home === "") throw new Error("--home takes a directory");
  } catch (error) {
    console.error(`harness-reload: ${(error as Error).message.split("\n")[0]}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  stopGitsOnSignal();
  console.log(JSON.stringify(await reloadHarness(values.home ?? dirname(import.meta.dirname), { dryRun: values["dry-run"] ?? false })));
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
