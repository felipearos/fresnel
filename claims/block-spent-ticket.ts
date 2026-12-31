#!/usr/bin/env bun
/**
 * Block the ticket a coder spent its whole backoff budget on, so that no other
 * loop waits the same hours on it again.
 *
 * Why it exists: a spent budget stops the loop, but a ticket with no pull
 * request kept `ready-for-agent`. The dead loop's lease then lapsed, and the
 * next coder claimed the ticket and waited the same six hours (#1413).
 *
 * `ralph.sh` runs this for a coder once the stop is recorded. It swaps
 * `<loop>-wip` for `<loop>-blocked`, and only when all of it is known: the
 * wait was on no pull request, the ticket is the one this run still holds, it
 * is open and claimed by this loop, and no open pull request carries it. A
 * `ci:` blocker is left alone, because a red check is not the ticket's fault.
 * Whatever cannot be read leaves the label: the ticket then goes back to the
 * queue as it always did.
 *
 *   block-spent-ticket.ts --event backoff-exhausted|backoff-exhausted-shared
 *
 * Exit 0: labelled. 1: the label was left, or its write failed, with the reason
 * printed. 64: usage.
 */
import { join } from "node:path";

import {
  frontierTracker,
  linkIssuePullRequests,
  linkKeyedPullRequests,
  type LiveIssue,
  type OpenPullRequestHead,
  readLiveIssue,
} from "../frontier/next-tasks";
import { type BackoffState, type LeaseRead, readLeaseTicket, readState, STATE_RELATIVE_PATH } from "../loop/backoff";
import { boundedRun, isStopped, stoppedReason } from "../loop/bounded-run";
import { projectRoot, RALPH_HOME } from "../loop/paths";
import { loadProjectConfig } from "../loop/project-config";
import { ghText } from "../tracker/command";
import { type IssueComment, latestBlockReason, rescuableBlock } from "./block-reason";
import { currentLoop, loopRoster, stuckLabelFor, wipLabelFor } from "./loop-name";

export const EVENTS = ["backoff-exhausted", "backoff-exhausted-shared"] as const;
export type ExhaustedEvent = (typeof EVENTS)[number];

/** For each of the three reads and two writes: `ralph.sh` ends the whole run after 180 s. */
const STEP_TIMEOUT_MS = 30_000;
const GRACE_MS = 2_000;

