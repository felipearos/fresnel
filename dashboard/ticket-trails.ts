/**
 * How each in-flight ticket has gone since its claim: the iterations a loop
 * ran on it and every wait on its pull request, so the pipeline can say "on
 * iteration 3, bounced off CI twice" without anyone opening a log.
 *
 * Two sources, both files the harness already writes, read by filesystem
 * calls alone (the dashboard starts no process for them; see
 * `dashboard/read-only.test.ts`):
 *
 * - the speed ledger, `<git-common-dir>/ralph/speed/<loop>.jsonl`
 *   (`loop/speed.ts`): `claimed`, `iteration-start` and `iteration-end` per
 *   ticket;
 * - the wait results `ralph.sh` files under each worktree's `.ralph/logs`
 *   (`pr-wait-<iteration key>-<round>.json`, the same files the CI-wait
 *   medians in `ci-health.ts` read): one per CI or merge wait, with its
 *   outcome and checks.
 *
 * A CI wait that comes back `red` is a bounce: the supervisor hands the PR to
 * a fresh session in the same iteration to fix it (`await_pr` in `ralph.sh`).
 *
 * Any file that cannot be read or parsed is skipped: the trail is a hint on a
 * chip, and a torn line must cost that line, not the read.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { commonDirOf, WAIT_LOG_DIR, WAIT_RESULT } from "./ci-health";
import { count, DAY_MS, isObject, text } from "./ci-health-fold";
import type { FrontierRead, TicketIterationView, TicketTrailView, TicketWaitView } from "./contracts";

/** Mirrors `speedDir` in `loop/speed.ts`: the ledger lives in the git common directory. */
export const SPEED_RELATIVE_PATH = join("ralph", "speed");

/** How far back a wait is read when the ledger holds no claim to start from. */
export const TRAIL_WINDOW_MS = 14 * DAY_MS;

/** Mirrors `CLOSES_CLAIM` in `loop/speed.ts`: the kinds that end a claim's run on a ticket. */
export const CLOSES_CLAIM: ReadonlySet<string> = new Set(["handed-off", "merged", "released", "blocked"]);

interface LedgerEvent {
  kind: string;
  at: string;
  ms: number;
  loop: string;
  ticket: number;
  run: string | null;
  iteration: number | null;
  outcome: string | null;
}

/**
 * Each ledger file's parsed events, kept while its size and mtime stand. The
 * ledger is append-only and read on every snapshot poll, so an unchanged file
 * is not parsed again; a changed one is parsed whole, which is what a torn or
 * rewritten file needs anyway.
 */
const ledgerCache = new Map<string, { size: number; mtimeMs: number; events: LedgerEvent[] }>();

function parseLedger(body: string): LedgerEvent[] {
  const events: LedgerEvent[] = [];
  for (const line of body.split("\n")) {
    if (line === "") continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(raw)) continue;
    const ticket = Number(text(raw.ticket));
    const at = text(raw.at);
    const kind = text(raw.kind);
    const loop = text(raw.loop);
    if (!Number.isInteger(ticket) || at === null || kind === null || loop === null) continue;
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) continue;
    const iteration = typeof raw.iteration === "number" && Number.isInteger(raw.iteration) ? raw.iteration : null;
    events.push({ kind, at, ms, loop, ticket, run: text(raw.run), iteration, outcome: text(raw.outcome) });
  }
  return events;
}

/** The ledger's events for the tickets asked about, oldest first. */
function ledgerEvents(commonDir: string, tickets: ReadonlySet<number>): LedgerEvent[] {
  const dir = join(commonDir, SPEED_RELATIVE_PATH);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const events: LedgerEvent[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      const { size, mtimeMs } = statSync(path);
      let kept = ledgerCache.get(path);
      if (kept === undefined || kept.size !== size || kept.mtimeMs !== mtimeMs) {
        kept = { size, mtimeMs, events: parseLedger(readFileSync(path, "utf8")) };
        ledgerCache.set(path, kept);
      }
      for (const event of kept.events) if (tickets.has(event.ticket)) events.push(event);
    } catch {
      continue;
    }
  }
  return events.sort((a, b) => a.ms - b.ms);
}

