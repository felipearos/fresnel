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
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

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
  /** Null on an event recorded before the loop knew its ticket (an iteration's start). */
  ticket: number | null;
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
    const named = text(raw.ticket);
    const ticket = named === null ? null : Number(named);
    const at = text(raw.at);
    const kind = text(raw.kind);
    const loop = text(raw.loop);
    if ((ticket !== null && !Number.isInteger(ticket)) || at === null || kind === null || loop === null) continue;
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) continue;
    const iteration = typeof raw.iteration === "number" && Number.isInteger(raw.iteration) ? raw.iteration : null;
    events.push({ kind, at, ms, loop, ticket, run: text(raw.run), iteration, outcome: text(raw.outcome) });
  }
  return events;
}

/** Every ledger event, ticketless ones included, oldest first. */
function ledgerEvents(commonDir: string): LedgerEvent[] {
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
      events.push(...kept.events);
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
    // A cancelled build's check reads `fail` on GitHub, but nothing in it failed.
    const red = outcome !== "cancelled" && Array.isArray(raw.checks) ? raw.checks.filter((check) => isObject(check) && check.state === "fail" && text(check.name) !== null) : [];
    const failed = red.map((check) => text((check as Record<string, unknown>).name)!);
    const failedUrl = red.map((check) => webUrl(text((check as Record<string, unknown>).url))).find((url) => url !== null) ?? null;
    out.push({ pr, mode, outcome, endedAt: new Date(endedMs).toISOString(), seconds: count(raw.elapsedSeconds), failed, failedUrl });
  }
  return out;
}

