#!/usr/bin/env bun
/**
 * The ci-doctor's intake gate — block until CI has one case worth a model turn.
 *
 * Same contract as `frontier/frontier-gate.ts`, and for the same reason: a supervisor
 * that spawns an iteration to be told there is nothing wrong with CI burns a
 * whole fresh-context turn and then stops. The doctor's version of that is
 * worse, because healthy CI is the NORMAL state — most polls of a working
 * project must cost nothing at all. So this file answers the question without
 * a model, and hands over at most one case.
 *
 * Three things bound it, and each exists because the doctor polls forever:
 *
 * 1. A **case lease** (`case-lease.ts`). The case is not a GitHub object — a
 *    confirmed flake has no issue yet — so two doctors on one store would
 *    otherwise be handed the same flake. The lease is taken here, before the
 *    handover, and renewed by the supervisor's heartbeat for as long as the
 *    iteration runs (`roles/role-leases.ts`).
 * 2. A **GitHub budget** (`gh-budget.ts`). Twelve calls per idle hour, spent
 *    through three fifteen-minute cadences, persisted in the store so a
 *    restarted doctor does not get a fresh allowance.
 * 3. **Infra cases start no iteration.** A Buildkite agent that cannot boot, a
 *    build that sat scheduled for half an hour, a required check outside
 *    Buildkite red across the whole repo: the doctor has no operator token and
 *    the spec gives it none. Those are pushed once per signature as
 *    `ci-incident` and recorded in the store, and the gate keeps waiting.
 *
 * READ-ONLY of GitHub and of the repository, as the coder's gate's polls are
 * (it claims only the ticket it reports, #5), with one exception: the retry (`retry.ts`) re-runs one flaky failed job — on
 * Buildkite with the retry token, on a GitHub Actions project (#52) through
 * gh's own auth (`repos/<repo>/actions/jobs/<id>/rerun`), under the same
 * `ciDoctor.retry` ceilings either way. It does write the store — the lease, the scan and the budget are all store writes —
 * because the store is the doctor's own scratch record, not the project.
 *
 * The wait is the gate runner's (`loop/gate-runner.ts`, #315/#320): it
 * honours the control inbox, hands back for a secret re-read, stops when its
 * supervisor is gone, prints every line for the operator and writes the
 * outcome file `ralph.sh` reads, so the doctor's wait cannot drift from the
 * other roles'. This file answers one
 * poll: the verdict, the wait it chose (jittered, or what a throttled read
 * asked for) and the retry line worth printing.
 *
 * Usage:
 *   ci-doctor/gate.ts <poll-seconds>   wait until there is a case, then exit 0
 *   ci-doctor/gate.ts --once           report the verdict now; 0 case, 1 none, 2 broken
 */
import {
  CHECK_CASE_PREFIX,
  MANAGED_STATES,
  checkIncidents,
  rejectionStands,
  type CheckReading,
} from "./classify";
import { heldElsewhere, takeCaseLease, type Holder } from "./case-lease";
import { ticketsGh, type Gh } from "./gh";
import {
  PARKED,
  REGISTRY,
  affordable,
  due,
  ledgerAt,
  ledgerOf,
  spend,
  type Cadence,
} from "./gh-budget";
import { readStore, storePathFromGit, subjectOf, utcDay, weigh, withStore, type Case, type CiHealthStore, type GhLedger } from "./store";
import { markerIndex } from "./unpark-marker";
import {
  Buildkite,
  configuredPipeline,
  resolveOrg,
  tokenFrom,
} from "../ci/bk-log";
import { unreadOf } from "../frontier/github-rate-limit";
import { UNNAMED_SOURCE, type Unread } from "../loop/gate-blind";
import { runGhForLogs } from "../ci/gh-actions-log";
import type { Gh as SyncGh } from "../ci/pr-wait";
import { roleDescriptor } from "../roles/roles";
import type { GhRun } from "../tracker/command";
import { projectRoot } from "../loop/paths";
import { loadProjectConfig } from "../loop/project-config";
import { push } from "../loop/push-notification";
import { loopsWithRole } from "../models/roster";
import { actionsSource, isActionsProject } from "./actions-source";
import { retryOnce, type RetryResult } from "./retry";
import { projectCi, retryWiring } from "./retry-wiring";
import { jittered, throttleWaitSeconds } from "./wait-policy";
import { GitFacts, NO_ACTIONS_CHECKS, defaultScanOptions, gitIn, scan } from "./scan";
import { gateMain, projectHeld, realWorld, type GateDefinition, type PollAnswer, type PollContext, type WorkFields } from "../loop/gate-runner";
/**
 * Deliberately `frontier/pull-requests.ts`'s `shepherdable` rather than a second
 * implementation: a doctor that read pull-request ownership differently from
 * the coders' gate would shepherd a coder's PR, or abandon its own.
 */
import { shepherdable } from "../frontier/pull-requests";
import { blockReasonOf, latestBlockReason, type BlockKind, type BlockReason, type IssueComment } from "../claims/block-reason";

/** The doctor's own pull requests and claims, on a cadence of their own. */
export const OWN: Cadence = { key: "own", everySeconds: 900 };

/** A pull request, as the shepherd probe needs it (`frontier/frontier-gate.ts`'s shape). */
export interface PullRequest {
  number: number;
  isDraft: boolean;
  body: string | null;
}

/** One `ci-health` issue, as the registry read returns it. */
export interface RegistryIssue {
  number: number;
  state: "OPEN" | "CLOSED" | string;
  labels: string[];
}

/**
 * A coder ticket parked on a flake, as the decision needs it. The block
 * comments it came from are read ONCE per park — a `gh` call each — so this is
 * persisted as a `parked:<n>` case and re-read from the store on every later
 * poll rather than re-fetched. The case goes when the parked search no longer
 * lists the ticket, so a ticket parked again is judged by its new block (#640).
 */
export interface ParkedTicket {
  number: number;
  /** The loop whose `-blocked` label it carries. */
  loop: string;
  /** The test id the block record names, when it names one. */
  testId: string | null;
  /**
   * What the ticket is parked ON, as `parkedFrom` reads its newest block
   * record: `"flake"`, `"migration"`, `"other"` or `"unknown"`. A string
   * rather than `BlockKind` because it is not that enum — see `Case.parkedOn`.
   * Absent on a case written before #163, which is why the flake count below
   * falls back to `testId !== null` for one.
   */
  parkedOn?: string;
}

export interface Probes {
  loop: string;
  /**
   * The ci-health store, after this poll's scan. There is deliberately no
   * clock here: freshness is the store's business and holding is the lease's,
   * so a decision made from one store is the same decision at any time.
   */
  store: CiHealthStore;
  /** Open pull requests, or null when they could not be read. */
  prs: PullRequest[] | null;
  /** The `ci-health` registry, or null when it could not be read. */
  registry: RegistryIssue[] | null;
  /** Coder tickets parked on a flake, or null when the search could not be run. */
  parked: ParkedTicket[] | null;
  /** Case keys another doctor holds. */
  held: readonly string[];
  /** GitHub throttled a read this poll. */
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
}

