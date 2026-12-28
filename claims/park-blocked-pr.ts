#!/usr/bin/env bun
/**
 * Park the ticket of a pull request the loop cannot move, and free the loop.
 *
 * Why it exists: loggd, 2026-12-13. PR #4729 was green and waited on an issue
 * only an operator could close. The session said so the way `prompt.md` §1
 * asks (RETRY_LATER, with the issue in `clearedBy`), and the supervisor backed
 * off: the claim stayed, every wake re-read the same PR, and three loops spent
 * a working day on three finished PRs with ready tickets beside them. The park
 * store (`claims/park-store.ts`) already frees a loop and wakes the ticket with
 * no model, but only a session that chose to block reached it, and it had no
 * condition for a person's `hold` label at all.
 *
 * So the supervisor asks here once a settle has armed a backoff. The ticket is
 * parked when the wait has an end a probe can see:
 *
 *   hold       the PR carries `hold`. The park wakes when the label is off.
 *   reference  the blocker's `clearedBy` (or its `ref:` key) names an issue or
 *              PR that is open now. The park wakes when it closes.
 *
 *   lane       it adds a migration and another open PR's goes first
 *              (`claims/migration-lane.ts`). The park wakes on its turn. This
 *              when nothing else is named, or the blocker named is one of the
 *              PRs ahead: the order can change, so a reference to it is not
 *              the wait.
 *
 * Parking drafts the PR, so neither the gate nor a merge queue picks it up,
 * detaches the checkout from its branch, and runs `tracker.ts blocked`, which
 * swaps the claim for `<loop>-blocked` and records the park. The open PR keeps
 * other loops off the ticket and its staffing group (`frontier/next-tasks.ts`).
 *
 * `hold` is read and never written. Loops and their operator can share one
 * GitHub login, so nobody can tell whose label it is: every `hold` is a
 * person's stop, and it outranks a reference.
 *
 * Anything unsure is "not parked", and the backoff that was already armed goes
 * on as before: an unreadable PR, commits nobody pushed, a blocker that cannot
 * be shown to be open. At most MAX_PARKED_PRS of one loop's PRs wait at once,
 * so a fault that stops every PR cannot make a loop stack up finished work.
 *
 *   park-blocked-pr.ts [--ticket N]
 *
 * Exit 0: parked, take other work. 1: not parked, with the reason printed.
 * 64: usage.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { currentLoop } from "../frontier/next-tasks";
import { adoptedBy, hasLabel, provenance, type PullRequest } from "../frontier/pull-requests";
import { type BackoffState, defaultNotify, type Notify, parseClearedBy, readProjectRepo, readState, STATE_RELATIVE_PATH } from "../loop/backoff";
import { RALPH_HOME } from "../loop/paths";
import { issuesElsewhere, loadProjectConfig } from "../loop/project-config";
import { ghSync } from "../tracker/command";
import { defaultParkReader, type ParkReader } from "./park-probe";
import { type Condition, configuredParkStorePath, HOLD_LABEL, type ListedPark, listStore } from "./park-store";

/**
 * How many of one loop's PRs may wait parked. Each is finished work going stale
 * against main, and a cause that stops one PR often stops the next: past this,
 * waiting costs less than building a fourth.
 */
export const MAX_PARKED_PRS = 3;