/** Every wait result on the PRs asked about under one worktree, ended at or after `sinceMs`. */
function waitsIn(worktree: string, prs: ReadonlySet<number>, sinceMs: number): TicketWaitView[] {
  let names: string[];
  try {
    names = readdirSync(join(worktree, WAIT_LOG_DIR));
  } catch {
    return [];
  }
  const out: TicketWaitView[] = [];
  for (const name of names) {
    if (!WAIT_RESULT.test(name)) continue;
    const path = join(worktree, WAIT_LOG_DIR, name);
    let raw: unknown;
    let endedMs: number;
    try {
      // The mtime first: most files are older than any claim, and need no parse.
      endedMs = statSync(path).mtimeMs;
      if (endedMs < sinceMs) continue;
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    if (!isObject(raw)) continue;
    const pr = Number(text(raw.pr));
    const mode = raw.mode === "ci" || raw.mode === "merge" ? raw.mode : null;
    const outcome = text(raw.outcome);
    if (!prs.has(pr) || mode === null || outcome === null) continue;
    const red = Array.isArray(raw.checks) ? raw.checks.filter((check) => isObject(check) && check.state === "fail" && text(check.name) !== null) : [];
    const failed = red.map((check) => text((check as Record<string, unknown>).name)!);
    const failedUrl = red.map((check) => text((check as Record<string, unknown>).url)).find((url) => url !== null) ?? null;
    out.push({ pr, mode, outcome, endedAt: new Date(endedMs).toISOString(), seconds: count(raw.elapsedSeconds), failed, failedUrl });
  }
  return out;
}

/** The iterations since the claim, start paired with end by loop, run and iteration number. */
function iterationsOf(events: readonly LedgerEvent[]): TicketIterationView[] {
  const out: (TicketIterationView & { key: string })[] = [];
  for (const event of events) {
    const key = `${event.loop}\u0000${event.run ?? ""}\u0000${event.iteration ?? ""}`;
    if (event.kind === "iteration-start") {
      out.push({ key, loop: event.loop, iteration: event.iteration, startedAt: event.at, endedAt: null, outcome: null });
    } else if (event.kind === "iteration-end") {
      const open = [...out].reverse().find((entry) => entry.key === key && entry.endedAt === null);
      if (open !== undefined) {
        open.endedAt = event.at;
        open.outcome = event.outcome;
      }
    }
  }
  return out.map(({ key: _key, ...iteration }) => iteration);
}

/**
 * The trail of every ticket in the frontier's in-flight bucket. Null when
 * there is no frontier view to say which tickets those are.
 */
export function readTicketTrails(
  frontier: FrontierRead,
  root: string,
  worktrees: readonly string[],
  nowMs: number = Date.now(),
): TicketTrailView[] | null {
  const view = frontier.view;
  if (view == null) return null;
  const tickets = new Set(view.inFlight.map((ticket) => ticket.number));
  if (tickets.size === 0) return [];
  const commonDir = commonDirOf(root);
  const events = commonDir === null ? [] : ledgerEvents(commonDir, tickets);
  const prOf = new Map<number, number>();
  // The ticket's newest PR, merged or not: a ticket still in flight after its
  // PR merged keeps the waits that got it there.
  for (const pull of frontier.prs ?? []) if (tickets.has(pull.issue)) prOf.set(pull.issue, pull.pr);

  // The claim each trail starts at. A claim closes the way `loop/speed.ts`
  // closes one (`CLOSES_CLAIM`): handed off, merged, released or blocked. The
  // next claim after a close starts a fresh trail; a claim while one is open
  // (a loop restarting on the ticket) keeps the count. With no claim since the
  // last close, the last trail still stands.
  const claimMs = new Map<number, number>();
  const closed = new Set<number>();
  for (const event of events) {
    if (CLOSES_CLAIM.has(event.kind)) closed.add(event.ticket);
    else if (event.kind === "claimed" && (!claimMs.has(event.ticket) || closed.has(event.ticket))) {
      claimMs.set(event.ticket, event.ms);
      closed.delete(event.ticket);
    }
  }
  const floor = nowMs - TRAIL_WINDOW_MS;
  const sinceOf = (ticket: number) => claimMs.get(ticket) ?? floor;
  const oldest = Math.min(...[...tickets].map(sinceOf));
  const waits = [...new Set(worktrees)].flatMap((worktree) => waitsIn(worktree, new Set(prOf.values()), oldest));

  return [...tickets]
    .sort((a, b) => a - b)
    .map((issue): TicketTrailView => {
      const since = sinceOf(issue);
      const pr = prOf.get(issue);
      const mine = waits
        .filter((wait) => wait.pr === pr && Date.parse(wait.endedAt) >= since)
        .sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
      const claimed = claimMs.get(issue);
      return {
        issue,
        claimedAt: claimed === undefined ? null : new Date(claimed).toISOString(),
        iterations: iterationsOf(events.filter((event) => event.ticket === issue && event.ms >= since)),
        waits: mine,
        bounces: mine.filter((wait) => wait.mode === "ci" && wait.outcome === "red").length,
      };
    });
}