/** A link the menu may open: an absolute http(s) URL, else null. */
function webUrl(value: string | null): string | null {
  if (value === null) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** One iteration with the ticket it worked, once known. */
interface Span extends TicketIterationView {
  ticket: number | null;
  startMs: number;
  /** When it stopped: its end, else the loop's next start (it died unrecorded), else null while it runs. */
  untilMs: number | null;
}

/**
 * Every iteration in the ledger, start paired with end by loop, run and
 * iteration number, as `iterationSpans` in `loop/speed.ts` pairs them. The
 * ticket is the end's, else the start's, else the loop's open claim at the
 * time: `ralph.sh` records an iteration's start before the session claims,
 * so the iteration that claims a ticket starts ticketless.
 */
function spansOf(events: readonly LedgerEvent[]): Span[] {
  const spans: Span[] = [];
  const open = new Map<string, Span>();
  const claims = new Map<string, number[]>();
  const held = (loop: string): number | null => claims.get(loop)?.at(-1) ?? null;
  for (const event of events) {
    const key = `${event.loop}\u0000${event.run ?? ""}\u0000${event.iteration ?? ""}`;
    if (event.kind === "iteration-start") {
      const span: Span = {
        loop: event.loop,
        iteration: event.iteration,
        startedAt: event.at,
        startMs: event.ms,
        endedAt: null,
        outcome: null,
        ticket: event.ticket,
        untilMs: null,
      };
      open.set(key, span);
      spans.push(span);
    } else if (event.kind === "iteration-end") {
      const span = open.get(key);
      if (span === undefined) continue;
      open.delete(key);
      span.endedAt = event.at;
      span.untilMs = event.ms;
      span.outcome = event.outcome;
      span.ticket = event.ticket ?? span.ticket ?? held(event.loop);
    } else if (event.ticket !== null) {
      const others = (claims.get(event.loop) ?? []).filter((ticket) => ticket !== event.ticket);
      if (event.kind === "claimed") claims.set(event.loop, [...others, event.ticket]);
      else if (CLOSES_CLAIM.has(event.kind)) claims.set(event.loop, others);
    }
  }
  // An iteration with no end ran until its loop's next one began; only a
  // loop's newest can still be running, and it works the loop's open claim.
  const byLoop = new Map<string, Span[]>();
  for (const span of spans) byLoop.set(span.loop, [...(byLoop.get(span.loop) ?? []), span]);
  for (const [loop, list] of byLoop) {
    list.forEach((span, index) => {
      if (span.endedAt !== null) return;
      const next = list[index + 1];
      if (next !== undefined) span.untilMs = next.startMs;
      else span.ticket ??= held(loop);
    });
  }
  return spans;
}

/** Where a ticket's trail starts: its claim, else the window's floor. */
interface ClaimWindow {
  sinceMs: number;
  claimedAt: string | null;
}

/**
 * The claim each trail starts at, from the claiming loop's events when the
 * frontier names one. A claim closes the way `loop/speed.ts` closes one
 * (`CLOSES_CLAIM`): handed off, merged, released or blocked. The next claim
 * after a close starts a fresh trail; a claim while one is open (a loop
 * restarting on the ticket) keeps the count. With no claim since the last
 * close, the last trail still stands.
 */
function claimWindow(events: readonly LedgerEvent[], ticket: number, loop: string | null, floorMs: number): ClaimWindow {
  let since: number | null = null;
  let closed = false;
  for (const event of events) {
    if (event.ticket !== ticket || (loop !== null && event.loop !== loop)) continue;
    if (CLOSES_CLAIM.has(event.kind)) closed = true;
    else if (event.kind === "claimed" && (since === null || closed)) {
      since = event.ms;
      closed = false;
    }
  }
  return since === null ? { sinceMs: floorMs, claimedAt: null } : { sinceMs: since, claimedAt: new Date(since).toISOString() };
}

/** A worktree's path with symlinks resolved, so one checkout reached two ways is read once. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The trail of every ticket in the frontier's in-flight bucket. Null when
 * there is no frontier view to say which tickets those are. When the PR read
 * failed (`prs` null), no wait can be tied to a ticket: `bounces` is null,
 * unknown, rather than a zero nobody measured.
 */
export function readTicketTrails(
  frontier: FrontierRead,
  root: string,
  worktrees: readonly string[],
  nowMs: number = Date.now(),
): TicketTrailView[] | null {
  const view = frontier.view;
  if (view == null) return null;
  const holders = new Map(view.inFlight.map((ticket) => [ticket.number, ticket.loop ?? null]));
  if (holders.size === 0) return [];
  const commonDir = commonDirOf(root);
  const events = commonDir === null ? [] : ledgerEvents(commonDir);
  const spans = spansOf(events);
  const prsKnown = frontier.prs != null;
  const prOf = new Map<number, number>();
  // The ticket's newest PR, merged or not: a ticket still in flight after its
  // PR merged keeps the waits that got it there.
  for (const pull of frontier.prs ?? []) if (holders.has(pull.issue)) prOf.set(pull.issue, pull.pr);

  const floor = nowMs - TRAIL_WINDOW_MS;
  const windows = new Map([...holders].map(([ticket, loop]) => [ticket, claimWindow(events, ticket, loop, floor)]));
  const oldest = Math.min(...[...windows.values()].map((window) => window.sinceMs));
  const dirs = [...new Set(worktrees.map(realPath))];
  const waits = prOf.size === 0 ? [] : dirs.flatMap((worktree) => waitsIn(worktree, new Set(prOf.values()), oldest));

  return [...holders]
    .sort(([a], [b]) => a - b)
    .map(([issue, loop]): TicketTrailView => {
      const { sinceMs, claimedAt } = windows.get(issue)!;
      const pr = prOf.get(issue);
      const mine = waits
        .filter((wait) => wait.pr === pr && Date.parse(wait.endedAt) >= sinceMs)
        .sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
      // An iteration counts when it worked this ticket and started after the
      // claim, or was still running at it: the claiming one started a moment
      // before. One that died unrecorded before the claim is an earlier try.
      const iterations = spans
        .filter((span) => span.ticket === issue && (loop === null || span.loop === loop))
        .filter((span) => span.startMs >= sinceMs || span.untilMs === null || (span.endedAt !== null && span.untilMs >= sinceMs))
        .sort((a, b) => a.startMs - b.startMs)
        .map(({ ticket: _ticket, startMs: _startMs, untilMs: _untilMs, ...iteration }) => iteration);
      return {
        issue,
        claimedAt,
        iterations,
        waits: mine,
        bounces: prsKnown ? mine.filter((wait) => wait.mode === "ci" && wait.outcome === "red").length : null,
      };
    });
}