export interface Verdict {
  work: boolean;
  why: string;
  /**
   * The case key to lease before the handover, or null when the case is not a
   * store case: a pull request is claimed by its provenance line and a ticket
   * by its `-wip` label, and leasing either would be a second claim on one
   * thing.
   */
  key: string | null;
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
  /**
   * What the supervisor reads off the outcome file (#316): the PR its backoff
   * watches and whether this loop already holds the work. Absent on a store
   * case (regression, parked ticket, flake), which carries neither mark.
   */
  fields?: WorkFields;
  /** What could not be read, for the blind-gate alert (#634); "not-asked" when no read was made. */
  unread?: Unread | "not-asked";
}

// `weigh` and `subjectOf` live in `./store`, beside the `cost72h` and the key
// grammar they read, so `known.ts` can rank cases the same way this gate does
// without importing a module that imports `../bk-log`. Re-exported for this
// module's own callers and tests.
export { subjectOf, weigh } from "./store";

const display = (loop: string): string => `${loop[0]?.toUpperCase() ?? ""}${loop.slice(1)}`;


const openIssues = (registry: readonly RegistryIssue[]): Set<number> =>
  new Set(registry.filter((issue) => issue.state === "OPEN").map((issue) => issue.number));

/** Cases in key order, so two doctors reading one store rank them alike. */
const casesOf = (store: CiHealthStore, kind: Case["kind"]): [string, Case][] =>
  Object.entries(store.cases)
    .filter(([, value]) => value.kind === kind)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * Has this `fixed` flake come back since its fix landed?
 *
 * `cost72h` cannot answer on its own: the window still holds the reds from
 * before the fix, and `mergeCases` only zeroes the cost of a managed case that
 * has fallen out of the window entirely. So the boundary is `fixedAt`, and a
 * case without one reads as "not known to have recurred" — see the field's
 * comment in `store.ts` for why that fails closed.
 */
export function recurred(value: Case): boolean {
  if (value.kind !== "flake" || value.state !== "fixed") return false;
  const boundary = value.fixedAt?.build;
  if (typeof boundary !== "number") return false;
  return value.evidence.some((seen) => seen.build > boundary);
}

/**
 * Is this infra case over — every build it names older than the start of
 * main's current green run?
 *
 * Only build evidence can say so. A check case (`infra:check:`) carries PRs,
 * not builds (`build: 0`), and is current for as long as the gate's latest PR
 * read still proposes it; the poll drops it once that read no longer does.
 */
export function recovered(value: Case, main: CiHealthStore["main"]): boolean {
  if (main.state !== "green" || value.evidence.length === 0) return false;
  return value.evidence.every((seen) => seen.build > 0 && seen.build < main.build);
}

/** Is this parked ticket something an iteration can act on now? */
export function actionable(ticket: ParkedTicket, store: CiHealthStore): { case: Case; key: string; state: string } | null {
  if (ticket.testId === null) return null;
  const key = `flake:${ticket.testId}`;
  const value = store.cases[key];
  if (value === undefined || value.kind !== "flake") return null;
  // Two openings, both from the spec: the flake it was parked on is FIXED, so
  // the ticket can go back to its loop; or the diagnosis is new, meaning this
  // doctor has confirmed the flake since and has not unparked this ticket for
  // it yet. `unparks` is the record that keeps either from repeating: a refused
  // ticket keeps its block label, so without it a fixed flake's ticket would
  // start a session every poll that could only be refused again (#640).
  if (store.cases[`parked:${ticket.number}`]?.unparks[key] !== undefined) return null;
  return value.state === "fixed" || value.state === "confirmed" ? { case: value, key, state: value.state } : null;
}

/**
 * The six priorities, first match wins, exactly as the ticket lists them.
 *
 * A probe that could not be read is a WAIT rather than a handover — an
 * iteration could not have done the work either — with two exceptions that
 * mirror `frontier/frontier-gate.ts`: an unreadable pull-request list never vetoes a
 * lower priority's positive answer, and neither does an unreadable parked
 * search. An unreadable REGISTRY does veto, because priority 3 outranks
 * everything local and cannot be evaluated without it.
 */
