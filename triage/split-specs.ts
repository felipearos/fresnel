/**
 * The split-spec closer (#348).
 *
 * When the triager splits a ticket, the parent gets the `spec` label and each
 * child is created with a triage-op marker naming the parent. Nothing closed
 * the spec once its last child closed, so every ticket blocked by the spec
 * stayed blocked for good. One pass here closes a spec whose recorded
 * children are all closed, and reopens a spec this step closed when one of
 * its children has since reopened.
 *
 * "Recorded" is deliberate: only a child whose body names the parent through
 * the triager's own marker (or a `Split from #N` line) counts. A hand-written
 * spec has none, so it is never closed behind a person's back.
 */
import { SPEC_LABEL, parseParent } from "../frontier/next-tasks";
import { TrackerUnavailableError, type Tracker, type TrackerClosedIssue, type TrackerIssue } from "../tracker/types";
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
 * a triage-op marker counts, so a person's prose never makes a spec closable.
 * Never reads `## Parent`: a child's `## Parent` can name its grandparent,
 * the epic the spec itself belongs to.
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
  open: TrackerIssue[];
  closed: TrackerClosedIssue[];
  /** Numbers of CLOSED issues carrying `spec-drained`. */
  drainedClosed: ReadonlySet<number>;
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

export function planSplitSpecs({ open, closed, drainedClosed }: SplitSpecInput): SplitSpecPlan {
  const openChildren = new Map<number, number[]>();
  const closedChildren = new Map<number, number[]>();
  const record = (into: Map<number, number[]>, parent: number, child: number): void => {
    const list = into.get(parent) ?? [];
    list.push(child);
    into.set(parent, list);
  };
  for (const issue of open) {
    const parent = splitParentOf(issue.body);
    if (parent !== null && parent !== issue.number) record(openChildren, parent, issue.number);
  }
  for (const issue of closed) {
    const parent = splitParentOf(issue.body);
    if (parent !== null && parent !== issue.number) record(closedChildren, parent, issue.number);
  }
  // `## Parent` never makes a child, but an open issue naming the spec there
  // is unfinished work under it (a child a person added by hand, say), and
  // closing the spec would free everything blocked by it.
  const namedAsParent = new Set<number>();
  for (const issue of open) {
    const parent = issue.parent ?? parseParent(issue.body);
    if (parent !== null && parent !== issue.number) namedAsParent.add(parent);
  }
  const sorted = (list: number[] | undefined): number[] => [...(list ?? [])].sort((a, b) => a - b);

  const close: SplitSpecCandidate[] = [];
  for (const issue of open) {
    if (!closable(issue.labels) || issue.assignees.length > 0) continue;
    if ((openChildren.get(issue.number)?.length ?? 0) > 0 || namedAsParent.has(issue.number)) continue;
    const children = sorted(closedChildren.get(issue.number));
    if (children.length === 0) continue;
    close.push({ number: issue.number, children });
  }

  const reopen: SplitSpecCandidate[] = [];
  for (const number of [...drainedClosed].sort((a, b) => a - b)) {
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
 * One pass. Never throws: a failed read ends the pass with one log line, and
 * a failed write on one spec is logged and the pass goes on to the next.
 */
export async function splitSpecPass({ tracker, log, closedIssues }: SplitSpecDeps): Promise<void> {
  let plan: SplitSpecPlan;
  try {
    const open = await tracker.openIssues();
    // The closed census: the one closed read, and the costly one.
    const closed = await (closedIssues ?? (() => tracker.closedIssues()))();
    // Not 100: a project drains dozens of specs a day, and one that falls off
    // this list could never be reopened.
    const drained = await tracker.withLabel(SPEC_DRAINED_LABEL, { state: "closed", limit: 1000 });
    plan = planSplitSpecs({ open, closed, drainedClosed: new Set(drained.map((issue) => issue.number)) });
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
        "Every child this spec was split into is closed, so the spec closes:",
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
          "A child this spec was split into is open again, so the spec reopens:",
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