export interface BlockSpentDeps {
  loop: string;
  role: string | undefined;
  state: () => BackoffState | null;
  lease: () => LeaseRead;
  live: (ticket: number) => Promise<LiveIssue>;
  /** This repository's open pull requests that carry the ticket, drafts too. Throws when unread, like `live`. */
  openPrs: (ticket: number) => Promise<number[]>;
  /** The ticket's comments. Throws when unread. */
  comments: (ticket: number) => Promise<IssueComment[]>;
  /** Both writes throw on failure. */
  comment: (ticket: number, body: string) => Promise<void>;
  block: (ticket: number) => Promise<void>;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const giveBack = (loop: string): string =>
  `To give it back, remove \`${stuckLabelFor(loop)}\` or let the triager's Rescue change the ticket; restarting the loop is not enough.`;

/**
 * The block record. The blocker's own words stay off the first line, which is
 * what `claims/block-reason.ts` reads the kind of block from: a summary that
 * says "flaky" there would keep the ticket from the triager's Rescue.
 */
const blockComment = (loop: string, summary: string | undefined): string =>
  [
    `blocked: loop ${loop} stopped on this ticket, whose waiting budget is spent and which has no pull request.`,
    ...(summary ? [`It waited on: ${summary}`] : []),
    giveBack(loop),
  ].join("\n\n");

/** Whether the ticket already says, since the wait began, why it is blocked. A read that fails is a no: saying it twice costs less than never. */
async function saysWhy(ticket: number, since: string, deps: BlockSpentDeps): Promise<boolean> {
  try {
    const recent = (await deps.comments(ticket)).filter((each) => Date.parse(each.createdAt ?? "") >= Date.parse(since));
    return rescuableBlock(latestBlockReason(recent));
  } catch {
    return false;
  }
}

/** Block the ticket the budget was spent on. Never throws: every failure is an answer. */
export async function blockSpentTicket(event: ExhaustedEvent, deps: BlockSpentDeps): Promise<{ blocked: boolean; why: string }> {
  const left = (why: string) => ({ blocked: false, why: `label left: ${why}` });
  const { loop } = deps;
  let doing = "the local state could not be read";
  try {
    if (deps.role !== "coder") return left(`this loop's role is ${deps.role || "not set"}, not coder`);
    const state = deps.state();
    if (state === null) return left("no backoff state could be read");
    if (state.pr !== null) return left(`the wait was on PR #${state.pr}`);
    const ticket = state.ticket ?? null;
    if (ticket === null) return left("the backoff state names no ticket");
    const { blocker } = state;
    if (blocker?.key.startsWith("ci:")) return left(`#${ticket} waited on CI (${blocker.key}), not on itself`);
    const lease = deps.lease();
    if (lease === "unread") return left("this run's lease could not be read");
    if (lease.ticket !== ticket) return left(`this run holds ${lease.ticket === null ? "no lease" : `a lease on #${lease.ticket}`}, not one on #${ticket}`);

    doing = `ticket #${ticket} could not be read`;
    const live = await deps.live(ticket);
    if (live.state !== "open") return left(`ticket #${ticket} is ${live.state ?? "in an unknown state"}`);
    const wip = wipLabelFor(loop);
    if (!live.labels.some((label) => label.name === wip)) return left(`ticket #${ticket} does not carry ${wip}`);
    const sibling = live.siblingPullRequests?.[0];
    if (sibling !== undefined) return left(`ticket #${ticket} has open PR ${sibling}`);
    doing = "the open pull requests could not be read";
    const [pr] = await deps.openPrs(ticket);
    if (pr !== undefined) return left(`ticket #${ticket} has open PR #${pr}`);

    // Rescue never offers a block without a reason on the ticket, so it is there
    // before the label. The shared event raises no alert; the other's alert is
    // mirrored on the ticket, but not always: pushes off, its cap, a refusal.
    if (event === "backoff-exhausted-shared" || !(await saysWhy(ticket, state.since, deps))) {
      doing = `the reason could not be written on ticket #${ticket}`;
      await deps.comment(ticket, blockComment(loop, blocker?.summary));
    }
    try {
      await deps.block(ticket);
    } catch (error) {
      // Two label writes: the first may have landed, so this is no "label left".
      return { blocked: false, why: `ticket #${ticket} may still be ${wip}, blocking it failed: ${message(error)}` };
    }
    return { blocked: true, why: `ticket #${ticket} is now ${stuckLabelFor(loop)}. ${giveBack(loop)}` };
  } catch (error) {
    return left(`${doing}: ${message(error)}`);
  }
}

/* --------------------------------------------------------------------------
 * The real reads and writes, each bounded, and the CLI.
 * ----------------------------------------------------------------------- */

/**
 * `readLiveIssue` makes several calls and waits out a throttle between them,
 * which can outlast this whole run, so the read is bounded as one.
 */
async function within<T>(read: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${timeoutMs / 1000}s`)), timeoutMs);
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function defaultDeps(
  env: Record<string, string | undefined>,
  cwd: string,
  { timeoutMs = STEP_TIMEOUT_MS, graceMs = GRACE_MS, trackerCli = join(RALPH_HOME, "tracker/tracker.ts") } = {},
): BlockSpentDeps {
  const tracker = async (...args: string[]): Promise<void> => {
    const { stderr, end } = await boundedRun(process.execPath, [trackerCli, ...args], { cwd, env: env as NodeJS.ProcessEnv, timeoutMs, graceMs });
    if (end.how === "exited" && end.code === 0) return;
    const what = `tracker.ts ${args[0]}`;
    if (isStopped(end)) throw new Error(`${what} ${stoppedReason(end)}; it may have landed`);
    if (end.how === "not-started") throw new Error(`${what} did not start: ${end.message}`);
    throw new Error(`${what} exited ${end.code ?? end.signal}: ${stderr.trim()}`);
  };
  return {
    loop: currentLoop(env),
    role: env.RALPH_LOOP_ROLE?.trim(),
    state: () => readState(join(cwd, STATE_RELATIVE_PATH)),
    lease: () => readLeaseTicket(env, cwd),
    live: (ticket) => within(readLiveIssue(ticket), timeoutMs),
    // As `readRepoCapPulls` (`frontier/next-tasks.ts`) reads and links them.
    openPrs: async (ticket) => {
      const { repo } = loadProjectConfig(cwd);
      const tickets = frontierTracker();
      const github = tickets.kind === "github";
      const fields = `number,headRefName,body${github ? ",closingIssuesReferences" : ""}`;
      const listed = await ghText({ cwd, env: env as NodeJS.ProcessEnv, timeoutMs, graceMs })(
        ["pr", "list", "--repo", repo, "--state", "open", "--limit", "1000", "--json", fields],
      );
      const prs = JSON.parse(listed) as OpenPullRequestHead[];
      const linked = github
        ? linkIssuePullRequests(prs, { issues: tickets.issueRepo ?? repo, pulls: repo }, loopRoster())
        : linkKeyedPullRequests(prs, tickets.ref(ticket).replace(/-\d+$/, ""), loopRoster());
      return linked.filter((pr) => pr.closingIssuesReferences.some((ref) => ref.number === ticket)).map((pr) => pr.number);
    },
    comments: (ticket) => within(frontierTracker().comments(ticket), timeoutMs),
    comment: (ticket, body) => tracker("comment", String(ticket), "--body", body),
    block: (ticket) => tracker("blocked", String(ticket)),
  };
}

export async function main(argv: string[], env: Record<string, string | undefined> = process.env, cwd = projectRoot()): Promise<number> {
  const event = EVENTS.find((each) => each === argv[1]);
  if (argv.length !== 2 || argv[0] !== "--event" || event === undefined) {
    console.error(`usage: block-spent-ticket.ts --event ${EVENTS.join("|")}`);
    return 64;
  }
  let result: { blocked: boolean; why: string };
  try {
    result = await blockSpentTicket(event, defaultDeps(env, cwd));
  } catch (error) {
    // A checkout that cannot say which loop it is.
    result = { blocked: false, why: `label left: ${message(error)}` };
  }
  // One line, whatever a failed command printed: `ralph.sh` logs it as one.
  console.log(`block-spent-ticket: ${result.why.replace(/\s+/g, " ").trim()}`);
  return result.blocked ? 0 : 1;
}

if (import.meta.main) {
  // `exit`, not `exitCode`: a read given up on may still have a `gh` running,
  // which would hold this process open past its answer.
  process.exit(await main(process.argv.slice(2)));
}