export function decide(probes: Probes): Verdict {
  const { store } = probes;
  // Before the ladder, not after it. A throttled poll starts NO iteration —
  // the spec is unqualified, and it is right: the model would be handed a
  // store whose GitHub half this gate could not refresh, and the priorities
  // most worth having (a regression with no issue, a ticket parked on a flake)
  // are exactly the ones read from GitHub.
  if (probes.rateLimited === true) {
    return {
      work: false,
      why: throttledWhy(probes.retryAfterSeconds ?? null),
      key: null,
      rateLimited: true,
      retryAfterSeconds: probes.retryAfterSeconds ?? null,
    };
  }
  const held = new Set(probes.held);
  const caveats: string[] = [];
  // Which cases were passed over only because somebody else has them. An idle
  // log that said "CI is healthy" while another doctor worked the one open
  // flake would be the single most misleading line this file can print.
  const blocked: string[] = [];
  const skipped = (key: string): boolean => {
    if (!held.has(key)) return false;
    blocked.push(key);
    return true;
  };

  if (probes.prs !== null) {
    const own = shepherdable(probes.prs, probes.loop);
    if (own !== null) {
      return {
        work: true,
        why: `${display(probes.loop)} PR #${own.number} to shepherd`,
        key: null,
        fields: { watchPr: own.number, held: true },
      };
    }
  } else {
    caveats.push("open PRs unreadable");
  }

  if (probes.registry === null) {
    return { work: false, why: "the ci-health registry could not be read", key: null };
  }

  const open = openIssues(probes.registry);

  const claim = probes.registry.find(
    (issue) => issue.state === "OPEN" && issue.labels.includes(`${probes.loop}-wip`),
  );
  if (claim !== undefined) {
    return {
      work: true,
      why: `issue #${claim.number} carries this loop's unfinished claim — an iteration resumes it under §0's recovery`,
      key: null,
      fields: { held: true },
    };
  }

  for (const [key, value] of casesOf(store, "regression")) {
    if (skipped(key)) continue;
    if (value.state === "fixed" || value.state === "retired" || value.state === "handed-off") continue;
    if (value.issue !== null && open.has(value.issue)) continue;
    return { work: true, why: `regression on main — ${subjectOf(key)} has no open ci-health issue`, key };
  }

  if (probes.parked !== null) {
    for (const ticket of [...probes.parked].sort((a, b) => a.number - b.number)) {
      const act = actionable(ticket, store);
      if (act === null || skipped(`parked:${ticket.number}`)) continue;
      return {
        work: true,
        why: `parked ticket #${ticket.number} — the flake it names (${act.state}) is ${subjectOf(act.key)}`,
        key: `parked:${ticket.number}`,
      };
    }
  } else {
    caveats.push("the parked-ticket search was not run");
  }

  const confirmed = casesOf(store, "flake")
    .filter(([key, value]) => value.state === "confirmed" && !skipped(key))
    .sort(([, a], [, b]) => weigh(b.cost72h) - weigh(a.cost72h));
  const first = confirmed[0];
  if (first !== undefined) {
    return { work: true, why: `confirmed flake ${subjectOf(first[0])} — 72h cost ${weigh(first[1].cost72h)}`, key: first[0] };
  }

  for (const [key, value] of casesOf(store, "flake")) {
    if (!recurred(value) || skipped(key)) continue;
    return { work: true, why: `fixed flake ${subjectOf(key)} recurred after its fix — reopening`, key };
  }

  // A rejected case is inert everywhere, not just at priority 5 — which
  // already skips it, since it filters on `confirmed`. This branch starts no
  // iteration, so the cost is only the line itself, but an operator reading an
  // idle doctor should not be told it is sitting out an incident its own
  // doctor turned down (#240).
  const infra = casesOf(store, "infra").filter(
    // `store.builds` so a step gone green since the boundary lifts the
    // rejection here too, not only at the next scan's fold (#57).
    ([, value]) => !MANAGED_STATES.has(value.state) && !rejectionStands(value, value.evidence, store.builds),
  );
  const note = caveats.length > 0 ? ` (${caveats.join("; ")})` : "";
  // Named rather than counted: the one thing an operator reading an idle
  // doctor's log needs is WHICH incident it is sitting out. A red run also
  // carries its rule, which names the step and how long it has been red
  // (#57) — the two things that say whether to go and look.
  const name = ([key, value]: [string, Case]): string => (value.redRun != null && value.rule ? `${key} (${value.rule})` : key);
  // An infra case lives as long as its evidence is in the 72-hour window, so
  // most of that life is after the incident ended. Calling CI "red" then sent
  // an operator looking for an outage that was over (loggd, 2026-12-16: the
  // docker and hook incidents of the 14th were still "red" two days later).
  const current = infra.filter(([, value]) => !recovered(value, store.main));
  const past = infra.filter(([, value]) => recovered(value, store.main));
  if (current.length > 0) {
    const also = past.length > 0 ? `; recovered: ${past.map(name).join(", ")}` : "";
    return {
      work: false,
      why: `CI is red on infrastructure this loop cannot fix — ${current.map(name).join(", ")}${also}${note}`,
      key: null,
    };
  }
  if (past.length > 0 && blocked.length === 0) {
    return {
      work: false,
      why: `nothing to do — main is green; infrastructure incidents in the window have recovered: ${past.map(name).join(", ")}${note}`,
      key: null,
    };
  }
  if (blocked.length > 0) {
    return { work: false, why: `every case is held by another doctor (${[...new Set(blocked)].sort().join(", ")})${note}`, key: null };
  }
  const openCases = Object.values(store.cases).filter((value) => value.state === "candidate").length;
  return {
    work: false,
    why:
      openCases > 0
        ? `nothing confirmed — ${openCases} candidate(s) still short of evidence${note}`
        : `CI is healthy${note}`,
    key: null,
  };
}

export const throttledWhy = (retryAfterSeconds: number | null): string =>
  `GitHub rate-limited the doctor's read${retryAfterSeconds === null ? "" : ` (GitHub asked for ${retryAfterSeconds}s)`}`;

/* --------------------------------------------------------------------------
 * Infrastructure: notified once per signature, never handed to an iteration.
 * ----------------------------------------------------------------------- */

export interface Incident {
  key: string;
  occurrence: string;
  subject: string;
  body: string;
}

/**
 * The infra cases this store has not been notified about yet, as the pushes
 * they become.
 *
 * The occurrence key is `ci-incident:<signature>:<first build>`, and the
 * record that dedupes it lives in the STORE rather than in the push state:
 * `loop/push-notification.ts` dedupes per run, in the worktree, so a doctor
 * restarted mid-incident would page again — and the criterion here is one
 * notification per signature, full stop.
 */
export function incidents(store: CiHealthStore): Incident[] {
  const out: Incident[] = [];
  for (const [key, value] of casesOf(store, "infra")) {
    if (value.notified) continue;
    // Nor one this doctor rejected (#240). `decide` already leaves a rejected
    // case out of the verdict, and paging an operator about an incident the
    // doctor itself turned down would say the opposite of the verdict in the
    // same poll.
    if (rejectionStands(value, value.evidence, store.builds)) continue;
    const first = value.evidence.reduce<number | null>(
      (low, seen) => (low === null || seen.build < low ? seen.build : low),
      null,
    );
    const signature = subjectOf(key);
    const line = value.evidence[0]?.line ?? "";
    out.push({
      key,
      occurrence: `ci-incident:${signature}:${first ?? 0}`,
      subject: `CI infrastructure incident: ${signature}`,
      body:
        `${value.evidence.length} red build(s) since build ${first ?? "?"}. ` +
        `This loop has no operator token and cannot fix it.` +
        // A red run's rule is its step and length (#57): what an operator
        // paged about a dead step needs before the error line.
        (value.redRun != null && value.rule ? `\n${value.rule}` : "") +
        (line === "" ? "" : `\n${line}`),
    });
  }
  return out;
}

/** The readings `checkIncidents` wants, off the PR list the shepherd probe already made. */
export function checkReadings(prs: readonly PullRequestWithChecks[]): CheckReading[] {
  const out: CheckReading[] = [];
  for (const pr of prs) {
    for (const check of pr.statusCheckRollup ?? []) {
      const name = check.name ?? check.context ?? "";
      // Buildkite is the scan's business, and `checkIncidents` drops it by
      // name — filtering here too would be a second copy of that rule.
      if (name === "") continue;
      const state = (check.conclusion ?? check.state ?? "").toLowerCase();
      out.push({
        pr: pr.number,
        name,
        state: state === "failure" || state === "error" ? "failure" : state === "success" ? "success" : state,
        description: check.description ?? check.title ?? "",
      });
    }
  }
  return out;
}

/** A pull request with the check rollup the same `gh pr list` call returns. */
export interface PullRequestWithChecks extends PullRequest {
  statusCheckRollup?: {
    name?: string;
    context?: string;
    state?: string;
    conclusion?: string;
    description?: string;
    title?: string;
  }[];
}