export interface ParkBlockedDeps {
  loop: string;
  repo: string | null;
  /** The repository whose GitHub issues the tickets are, when it is not this one (`issuesElsewhere`, #924). */
  elsewhere?: string | null;
  parks: () => ListedPark[];
  /** The open pull requests, or null when they cannot be read. */
  prs: () => PullRequest[] | null;
  reader: Pick<ParkReader, "issueLive" | "prState" | "issueState" | "migrationAhead">;
  /** Whether the checkout has no tracked change and no commit missing from every remote. */
  checkoutSafe: () => boolean;
  /** Leave the PR's branch for the base branch. Throws on failure, like every write here. */
  detach: () => void;
  draft: (pr: number) => void;
  ready: (pr: number) => void;
  /** Swap the claim for `<loop>-blocked` and record the park. */
  block: (handOff: { ticket: number; pr: number; condition: Condition; summary: string }) => void;
  notify: Notify;
  log: (line: string) => void;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The ticket a loop's branch is for: `<loop>/<n>` with or without a slug. */
function ticketOf(pr: PullRequest, loop: string): number | null {
  const branch = pr.headRefName ?? "";
  if (!branch.startsWith(`${loop}/`)) return null;
  const found = /^([1-9]\d*)(?:-|$)/.exec(branch.slice(loop.length + 1));
  return found === null ? null : Number(found[1]);
}

/** What the PR or its blocker names that a probe can see end, or why there is no such thing. */
async function namedWait(
  pr: PullRequest,
  ticket: number,
  blocker: BackoffState["blocker"],
  deps: ParkBlockedDeps,
): Promise<{ condition: Condition; on: string } | string> {
  if (hasLabel(pr, HOLD_LABEL)) return { condition: { kind: "hold-lifted" }, on: `the \`${HOLD_LABEL}\` label, until a person takes it off` };
  if (!blocker) return "nothing names what it waits on";
  const target = parseClearedBy(blocker.clearedBy ?? /^ref:(.+)$/.exec(blocker.key)?.[1] ?? null, deps.repo);
  if (target === null) return "its blocker names no issue or pull request that would clear it";
  const ref = `${target.repo}#${target.number}`;
  // Waiting on itself would never end: the PR closes only once the loop moves it.
  const here = deps.repo?.toLowerCase();
  const tickets = deps.elsewhere?.toLowerCase() ?? here;
  const named = target.repo.toLowerCase();
  if ((named === here && target.number === pr.number) || (named === tickets && target.number === ticket)) {
    return `its blocker ${ref} is the work itself`;
  }
  // A reference already closed would wake the park at once, and the next
  // session would end the same way: park and wake, for ever.
  const state = (await deps.reader.prState(target.repo, target.number)) ?? (await deps.reader.issueState(target.repo, target.number));
  return state === "open" ? { condition: { kind: "reference", ref }, on: ref } : `its blocker ${ref} is not known to be open`;
}

/** `namedWait`, unless what the PR waits on is its turn in the migration lane. */
async function waitOf(
  pr: PullRequest,
  ticket: number,
  blocker: BackoffState["blocker"],
  deps: ParkBlockedDeps,
): Promise<{ condition: Condition; on: string } | string> {
  const named = await namedWait(pr, ticket, blocker, deps);
  const reference = typeof named !== "string" && named.condition.kind === "reference" ? named.condition.ref.toLowerCase() : null;
  if ((typeof named !== "string" && reference === null) || deps.reader.migrationAhead === undefined) return named;
  try {
    const ahead = await deps.reader.migrationAhead(pr.number);
    const names = (prs: number[]): boolean => prs.some((each) => `${deps.repo}#${each}`.toLowerCase() === reference);
    if (ahead.length === 0 || (reference !== null && !names(ahead))) {
      // In the lane but not ahead: this PR's turn came, or it has pushed no
      // migration to be placed by. A reference could outlast either, so the
      // next session asks again.
      if (reference !== null && names(await deps.reader.migrationAhead(null))) return "its blocker is in the migration lane, and not ahead of it";
      return named;
    }
    return { condition: { kind: "migration-lane" }, on: `PR #${ahead.at(-1)}, whose migration goes first` };
  } catch (error) {
    if (typeof named !== "string") return named;
    return `${named}, and the migration lane could not be read: ${message(error)}`;
  }
}

/** Park the stuck PR's ticket. Never throws: every failure is `parked: false` and the backoff stands. */
export async function parkBlockedPr(
  state: BackoffState | null,
  ticketHint: number | null,
  deps: ParkBlockedDeps,
): Promise<{ parked: boolean; why: string }> {
  const no = (why: string) => ({ parked: false, why });
  try {
    if (state === null) return no("no backoff is pending");
    if (state.pr === null && ticketHint === null) return no("the iteration named no pull request and no ticket");
    const prs = deps.prs();
    if (prs === null) return no("the open pull requests could not be read");
    const own = prs.filter((pr) => provenance().exec(pr.body ?? "")?.[1]?.toLowerCase() === deps.loop);
    const pr = own.find((each) => (state.pr === null ? ticketOf(each, deps.loop) === ticketHint : each.number === state.pr));
    if (pr === undefined) return no("no open pull request of this loop's matches the work");
    if (adoptedBy(pr, deps.loop) !== null) return no(`another loop adopted PR #${pr.number}`);
    const ticket = ticketOf(pr, deps.loop);
    if (ticket === null) return no(`PR #${pr.number}'s branch names no ticket`);

    const wait = await waitOf(pr, ticket, state.blocker, deps);
    if (typeof wait === "string") return no(`PR #${pr.number}: ${wait}`);

    const waiting = deps.parks().filter((park) => park.loop === deps.loop && park.pr !== null && park.ticket !== ticket);
    if (waiting.length >= MAX_PARKED_PRS) {
      return no(`${waiting.length} of this loop's pull requests are parked already (${waiting.map((park) => `#${park.pr}`).join(", ")})`);
    }

    // The sweep drops a park whose ticket is closed, assigned or claimed, which
    // would leave the ticket blocked with nothing to wake it.
    const live = await deps.reader.issueLive(ticket);
    if (live === null) return no(`ticket #${ticket} could not be read`);
    if (live.state !== "open") return no(`ticket #${ticket} is closed`);
    if (live.assignees.length > 0) return no(`ticket #${ticket} is assigned to a person`);
    if (live.labels.includes(`${deps.loop}-blocked`)) return no(`ticket #${ticket} is blocked already`);
    const other = live.labels.find((label) => label.endsWith("-wip") && label !== `${deps.loop}-wip`);
    if (other !== undefined) return no(`ticket #${ticket} carries ${other}`);

    // The gate reads commits ahead of the base branch as work to recover, so a
    // loop left on the parked branch would be sent straight back to it.
    if (!deps.checkoutSafe()) return no("the checkout holds work that is not pushed");
    deps.detach();
    const drafted = !pr.isDraft;
    const summary = `PR #${pr.number} waits on ${wait.on}`;
    let failure = `PR #${pr.number} could not be made a draft`;
    try {
      if (drafted) deps.draft(pr.number);
      failure = `ticket #${ticket} could not be blocked`;
      deps.block({ ticket, pr: pr.number, condition: wait.condition, summary });
    } catch (error) {
      // Still claimed, so it must be a PR the loop shepherds again. A draft call
      // that failed may have landed all the same, so it takes the same way back.
      if (drafted) {
        try { deps.ready(pr.number); } catch (undo) { deps.log(`PR #${pr.number} may still be a draft: ${message(undo)}`); }
      }
      return no(`${failure}: ${message(error)}`);
    }
    // `blocked:` leads, because the push is mirrored on the ticket as its block
    // record (`claims/block-reason.ts`). The blocker's own words come below it,
    // where their vocabulary cannot change which kind of block it reads as.
    const said = state.blocker?.summary ? `\n\n${state.blocker.summary}` : "";
    try {
      await deps.notify([
        "push", "--kind", "ticket-blocked", "--priority", "normal", "--ticket", String(ticket),
        "--occurrence", `pr-parked:${pr.number}:${state.since}`,
        "--subject", `Ticket #${ticket} blocked`,
        "--body", `blocked: ${summary}. The loop takes other work and resumes on its own when that clears.${said}`,
      ]);
    } catch (error) {
      deps.log(`#${ticket} is parked, but the push failed: ${message(error)}`);
    }
    return { parked: true, why: `ticket #${ticket} is parked: ${summary}` };
  } catch (error) {
    return no(message(error));
  }
}

/* --------------------------------------------------------------------------
 * The real reads and writes, each bounded, and the CLI.
 * ----------------------------------------------------------------------- */

function run(command: string, args: string[], env: Record<string, string | undefined>, cwd: string): string {
  const out = spawnSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  const what = `${command} ${args.slice(0, 3).join(" ")}`;
  if (out.error) throw new Error(`${what}: ${out.error.message}`);
  if (out.status !== 0) throw new Error(`${what} exited ${out.status ?? out.signal}: ${(out.stderr ?? "").trim()}`);
  return out.stdout;
}

function gh(args: string[], env: Record<string, string | undefined>, cwd: string, { repeatable = false } = {}): string {
  const call = (timeoutMs: number) => ghSync(args, { cwd, env, timeoutMs });
  let ran = call(60_000);
  // Ended by this side, so it may have landed or not: a call that sets a state
  // is safe to repeat, and the second answer says which state it is in.
  // Shorter, because ralph.sh ends this whole command after 300 s, and the way
  // back out of a draft has to fit in that as well.
  if (repeatable && ran.outcome === "unknown") ran = call(20_000);
  if (ran.outcome === "ok") return ran.stdout;
  // The reason of a call that was ended names the call already.
  throw new Error(ran.outcome === "unknown" ? (ran.reason ?? "") : `gh ${args.slice(0, 3).join(" ")} failed: ${ran.reason}`);
}

/** An unreadable config is a project like before: the wait is then judged by this repository alone. */
function ticketsElsewhere(cwd: string): string | null {
  try {
    return issuesElsewhere(loadProjectConfig(cwd));
  } catch {
    return null;
  }
}

export function defaultDeps(env: Record<string, string | undefined>, cwd: string): ParkBlockedDeps {
  const repo = readProjectRepo(cwd);
  const inRepo = repo === null ? [] : ["-R", repo];
  const base = `origin/${env.RALPH_BASE_BRANCH?.trim() || "main"}`;
  return {
    loop: currentLoop(),
    repo,
    elsewhere: ticketsElsewhere(cwd),
    parks: () => listStore(configuredParkStorePath(env, cwd)),
    prs: () => {
      const listed: unknown = JSON.parse(
        gh(["pr", "list", ...inRepo, "--state", "open", "--limit", "200", "--json", "number,isDraft,body,labels,headRefName"], env, cwd),
      );
      return Array.isArray(listed) ? (listed as PullRequest[]) : null;
    },
    reader: defaultParkReader(env, cwd),
    checkoutSafe: () =>
      run("git", ["status", "--porcelain", "--untracked-files=no"], env, cwd).trim() === "" &&
      run("git", ["rev-list", "--count", "HEAD", "--not", "--remotes"], env, cwd).trim() === "0",
    detach: () => void run("git", ["switch", "--detach", base], env, cwd),
    draft: (pr) => void gh(["pr", "ready", String(pr), "--undo", ...inRepo], env, cwd, { repeatable: true }),
    ready: (pr) => void gh(["pr", "ready", String(pr), ...inRepo], env, cwd, { repeatable: true }),
    block: (handOff) => {
      const file = join(cwd, ".ralph/logs/block-park.json");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(handOff));
      try {
        run(process.execPath, [join(RALPH_HOME, "tracker/tracker.ts"), "blocked", String(handOff.ticket)], env, cwd);
      } finally {
        // `blocked` deletes it once read; a refused swap must not leave it for the next iteration.
        rmSync(file, { force: true });
      }
    },
    notify: defaultNotify(env, cwd),
    log: (line) => console.log(`park-blocked-pr: ${line}`),
  };
}

export async function main(argv: string[], env: Record<string, string | undefined> = process.env, cwd = process.cwd()): Promise<number> {
  const [name, value, ...rest] = argv;
  if (rest.length > 0 || (name !== undefined && (name !== "--ticket" || !/^[1-9]\d*$/.test(value ?? "")))) {
    console.error("usage: park-blocked-pr.ts [--ticket N]");
    return 64;
  }
  const result = await parkBlockedPr(readState(join(cwd, STATE_RELATIVE_PATH)), value === undefined ? null : Number(value), defaultDeps(env, cwd));
  console.log(`park-blocked-pr: ${result.parked ? "" : "not parked, the backoff stands: "}${result.why}`);
  return result.parked ? 0 : 1;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      console.error(`park-blocked-pr: ${message(error)}`);
      process.exitCode = 1;
    },
  );
}
