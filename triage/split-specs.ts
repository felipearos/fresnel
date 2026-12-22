/**
 * The split-spec closer (#348, #575).
 *
 * When the triager splits a ticket, the parent gets the `spec` label and each
 * child is created with a triage-op marker naming the parent. Nothing closed
 * the spec once its last child closed, so every ticket blocked by the spec
 * stayed blocked for good. One pass here closes a spec whose children are all
 * closed, and reopens a spec this step closed when one of its children has
 * since reopened.
 *
 * A child is any of: an issue the triager split off (its triage-op marker or
 * `Split from #N` line names the spec, `splitParentOf`), an issue whose
 * parent is the spec by the frontier's rule (`frontier/relations.ts`: the
 * `## Parent` text first, else the tracker's own link; #611), or one of the
 * spec's native sub-issues. Specs written with `/to-spec` and split with
 * `/to-tickets` have only the last two, and stayed open for weeks after their
 * last ticket closed (#575). A spec with no child at all is never closed:
 * nothing says it is done. When its sub-issues could not be read, it is
 * neither closed nor reopened that pass. When the open-issue read was cut at
 * its bound, no spec is closed at all: a child it cannot see may be open (#612).
 */
import { SPEC_LABEL } from "../frontier/next-tasks";
import { childrenByParent, type ProjectIdentity } from "../frontier/relations";
import {
  TrackerUnavailableError,
  type Tracker,
  type TrackerClosedIssue,
  type TrackerIssue,
  type TrackerSubIssue,
} from "../tracker/types";
import { BLOCKED_SUFFIX } from "./triage-marker";

/** Marks a spec this step closed: the only closed specs a reopen may touch. */
export const SPEC_DRAINED_LABEL = "spec-drained";
/** A person's "leave this alone". */
export const HOLD_LABEL = "hold";

const CLOSED_MARKER = "<!-- ralph:split-spec closed -->";
const REOPENED_MARKER = "<!-- ralph:split-spec reopened -->";

// Any triager-created issue carries one of these on its first line.
const ANY_OP_MARKER = /<!--\s*ralph:triage-op id=/;
// The triager's create op id, by convention `create-<parent>-<slug>`.
const OP_MARKER = /<!--\s*ralph:triage-op id=create-(\d+)-/;
const SPLIT_FROM = /^split from #(\d+)\b/im;

/**
 * The issue a triager-created child was split from, or null. The apply's own
 * `Split from #N` line comes first: the op id's number is the model's naming
 * convention, nothing checks it, so it is only the fallback for children
 * created before the apply stamped the line. Either way only a body carrying
 * a triage-op marker counts. Marker-only on purpose: `## Parent` children and
 * native sub-issues are counted by `planSplitSpecs` itself (#575), so a child
 * whose marker names the spec and whose `## Parent` names the epic above it
 * is a child of both, and this answer keeps meaning "the split it came from".
 */
export function splitParentOf(body: string): number | null {
  if (!ANY_OP_MARKER.test(body)) return null;
  const line = SPLIT_FROM.exec(body);
  if (line) return Number(line[1]);
  const marker = OP_MARKER.exec(body);
  if (marker) return Number(marker[1]);
  return null;
}

export interface SplitSpecInput {
  /** Whose issues these are: another repository's `## Parent` is no edge here. */
  identity: ProjectIdentity;
  open: TrackerIssue[];
  /** The open read stopped at its bound, so `open` may lack an open child: nothing closes. */
  openCut: boolean;
  closed: TrackerClosedIssue[];
  /** Numbers of CLOSED issues carrying `spec-drained`. */
  drainedClosed: ReadonlySet<number>;
  /**
   * Native sub-issues per spec, as `Tracker.subIssues` reads them. A spec
   * absent from the map has none known (a tracker without sub-issues, or one
   * `subIssueReadsFor` did not ask about); a `null` entry is unknown, and that
   * spec is neither closed nor reopened.
   */
  subIssues?: ReadonlyMap<number, readonly TrackerSubIssue[] | null>;
}

export interface SplitSpecCandidate {
  number: number;
  children: number[];
}

export interface SplitSpecPlan {
  close: SplitSpecCandidate[];
  reopen: SplitSpecCandidate[];
  /**
   * Open specs still wearing `spec-drained`: a person's reopen, or one of this
   * pass's reopens that failed before the label came off. The pass reads
   * their comments to tell which.
   */
  drainedOpen: number[];
}