/**
 * The test id a block record names, read from the WHOLE record and not from
 * its first line: `prompt.md` §6 has the coder open with `blocked: …` and
 * quote the failing line from `ci/bk-log.ts` underneath it, which is where the
 * test id actually is. `BlockReason.reason` is the first line alone, so
 * matching against that found nothing on every real record.
 */
export function testIdOf(body: string): string | null {
  // The shape §6 asks for: `<job>: FAIL <file> > <test> — Error: …`.
  const quoted = /(?:FAIL|✕|×)\s+(\S+\.(?:test|spec)\.[jt]sx?)(?:\s*>\s*([^\n]+?))?(?:\s+—|\s*$)/m.exec(body);
  if (quoted !== null) {
    const file = quoted[1]!;
    const title = quoted[2]?.trim();
    return title ? `${file} > ${title}` : file;
  }
  const file = /(\S+\.(?:test|spec)\.[jt]sx?)/.exec(body);
  return file === null ? null : file[1]!;
}

/**
 * Whether a block record QUOTES a CI failure, which is the shape §6 of the
 * coder prompt asks a blocked loop to write: `<job>: FAIL <file> > <test> —
 * Error: …`. Distinct from `testIdOf` returning non-null, whose fallback
 * matches any `*.test.ts` token anywhere in the body — so a record that merely
 * mentions a test file is not evidence of a CI block, and a quoted failure is.
 */
const QUOTED_FAILURE = /(?:FAIL|✕|×)\s+\S+\.(?:test|spec)\.[jt]sx?/m;

/**
 * What a block record says the ticket is parked on, which is broader than
 * `claims/block-reason.ts`'s kind: that module classifies from the record's FIRST
 * LINE alone (`block-reason.ts:152`), so the canonical CI block — `blocked: PR
 * #1681 red twice in CI` with the failing test quoted beneath — comes back
 * `other` even though it is the very ticket `actionable` below picks up. A
 * quoted failure is therefore read as a flake park too.
 *
 * A migration is never a flake park whatever it quotes: a person has to apply
 * it, and no retry of ours changes that.
 */
const parkedOnOf = (kind: BlockKind, body: string): string =>
  kind === "migration" ? "migration" : kind === "ci-flake" || QUOTED_FAILURE.test(body) ? "flake" : kind;

/**
 * Read one parked ticket's block record from its comments: the newest comment
 * that IS a block record, so the reason and the test id come from one record
 * rather than from two different comments.
 *
 * A record older than the ticket's newest unpark marker is not the current
 * block: the doctor has already answered it. A ticket can carry its block label
 * again with no new record on it — `claims/park-blocked-pr.ts` labels before
 * it comments, and a person may add the label by hand — and read off the old
 * record it would be handed over, and `unpark.ts` would take it for an
 * unfinished unpark and undo the new block. It is parked on nothing known (#640).
 */
export const parkedFrom = (
  number: number,
  loop: string,
  comments: readonly IssueComment[],
): { ticket: ParkedTicket; block: BlockReason } => {
  const answered = Math.max(-1, ...markerIndex(number, comments).values());
  const current = comments.slice(answered + 1);
  const block = latestBlockReason(current);
  const record = [...current].reverse().find((comment) => blockReasonOf(comment) !== null);
  // A ticket waiting on a person to apply a migration is not parked on a
  // flake, whatever test its record happens to mention.
  const testId =
    record === undefined || block.kind === "migration" ? null : testIdOf(record.body);
  const parkedOn = record === undefined ? block.kind : parkedOnOf(block.kind, record.body);
  return { ticket: { number, loop, testId, parkedOn }, block };
};

/* --------------------------------------------------------------------------
 * The reads, each on its cadence and every one charged to the budget.
 * ----------------------------------------------------------------------- */

/** What the last successful read of each cadence returned, carried between polls. */
export interface Cached {
  prs: PullRequestWithChecks[] | null;
  registry: RegistryIssue[] | null;
  /** The parked SEARCH's answer — which tickets are parked, not what they say. */
  open: { number: number; loop: string }[] | null;
  /**
   * The standing reads whose last attempt failed (#634). Kept until one
   * succeeds, because the cached answers above go on deciding meanwhile and a
   * doctor locked out of GitHub would otherwise look like one with no work.
   */
  failed?: { prs?: Unread; registry?: Unread };
}

/** The parked search's `--limit`. An answer this long may have been cut, so it proves no ticket's absence. */
export const PARKED_SEARCH_LIMIT = 100;

export const noCache = (): Cached => ({ prs: null, registry: null, open: null });

export interface Reads extends Cached {
  ledger: GhLedger;
  /** How many `gh` calls this poll made. */
  calls: number;
  rateLimited: boolean;
  retryAfterSeconds: number | null;
  /** Tickets whose block comments were read this poll, to be recorded. */
  read: { ticket: ParkedTicket; block: BlockReason }[];
  /** `parked:<n>` cases whose ticket this poll's search no longer lists, to be dropped. */
  released: string[];
}

const jsonOf = <T>(ran: GhRun): T | null => {
  if (ran.outcome !== "ok") return null;
  try {
    return JSON.parse(ran.stdout) as T;
  } catch {
    return null;
  }
};

/**
 * What a poll whose CI scan answered could not read of GitHub (#634). A
 * throttle remembered from an earlier poll is not a new refusal, so a poll that
 * asked nothing says nothing about it.
 */
export function githubUnread(reads: Pick<Reads, "failed" | "prs" | "registry" | "rateLimited" | "retryAfterSeconds">): Unread | "not-asked" | undefined {
  const failure = reads.failed?.registry ?? reads.failed?.prs;
  if (failure !== undefined) return failure.throttled !== undefined && !reads.rateLimited ? "not-asked" : failure;
  // A throttled search or ticket view: no iteration starts on it either.
  if (reads.rateLimited) return unreadOf("GitHub", "", { retryAfterSeconds: reads.retryAfterSeconds });
  // No answer and no failure: a restarted gate whose allowance is spent.
  return reads.prs === null || reads.registry === null ? "not-asked" : undefined;
}

/** The `-blocked` label a search hit carries, and whose loop it is. */
export function blockedLoop(labels: readonly { name: string }[], coders: readonly string[]): string | null {
  for (const label of labels) {
    const loop = /^(.+)-blocked$/.exec(label.name)?.[1];
    if (loop !== undefined && coders.includes(loop)) return loop;
  }
  return null;
}

/**
 * Every GitHub read one poll may make, in budget order.
 *
 * Three cadences and one kind of one-off, and the ORDER is the policy: the
 * standing reads go first because they are what the six priorities are decided
 * from, and the per-ticket block comments come last because a poll that cannot
 * afford them still decides correctly — it just cannot see priority 4 yet.
 *
 * A read that is not due, or not affordable, leaves the cached answer in place.
 * That is the point of the cache: the budget is spent on FRESHNESS, and a
 * registry five minutes old decides the same way as one five seconds old.
 */
export async function readGithub(
  gh: Gh,
  cached: Cached,
  store: CiHealthStore,
  options: { now: number; loop: string; coders: readonly string[]; searchLabels: string },
): Promise<Reads> {
  let ledger: GhLedger = ledgerAt(ledgerOf(store, options.loop), options.now);
  let calls = 0;
  let rateLimited = false;
  let retryAfterSeconds: number | null = null;
  const failed = { ...cached.failed };
  const out: Reads = { ...cached, ledger, calls, rateLimited, retryAfterSeconds, read: [], released: [] };
  /** Remember how a standing read that was made went. */
  const note = (which: "prs" | "registry", ran: GhRun, answer: unknown): void => {
    if (answer !== null) delete failed[which];
    else failed[which] = unreadOf("GitHub", ran.outcome === "ok" ? "the answer was not JSON" : ran.reason || ran.stdout, ran.throttle ?? undefined);
  };

  /**
   * Make one call, if the budget allows it.
   *
   * `cold` is what makes `--once` and a restarted gate work: the cadence marks
   * are in the STORE and the answers are in this process's memory, so a fresh
   * gate within fifteen minutes of the last poll would find nothing due, hold
   * no answer either, and report "the registry could not be read" — which
   * `ralph.sh` stops the loop on. A read with no cached answer is therefore
   * always attempted, and only the twelve-per-hour ceiling refuses it.
   *
   * The cadence is stamped only when the call SUCCEEDS. Stamping it first meant
   * one throttled registry read blinded priority 3 for a full fifteen minutes
   * while the gate went on polling every five.
   */
  const ask = async (args: string[], cadence?: Cadence, cold = false): Promise<GhRun | null> => {
    if (!affordable(ledger, 1, options.now)) return null;
    if (cadence !== undefined && !cold && !due(ledger, cadence, options.now)) return null;
    ledger = spend(ledger, 1, options.now);
    calls += 1;
    const ran = await gh(args);
    if (ran.outcome !== "ok") {
      if (ran.throttle !== null) {
        rateLimited = true;
        // Only ever null in practice: the runner reads `retry-after`
        // off response HEADERS, and neither `gh pr list` nor `gh issue list`
        // can be asked for them (`--include` is `gh api`'s). So the wait falls
        // back to five minutes, which is what `throttleWaitSeconds` defaults to.
        retryAfterSeconds = ran.throttle.retryAfterSeconds ?? retryAfterSeconds;
      }
      return ran;
    }
    if (cadence !== undefined) ledger = spend(ledger, 0, options.now, cadence);
    return ran;
  };

  const prs = await ask(
    ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,isDraft,body,statusCheckRollup"],
    OWN,
    cached.prs === null,
  );
  if (prs !== null) {
    const parsed = jsonOf<PullRequestWithChecks[]>(prs);
    note("prs", prs, parsed);
    if (parsed !== null) out.prs = parsed;
  }

  const registry = await ask(
    ["issue", "list", "--label", "ci-health", "--state", "all", "--limit", "200", "--json", "number,state,labels"],
    REGISTRY,
    cached.registry === null,
  );
  if (registry !== null) {
    const parsed = jsonOf<{ number: number; state: string; labels: { name: string }[] }[]>(registry);
    note("registry", registry, parsed);
    if (parsed !== null) {
      out.registry = parsed.map((issue) => ({
        number: issue.number,
        state: issue.state.toUpperCase(),
        labels: (issue.labels ?? []).map((label) => label.name),
      }));
    }
  }

  const search = await ask(
    ["issue", "list", "--state", "open", "--limit", String(PARKED_SEARCH_LIMIT), "--search", options.searchLabels, "--json", "number,labels"],
    PARKED,
    cached.open === null,
  );
  if (search !== null) {
    const parsed = jsonOf<{ number: number; labels: { name: string }[] }[]>(search);
    if (parsed !== null) {
      out.open = parsed
        .map((issue) => ({ number: issue.number, loop: blockedLoop(issue.labels ?? [], options.coders) }))
        .filter((hit): hit is { number: number; loop: string } => hit.loop !== null);
      // Only a whole answer proves a ticket is no longer parked. Read off the
      // snapshot rather than the store at write time, so a case another doctor
      // records while this poll runs is not dropped by a search older than it.
      if (parsed.length < PARKED_SEARCH_LIMIT) {
        const listed = new Set(parsed.map((issue) => `parked:${issue.number}`));
        out.released = Object.entries(store.cases)
          .filter(([key, value]) => value.kind === "parked" && !listed.has(key))
          .map(([key]) => key);
      }
    }
  }

  for (const hit of out.open ?? []) {
    const key = `parked:${hit.number}`;
    if (store.cases[key] !== undefined) continue;
    const view = await ask(["issue", "view", String(hit.number), "--json", "comments,labels"]);
    if (view === null) break;
    const parsed = jsonOf<{ comments: IssueComment[]; labels?: { name: string }[] }>(view);
    if (parsed === null) continue;
    // The search answer may be fifteen minutes old, and another doctor may have
    // dropped this case since because the ticket was released. Recording the
    // old block again would have the ticket's next park judged by it.
    if (parsed.labels !== undefined && blockedLoop(parsed.labels, options.coders) === null) {
      out.open = (out.open ?? []).filter((other) => other.number !== hit.number);
      continue;
    }
    out.read.push(parkedFrom(hit.number, hit.loop, parsed.comments ?? []));
  }

  return { ...out, failed, ledger, calls, rateLimited, retryAfterSeconds };
}

/**
 * The parked tickets the decision sees: this poll's search answer, each
 * ticket's diagnosis taken from the `parked:<n>` case its comments were
 * recorded in. A ticket the search still lists but whose case is gone was
 * never readable, and is left out rather than guessed at.
 */
export function parkedTickets(
  store: CiHealthStore,
  open: readonly { number: number; loop: string }[] | null,
): ParkedTicket[] | null {
  if (open === null) return null;
  const out: ParkedTicket[] = [];
  for (const hit of open) {
    const value = store.cases[`parked:${hit.number}`];
    if (value === undefined) continue;
    // No cast: the store is JSON on disk and `parkedOn` is whatever is
    // written there, which is why neither it nor `Case.parkedOn` claims to be
    // a `BlockKind`. `parkedOnFlake` compares it to one literal and an
    // unrecognised value is simply not that literal.
    const parkedOn = value.parkedOn ?? undefined;
    out.push({
      number: hit.number,
      loop: hit.loop,
      testId: value.rule ?? null,
      ...(parkedOn === undefined ? {} : { parkedOn }),
    });
  }
  return out;
}

/**
 * The `parked:<n>` case a block record becomes. `rule` is the flake it names,
 * `parkedOn` what the record says it waits on — the latter only so the per-day
 * `parkedOnFlake` metric (#163) can count the tickets parked on a flake
 * without a second `gh` call on every poll.
 */