/** A label that means someone (a loop or a person) is on it, or it is parked. */
const fenced = (labels: readonly string[]): boolean =>
  labels.includes(HOLD_LABEL) || labels.some((label) => label.endsWith("-wip") || label.endsWith(BLOCKED_SUFFIX));

// An open spec still wearing `spec-drained` was reopened by a person, not by
// this pass (which takes the label off): closing it again would fight them.
const closable = (labels: readonly string[]): boolean =>
  labels.includes(SPEC_LABEL) && !labels.includes(SPEC_DRAINED_LABEL) && !fenced(labels);

type ChildMap = Map<number, Set<number>>;

/**
 * Each spec's children in one census list: the split markers, and the parent
 * the frontier would read (`## Parent` text first, else the tracker's own link
 * where the census carries one: Linear and Jira, open issues only). A child
 * both sources name is counted once.
 */
function childrenIn(issues: readonly (TrackerIssue | TrackerClosedIssue)[], identity: ProjectIdentity): ChildMap {
  const children: ChildMap = new Map();
  const record = (parent: number, child: number): void => {
    const set = children.get(parent) ?? new Set<number>();
    set.add(child);
    children.set(parent, set);
  };
  for (const issue of issues) {
    const splitFrom = splitParentOf(issue.body);
    if (splitFrom !== null && splitFrom !== issue.number) record(splitFrom, issue.number);
  }
  for (const [parent, numbers] of childrenByParent(issues, identity)) {
    for (const number of numbers) record(parent, number);
  }
  return children;
}

/**
 * Each spec's open and closed children from the census alone. An open one is
 * unfinished work under the spec, and closing the spec would free everything
 * it blocks.
 */
function censusChildren({ identity, open, closed }: Pick<SplitSpecInput, "identity" | "open" | "closed">): { openChildren: ChildMap; closedChildren: ChildMap } {
  return { openChildren: childrenIn(open, identity), closedChildren: childrenIn(closed, identity) };
}

/**
 * The specs whose native sub-issues the pass reads: the open specs that could
 * close (unfenced, unassigned, no open child in the census) and the closed
 * `spec-drained` ones that could reopen. Not every issue: the read costs API
 * budget, and the pass runs every 10 minutes.
 */
export function subIssueReadsFor({ identity, open, openCut, closed, drainedClosed }: Omit<SplitSpecInput, "subIssues">): number[] {
  const { openChildren } = censusChildren({ identity, open, closed });
  // A cut read closes nothing, so only the reopens need their sub-issues.
  const reads = (openCut ? [] : open)
    .filter((issue) => closable(issue.labels) && issue.assignees.length === 0 && !openChildren.has(issue.number))
    .map((issue) => issue.number);
  return [...new Set([...reads, ...drainedClosed])].sort((a, b) => a - b);
}

export function planSplitSpecs({ identity, open, openCut, closed, drainedClosed, subIssues }: SplitSpecInput): SplitSpecPlan {
  const { openChildren, closedChildren } = censusChildren({ identity, open, closed });
  for (const [spec, list] of subIssues ?? []) {
    for (const sub of list ?? []) {
      if (sub.number === spec) continue;
      const into = sub.state === "open" ? openChildren : closedChildren;
      const set = into.get(spec) ?? new Set<number>();
      set.add(sub.number);
      into.set(spec, set);
    }
  }
  // A spec whose sub-issues could not be read is left as it is this pass.
  const unknown = (spec: number): boolean => subIssues?.get(spec) === null;
  const sorted = (set: Set<number> | undefined): number[] => [...(set ?? [])].sort((a, b) => a - b);

  const close: SplitSpecCandidate[] = [];
  for (const issue of openCut ? [] : open) {
    if (!closable(issue.labels) || issue.assignees.length > 0 || unknown(issue.number)) continue;
    if ((openChildren.get(issue.number)?.size ?? 0) > 0) continue;
    // Every counted child, sub-issues included, so the apply-time re-check
    // reads each one live before the spec closes.
    const children = sorted(closedChildren.get(issue.number));
    if (children.length === 0) continue;
    close.push({ number: issue.number, children });
  }

  const reopen: SplitSpecCandidate[] = [];
  for (const number of [...drainedClosed].sort((a, b) => a - b)) {
    if (unknown(number)) continue;
    const children = sorted(openChildren.get(number));
    if (children.length > 0) reopen.push({ number, children });
  }

  const drainedOpen = open
    .filter((issue) => issue.labels.includes(SPEC_DRAINED_LABEL))
    .map((issue) => issue.number)
    .sort((a, b) => a - b);

  return { close: close.sort((a, b) => a.number - b.number), reopen, drainedOpen };
}