export const parkedCase = (testId: string | null, parkedOn?: string): Case => ({
  kind: "parked",
  state: "candidate",
  evidence: [],
  cost72h: { redBuilds: 0, mainReds: 0, dequeues: 0 },
  issue: null,
  pr: null,
  fixAttempts: 0,
  unparks: {},
  rule: testId,
  ...(parkedOn === undefined ? {} : { parkedOn }),
});

/**
 * How many of these tickets are parked on a flake: the metric #163 measures
 * the doctor by, read off the parked search the gate already ran rather than
 * from a call of its own.
 *
 * A ticket counts when `parkedOn` says `"flake"` — which `parkedOnOf` above
 * decides from the record's lead line OR a quoted CI failure, so both the
 * canonical CI block and a flake block that names no test file are caught, and
 * a record that merely mentions a `*.test.ts` path is not.
 *
 * A case written before #163 has no `parkedOn`, and for one the test id alone
 * is the best the store can answer. It is the looser test — `testIdOf`'s
 * fallback matches any test-file token — so it over-counts a little rather
 * than silently reading every pre-#163 park as "not a flake", which would put
 * a visible step in the trend on the day this shipped.
 */
export const parkedOnFlake = (parked: readonly ParkedTicket[]): number =>
  parked.filter((ticket) => (ticket.parkedOn === undefined ? ticket.testId !== null : ticket.parkedOn === "flake"))
    .length;

/* --------------------------------------------------------------------------
 * One poll.
 * ----------------------------------------------------------------------- */

export interface PollDeps {
  gh: Gh;
  /**
   * One CI poll into the store. False means the CI could not be read.
   * `ghCalls` is what the poll spent of the gate's GitHub allowance (an
   * Actions scan reads runs, jobs and logs over gh; Buildkite's spends none),
   * absent meaning none.
   */
  scan: () => Promise<ScanResult>;
  notify: (incident: Incident) => void;
  now: () => number;
  storePath: string;
  loop: string;
  run: string;
  coders: readonly string[];
  /**
   * One retry of a candidate flake's failed job, or ABSENT when the doctor has
   * no retry token.
   *
   * Absent is the ordinary shape: `RALPH_BUILDKITE_RETRY_TOKEN` is a gate-only
   * secret the supervisor exports only once its check has passed, so a project
   * that has not stored one — or whose token is wider than `write_builds` —
   * leaves this undefined and the doctor runs on natural reruns alone, which is
   * exactly how it behaved before #161.
   *
   * `afford` is this poll's remaining GitHub allowance: the idle read the retry
   * makes is on the gate's budget like every other, and is not made when there
   * is no room for it.
   */
  retry?: (budget: { afford: (calls: number) => boolean }) => Promise<RetryResult>;
  /** Injected so the race test can fake a live holder. */
  alive?: (holder: { pid: number; host: string }) => boolean;
}

export interface ScanResult {
  ok: boolean;
  why: string;
  ghCalls?: number;
  /** Set when the CI itself could not be read, not when none is configured (#634). */
  unread?: Unread;
}

export interface Polled {
  verdict: Verdict;
  cached: Cached;
  /** `gh` calls this poll made, for the counting shim. */
  calls: number;
  /** What the retry did this poll, or null when the doctor holds no retry token. */
  retried: RetryResult | null;
}

/** `label:ralph-blocked,rafa-blocked,…` — one search over every coder's label. */
export const searchLabels = (coders: readonly string[]): string =>
  `label:${coders.map((loop) => `${loop}-blocked`).join(",")}`;

/**
 * The check names the scan already reads as jobs: GitHub names an Actions
 * job's check after the job, and the scan records those names on the build
 * (`jobNames`) rather than leaving them to be cut out of a `<workflow>/<job>`
 * step key, which a `/` in either name breaks. Their reds are the scan's
 * evidence, so `checkIncidents` must not count them again.
 */
export function scannedJobNames(store: CiHealthStore): Set<string> {
  const names = new Set<string>();
  for (const build of store.builds) for (const name of build.jobNames ?? []) names.add(name);
  return names;
}

/**
 * Read, decide, and — when there is a case — take its lease before handing it
 * over.
 *
 * The lease is the last thing that happens, and a lost race for it re-decides
 * rather than waits: the second doctor's next-best case is very often free, and
 * sleeping a whole interval to find that out is the stall this gate exists to
 * prevent. Bounded by the number of cases, so it cannot spin.
 */