export interface SplitSpecDeps {
  tracker: Tracker;
  /**
   * Whose issues the tracker holds. Passed in because the pass runs before a
   * gate's first poll, when nothing else has set the project up (#611).
   */
  identity: ProjectIdentity;
  log: (line: string) => void;
  /**
   * The closed census. Defaults to `tracker.closedIssues()`; on GitHub the
   * gate passes the frontier's delta-cached reader instead, since a tracker
   * built without a census store answers with the full read.
   */
  closedIssues?: () => Promise<TrackerClosedIssue[]>;
}

/** This pass's newest comment on `spec`: a close, a reopen, or none. */
async function newestMarker(tracker: Tracker, spec: number): Promise<"closed" | "reopened" | null> {
  const comments = await tracker.comments(spec);
  for (let i = comments.length - 1; i >= 0; i--) {
    const body = comments[i]?.body ?? "";
    if (body.includes(CLOSED_MARKER)) return "closed";
    if (body.includes(REOPENED_MARKER)) return "reopened";
  }
  return null;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The native sub-issues of `specs`, or undefined when the tracker has none to
 * read. A read that throws makes every spec asked about unknown (null), so the
 * pass goes on with its other specs and touches none of these (house rule 1).
 */
async function readSpecSubIssues(
  tracker: Tracker,
  specs: number[],
  log: (line: string) => void,
): Promise<Map<number, TrackerSubIssue[] | null> | undefined> {
  if (tracker.subIssues === undefined || specs.length === 0) return undefined;
  try {
    const read = await tracker.subIssues(specs);
    // Said every pass: a spec unknown on every pass stays open for good, and
    // this line is how an operator learns why.
    const unknown = specs.filter((spec) => read.get(spec) === null);
    if (unknown.length > 0) {
      log(`split-specs: sub-issues unknown for ${unknown.map((spec) => tracker.ref(spec)).join(", ")}; left as they are this pass`);
    }
    return read;
  } catch (error) {
    log(`split-specs: sub-issue read failed, ${specs.length} spec(s) left as they are this pass: ${message(error)}`);
    return new Map(specs.map((spec) => [spec, null]));
  }
}

/**
 * One pass. Never throws: a failed read ends the pass with one log line, and
 * a failed write on one spec is logged and the pass goes on to the next.
 */
export async function splitSpecPass({ tracker, identity, log, closedIssues }: SplitSpecDeps): Promise<void> {
  let plan: SplitSpecPlan;
  try {
    const { issues: open, cut: openCut } = await tracker.openIssues();
    if (openCut) {
      log(`split-specs: closing no spec this pass: the open-issue read hit its bound after ${open.length} issues, so a child it did not reach may still be open`);
    }
    // The closed census: the one closed read, and the costly one.
    const closed = await (closedIssues ?? (() => tracker.closedIssues()))();
    // Not 100: a project drains dozens of specs a day, and one that falls off
    // this list could never be reopened.
    const drained = await tracker.withLabel(SPEC_DRAINED_LABEL, { state: "closed", limit: 1000 });
    const drainedClosed = new Set(drained.map((issue) => issue.number));
    // After the fences, so only the specs a sub-issue could close or reopen are read.
    const subIssues = await readSpecSubIssues(tracker, subIssueReadsFor({ identity, open, openCut, closed, drainedClosed }), log);
    plan = planSplitSpecs({ identity, open, openCut, closed, drainedClosed, ...(subIssues === undefined ? {} : { subIssues }) });
  } catch (error) {
    log(`split-specs: pass skipped, tracker read failed: ${message(error)}`);
    return;
  }

  let labelsEnsured = false;
  for (const candidate of plan.close) {
    try {
      // The plan came from a census that can be minutes old: re-read the
      // spec and every child right before writing, so a child reopened or a
      // spec claimed in between is never closed over.
      const spec = await tracker.live(candidate.number);
      if (spec.state !== "open") {
        log(`split-specs: skipped ${tracker.ref(candidate.number)}: already closed`);
        continue;
      }
      if (!closable(spec.labels) || spec.assignees.length > 0) {
        log(`split-specs: skipped ${tracker.ref(candidate.number)}: no longer an unfenced, unassigned spec`);
        continue;
      }
      let reopenedChild: number | null = null;
      for (const child of candidate.children) {
        if ((await tracker.live(child)).state !== "closed") {
          reopenedChild = child;
          break;
        }
      }
      if (reopenedChild !== null) {
        log(`split-specs: skipped ${tracker.ref(candidate.number)}: child ${tracker.ref(reopenedChild)} is open again`);
        continue;
      }
      if (!labelsEnsured) {
        const { missing } = await tracker.ensureLabels([SPEC_DRAINED_LABEL]);
        if (missing.length > 0) {
          // Without the label a closed spec could never be reopened by this
          // pass, so nothing is closed until it exists.
          log(`split-specs: pass ended, could not create label ${missing.join(", ")}`);
          return;
        }
        labelsEnsured = true;
      }
      const body = [
        "Every child of this spec is closed, so the spec closes:",
        "",
        ...candidate.children.map((child) => `- ${tracker.ref(child)}`),
        "",
        CLOSED_MARKER,
      ].join("\n");
      // A close that failed after its comment landed must not comment again
      // on every pass: the newest marker says which of our comments is live.
      if ((await newestMarker(tracker, candidate.number)) !== "closed") await tracker.comment(candidate.number, body);
      await tracker.done(candidate.number, SPEC_DRAINED_LABEL);
      log(`split-specs: closed ${tracker.ref(candidate.number)} (children ${candidate.children.map((c) => tracker.ref(c)).join(", ")} all closed)`);
    } catch (error) {
      if (error instanceof TrackerUnavailableError) {
        log(`split-specs: pass ended, tracker unavailable: ${error.message}`);
        return;
      }
      log(`split-specs: failed to close ${tracker.ref(candidate.number)}: ${message(error)}`);
    }
  }

  // Finish a reopen of ours that stopped before the label came off; a
  // person's reopen (the newest marker is still our close) is left as it is.
  for (const number of plan.drainedOpen) {
    try {
      if ((await newestMarker(tracker, number)) !== "reopened") continue;
      await tracker.removeLabels(number, [SPEC_DRAINED_LABEL]);
      log(`split-specs: finished reopening ${tracker.ref(number)} (label removed)`);
    } catch (error) {
      if (error instanceof TrackerUnavailableError) {
        log(`split-specs: pass ended, tracker unavailable: ${error.message}`);
        return;
      }
      log(`split-specs: failed to finish reopening ${tracker.ref(number)}: ${message(error)}`);
    }
  }

  for (const candidate of plan.reopen) {
    try {
      const spec = await tracker.live(candidate.number);
      if (spec.state !== "closed") {
        log(`split-specs: skipped reopening ${tracker.ref(candidate.number)}: already open`);
        continue;
      }
      const reopened: number[] = [];
      for (const child of candidate.children) {
        if ((await tracker.live(child)).state === "open") reopened.push(child);
      }
      if (reopened.length === 0) {
        log(`split-specs: skipped reopening ${tracker.ref(candidate.number)}: no child is open any more`);
        continue;
      }
      // The comment goes first: it is the record that this reopen is the
      // pass's own, so a reopen that fails before the label comes off is
      // finished by the next pass rather than read as a person's reopen.
      if ((await newestMarker(tracker, candidate.number)) !== "reopened") {
        const body = [
          "A child of this spec is open again, so the spec reopens:",
          "",
          ...reopened.map((child) => `- ${tracker.ref(child)}`),
          "",
          REOPENED_MARKER,
        ].join("\n");
        await tracker.comment(candidate.number, body);
      }
      await tracker.reopen(candidate.number);
      await tracker.removeLabels(candidate.number, [SPEC_DRAINED_LABEL]);
      log(`split-specs: reopened ${tracker.ref(candidate.number)} (child ${reopened.map((c) => tracker.ref(c)).join(", ")} open again)`);
    } catch (error) {
      if (error instanceof TrackerUnavailableError) {
        log(`split-specs: pass ended, tracker unavailable: ${error.message}`);
        return;
      }
      log(`split-specs: failed to reopen ${tracker.ref(candidate.number)}: ${message(error)}`);
    }
  }
}