export async function poll(deps: PollDeps, cached: Cached): Promise<Polled> {
  const now = deps.now();
  const scanned = await deps.scan();
  const scanGhCalls = scanned.ghCalls ?? 0;
  if (!scanned.ok) {
    // A failed Actions scan may still have spent gh calls (the list pages and
    // jobs reads before the one that failed): they go on the ledger too, or a
    // scan failing every poll would spend outside the allowance unseen. A
    // ledger write that fails is not a reason to stop the gate.
    if (scanGhCalls > 0) {
      try {
        await withStore(deps.storePath, (open) => {
          open.gh = { ...open.gh, [deps.loop]: spend(ledgerAt(ledgerOf(open, deps.loop), now), scanGhCalls, now) };
        });
      } catch {
        // Degrade: the next poll's spend is still recorded.
      }
    }
    return { verdict: { work: false, why: scanned.why, key: null, unread: scanned.unread ?? "not-asked" }, cached, calls: 0, retried: null };
  }

  const snapshot = readStore(deps.storePath);
  const reads = await readGithub(deps.gh, cached, snapshot, {
    now,
    loop: deps.loop,
    coders: deps.coders,
    searchLabels: searchLabels(deps.coders),
  });

  // The retry, BEFORE the one store write below, so the GitHub calls its idle
  // read makes land on the same ledger as the rest of this poll's. It is
  // deliberately not part of the verdict: a retried job is evidence the NEXT
  // scan reads (`classify.ts:250-263` turns a pass into "same tree, both
  // colours"), so it must not change what this poll hands over. It costs no
  // model turn and throws nothing — `retryOnce` reports a Buildkite fault
  // rather than raising it, because a 500 must not stop a gate.
  // Read once: the wired `retry` is a getter that re-reads the required checks.
  const retry = deps.retry;
  const retried =
    retry === undefined
      ? null
      : await retry({ afford: (calls) => affordable(reads.ledger, calls, now) });

  // One write for everything this poll learned: the budget it spent, the block
  // records it read, and the infrastructure incidents the PR checks showed.
  const checks = reads.prs === null ? {} : checkIncidents(checkReadings(reads.prs), undefined, scannedJobNames(snapshot));
  const store = await withStore(deps.storePath, (open) => {
    // A ticket no longer parked is forgotten, so that a second park is read
    // afresh. Its budget of unparks is not: that is counted from its comments.
    for (const key of reads.released) delete open.cases[key];
    open.gh = { ...open.gh, [deps.loop]: spend(reads.ledger, scanGhCalls + (retried?.ghCalls ?? 0), now) };
    for (const { ticket } of reads.read)
      open.cases[`parked:${ticket.number}`] = parkedCase(ticket.testId, ticket.parkedOn);
    for (const [key, value] of Object.entries(checks)) {
      const prev = open.cases[key];
      // Only what this read actually learned. Rewriting the case from the
      // proposal — as a shorter merge here used to — dropped the `issue` a
      // filed incident carries, and `notified` with it; `mergeCases` preserves
      // exactly this set, and the two must not disagree.
      open.cases[key] =
        prev === undefined ? value : { ...prev, evidence: value.evidence, cost72h: value.cost72h, rule: value.rule };
    }
    // And what it no longer shows. No scan proposes a check case, so nothing
    // else ever removes one: before this, a check red on three PRs once stayed
    // "red on infrastructure" for good (loggd's `Vercel` case cited PRs
    // #2867-#2869 months after they closed). A read that came back with the
    // check below three PRs is the evidence it is over. A case a later stage
    // owns stays — its issue is the record now.
    if (reads.prs !== null) {
      for (const [key, value] of Object.entries(open.cases)) {
        if (key.startsWith(CHECK_CASE_PREFIX) && !(key in checks) && !MANAGED_STATES.has(value.state)) delete open.cases[key];
      }
    }
    // The day's parked-on-a-flake count, from the search this poll already
    // ran (#163). The HIGHEST count the day saw, not the latest: a ticket
    // unparked at noon still cost the loops its morning, and a poll that could
    // not run the search must not read as a quiet day — which is why a null
    // search writes nothing at all.
    const parked = reads.open === null ? null : parkedTickets(open, reads.open);
    if (parked !== null) {
      const day = utcDay(now);
      const existing = open.metrics[day] ?? { knownFlakeReds: 0, parkedOnFlake: 0 };
      open.metrics[day] = {
        ...existing,
        parkedOnFlake: Math.max(existing.parkedOnFlake, parkedOnFlake(parked)),
      };
    }
    return structuredClone(open);
  });

  // Infra is answered here and nowhere else: one push per signature, recorded
  // in the store, and no iteration. The doctor has no operator token.
  const raised = incidents(store);
  if (raised.length > 0) {
    for (const incident of raised) deps.notify(incident);
    await withStore(deps.storePath, (open) => {
      for (const incident of raised) {
        const value = open.cases[incident.key];
        if (value !== undefined) value.notified = incident.occurrence;
      }
    });
  }

  const holder: Holder = { run: deps.run, loop: deps.loop };
  const skip = new Set(heldElsewhere(store.leases, holder, now, deps.alive));
  const next: Cached = { prs: reads.prs, registry: reads.registry, open: reads.open, failed: reads.failed };
  const unread = githubUnread(reads);

  for (let round = 0; round <= Object.keys(store.cases).length; round++) {
    const verdict = decide({
      loop: deps.loop,
      store,
      prs: reads.prs,
      registry: reads.registry,
      parked: parkedTickets(store, reads.open),
      held: [...skip],
      rateLimited: reads.rateLimited,
      retryAfterSeconds: reads.retryAfterSeconds,
    });
    if (!verdict.work && unread !== undefined) return { verdict: { ...verdict, unread }, cached: next, calls: reads.calls, retried };
    if (!verdict.work || verdict.key === null) return { verdict, cached: next, calls: reads.calls, retried };
    const taken = await takeCaseLease(deps.storePath, verdict.key, holder, { nowMs: now, alive: deps.alive });
    if (taken.taken) return { verdict, cached: next, calls: reads.calls, retried };
    // Another doctor got there between the read and the write. Its case is off
    // the table; ask again for the next one.
    skip.add(verdict.key);
  }
  return {
    verdict: { work: false, why: `every case is held by another doctor (${[...skip].sort().join(", ")})`, key: null },
    cached: next,
    calls: reads.calls,
    retried,
  };
}

/* --------------------------------------------------------------------------
 * CLI.
 * ----------------------------------------------------------------------- */

const PREFIX = "ci-doctor-gate";

/** What the retry did, on the supervisor log. Never carries a token. */
export const retryLine = (result: RetryResult): string => `${PREFIX}: retry ${result.outcome} — ${result.why}`;

/**
 * The poll interval the project configured (`ciDoctor.pollSeconds`), or null.
 * It beats the interval on argv, which `ralph.sh` always passes, so the
 * caller puts it before the runner's; argv then beats the role descriptor.
 */
export function configuredPollSeconds(config: unknown): number | null {
  const configured = (config as { ciDoctor?: { pollSeconds?: unknown } } | null)?.ciDoctor?.pollSeconds;
  // `loop/project-config.ts` validates the block (#158), so a config this harness
  // loaded has a whole `pollSeconds` of at least 1; this reads it leniently
  // because `main` hands it in as `unknown`.
  if (typeof configured === "number" && Number.isFinite(configured) && configured >= 1) return Math.floor(configured);
  return null;
}

/**
 * From the role descriptor, not a literal: `roles/roles.ts` is where a role says how
 * long its gate waits, and a second copy of the number here would be the one
 * that silently won.
 */
export const DEFAULT_POLL_SECONDS = roleDescriptor("ci-doctor").pollSeconds;

const NO_TOKEN = "no Buildkite token — RALPH_BUILDKITE_READ_TOKEN is not set";

/** The poll, wired as `ci-doctor/scan.ts`'s own CLI wires it: Buildkite builds, or GitHub Actions runs. */
export async function scanOnce(
  storePath: string,
  root: string,
  env: NodeJS.ProcessEnv,
  gh: SyncGh = runGhForLogs,
): Promise<ScanResult & { ghCalls: number }> {
  const project = projectCi(root, env);
  const baseBranch = project.baseBranch;
  if (isActionsProject(project.required, env)) {
    const repo = project.repo;
    if (repo === null) return { ok: false, why: "no repository to read GitHub Actions from", ghCalls: 0 };
    const workflow = env.RALPH_ACTIONS_WORKFLOW?.trim() || null;
    if (project.required.length === 0 && workflow === null) return { ok: false, why: NO_ACTIONS_CHECKS, ghCalls: 0 };
    const [owner = repo, name = repo] = repo.split("/");
    // Every list page, jobs read and log read is a gh call on the gate's
    // allowance, counted here so `poll` charges it to the ledger.
    let ghCalls = 0;
    const counted: SyncGh = (args) => {
      ghCalls += 1;
      return gh(args);
    };
    try {
      const source = actionsSource(counted, repo, { workflow, required: project.required });
      await scan(source, new GitFacts(gitIn(root), baseBranch), storePath, defaultScanOptions(owner, name, { baseBranch }));
      return { ok: true, why: "", ghCalls };
    } catch (error) {
      return {
        ok: false,
        why: `GitHub Actions could not be read (${error instanceof Error ? error.message : String(error)})`,
        ghCalls,
        unread: unreadOf("GitHub", error instanceof Error ? error.message : String(error)),
      };
    }
  }
  const token = tokenFrom(env);
  if (token === null) return { ok: false, why: NO_TOKEN, ghCalls: 0, unread: unreadOf("Buildkite", NO_TOKEN) };
  const pipeline = configuredPipeline(env);
  if (pipeline === null) return { ok: false, why: "no Buildkite pipeline configured", ghCalls: 0 };
  const api = new Buildkite(token);
  try {
    const org = await resolveOrg(api, env, pipeline);
    await scan(api, new GitFacts(gitIn(root), baseBranch), storePath, defaultScanOptions(org, pipeline, { baseBranch }));
    return { ok: true, why: "", ghCalls: 0 };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, why: `Buildkite could not be read (${message})`, ghCalls: 0, unread: unreadOf("Buildkite", message) };
  }
}

/**
 * The retry, wired, or null when this doctor cannot make one.
 *
 * Null covers every way the exception can be closed — no token, no pipeline, no
 * repo to ask about CI — and in each of them `poll` simply does not call it, so
 * the doctor behaves exactly as it did on natural reruns alone (#161 AC 6).
 * The token is read here and handed on as a BOUND `put`: nothing downstream of
 * this function is given the value. The gate passes the one `wiring` it keeps,
 * so each poll sees the required checks as they are now.
 */
export function retryDep(
  root: string,
  env: NodeJS.ProcessEnv,
  wiring: ReturnType<typeof retryWiring> = retryWiring(root, env),
): NonNullable<PollDeps["retry"]> | undefined {
  const wired = wiring();
  // `afford` is deliberately absent from `wired` rather than a placeholder in
  // it: only this poll's ledger can answer it, and a placeholder would be a
  // trap for a direct caller.
  return wired === undefined ? undefined : ({ afford }) => retryOnce({ ...wired, afford });
}

/** Exported for `ci/required-checks.test.ts`, which pins that `retry` follows the base branch. */
export function deps(root: string, loop: string): PollDeps {
  const wiring = retryWiring(root, process.env);
  return {
    gh: ticketsGh,
    scan: () => scanOnce(storePathFromGit(root), root, process.env),
    // A getter, asked once per poll: whether there is a retry at all can change
    // with the base's required checks. Never spread this object.
    get retry() {
      return retryDep(root, process.env, wiring);
    },
    notify: (incident) =>
      push(root, {
        kind: "ci-incident",
        occurrence: incident.occurrence,
        subject: incident.subject,
        body: incident.body,
        priority: "high",
        ticket: null,
      }),
    now: () => Date.now(),
    storePath: storePathFromGit(root),
    loop,
    run: process.env.RALPH_RUN_ID?.trim() || "adhoc",
    coders: loopsWithRole("coder"),
  };
}

export interface CiDoctorGateOptions {
  /** One read-and-decide; the real one is `poll(deps, cached)`. */
  poll: (cached: Cached) => Promise<Polled>;
  /** `ciDoctor.pollSeconds` from the project config, or null. */
  configured: number | null;
  /** The jitter's source; injectable so a test can pin the wait. */
  random?: () => number;
}

/**
 * The doctor's gate on the runner (#320). Its poll keeps what the runner
 * knows nothing about: the read cache one poll hands the next, and the last
 * retry line printed.
 */
export function ciDoctorGate(options: CiDoctorGateOptions): GateDefinition {
  const random = options.random ?? Math.random;
  let cached = noCache();
  let lastRetry: string | null = null;
  return {
    name: PREFIX,
    defaultPollSeconds: options.configured ?? DEFAULT_POLL_SECONDS,
    poll: async (context: PollContext): Promise<PollAnswer> => {
      // The config's interval wins over argv's: `ralph.sh` always passes one.
      const interval = options.configured ?? context.intervalSeconds;
      let polled: Polled;
      try {
        polled = await options.poll(cached);
      } catch (error) {
        // A single ask reports it broken (exit 2), as it always has.
        if (context.once) throw error;
        // In a wait the runner would log this too, but wait its argv interval:
        // without the configured interval and the jitter that keeps doctors
        // off each other's beat. So the doctor names the wait it always does.
        const message = error instanceof Error ? error.message : String(error);
        const first = message.split("\n").find((text) => text.trim() !== "")?.trim() ?? "";
        return { kind: "idle", reason: `the poll failed: ${first}`, waitSeconds: jittered(interval, random), unread: { source: UNNAMED_SOURCE, detail: message } };
      }
      cached = polled.cached;
      const line = polled.retried === null ? null : retryLine(polled.retried);
      const lines: string[] = [];
      if (context.once) {
        if (line !== null) lines.push(line);
      } else {
        // `none` is the steady state and would be a line every poll; the four
        // outcomes that are not say something an operator reading the log wants.
        // Only when the answer CHANGES. `none` was the steady state before the
        // fences were reordered and `busy` is one now — a quiet host with nothing
        // to retry says `none` for ever, a busy one says `busy` for ever — and
        // either repeated every five minutes buries the lines that matter.
        if (line !== null && line !== lastRetry) lines.push(line);
        lastRetry = line;
      }
      const { verdict } = polled;
      if (verdict.work) return { kind: "work", case: verdict.why, fields: verdict.fields ?? {}, lines };
      const waitSeconds =
        verdict.rateLimited === true
          ? throttleWaitSeconds(verdict.retryAfterSeconds ?? null)
          : jittered(interval, random);
      return { kind: "idle", reason: verdict.why, waitSeconds, lines, ...(verdict.unread === undefined ? {} : { unread: verdict.unread }) };
    },
  };
}

async function main(): Promise<void> {
  // Anchored like `frontier/frontier-gate.ts`, and for its reason: unanchored, every
  // `gh` and `git` probe answers for whatever directory this was invoked from.
  process.chdir(projectRoot());
  const root = process.cwd();
  if (await projectHeld(PREFIX, process.argv.slice(2), root, DEFAULT_POLL_SECONDS)) return;
  const loop = process.env.RALPH_LOOP_NAME?.trim() || "ralph";
  const wired = deps(root, loop);
  let config: unknown = null;
  try {
    config = loadProjectConfig(root);
  } catch {
    // An unreadable config is no configured interval, not a stopped gate.
    config = null;
  }
  await gateMain(
    ciDoctorGate({ poll: (cached) => poll(wired, cached), configured: configuredPollSeconds(config) }),
    process.argv.slice(2),
    realWorld(root),
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
