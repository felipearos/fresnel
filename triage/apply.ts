/**
 * Making the writes: paced, idempotent, and stoppable at any point.
 *
 * By the time this runs the plan has been validated and simulated, so the
 * question here is no longer "should this happen" but "what happens when it
 * stops halfway". Three answers, and they are the whole module:
 *
 * - **Paced.** One write at a time, spaced, because a burst is what GitHub's
 *   secondary limit is for. A 403 stops the apply where it stands rather than
 *   retrying into it.
 * - **Idempotent.** Every op carries an id. Label and section writes are
 *   idempotent against the census that was just read — an `add-label` of a
 *   label the issue already has is not a write. Comments and issue creations
 *   cannot be, so they carry the id in a marker and are looked up before they
 *   are made. A native `blocked by` edge is asked of GitHub's own dependency
 *   list before it is added or taken away, whether the plan asked for it or a
 *   `## Blocked by` section implied it (#567).
 *   A write this side had to end is looked up once and never sent again
 *   (#1253).
 * - **Reversible at the body level.** Every section edit keeps a before-image,
 *   so the caller can put the bodies back if the frontier cannot read the
 *   result.
 *
 * Every GitHub call goes through the injected `gh`, so the whole engine is
 * testable without a network.
 */
import type { RateLimitSignal } from "../frontier/github-rate-limit";
import { SPEC_LABEL, classifyDependencyFailure } from "../frontier/next-tasks";
import type { GhRun } from "../tracker/command";
import { RECENT_ISSUES, inDoubt, landedIssue } from "../tracker/look-back";
import {
  UNBLOCK_MARKER_OP,
  blockedLoopOf,
  formatTriageMarker,
  leadsWithUnblock,
  triageBodyHash,
} from "./triage-marker";
import { applySection } from "./body";
import { carriesOpMarker, issueBodyWithOpMarker, opMarker, withOpMarker } from "./body";
import { appendLedger, createdIssues, doneOps, readLedger, type LedgerEntry } from "./ledger";
import type { Step } from "./order";
import { DUPLICATE_LABEL, isRefLabelOp, unblockFor, type ApplyOp, type TriagePlan } from "./plan";

export interface ApplyIo {
  gh(args: string[]): Promise<GhRun>;
  sleep(ms: number): Promise<void>;
  now(): string;
}

/** All a single call needs, so `release` can make one without an apply around it. */
type GhContext = Pick<ApplyContext, "io">;

/** What the apply knows about an issue before it touches it, from the census. */
export interface IssueState {
  body: string;
  labels: Set<string>;
}

export interface ApplyContext {
  plan: TriagePlan;
  steps: readonly Step[];
  io: ApplyIo;
  /** Path of the JSONL ledger for this unit. */
  ledger: string;
  spacingMs: number;
  /** The census's view of every issue the plan writes to. */
  state: Map<number, IssueState>;
  /** The project's repository labels, in a project with several (#922). */
  repoLabels?: readonly string[];
}

/**
 * The repository label a split's child is opened with: the one on the ticket it
 * came from. That is a person's choice carried on, never the triager's: with
 * none on it, or two, the child gets none and waits for one.
 */
function inheritedRepoLabel(context: ApplyContext): string[] {
  const named = (context.repoLabels ?? []).filter((label) => hasLabel(context.state.get(context.plan.unit)?.labels, label));
  return named.length === 1 ? named : [];
}
const hasLabel = (labels: ReadonlySet<string> | undefined, label: string): boolean =>
  [...(labels ?? [])].some((name) => name.toLowerCase() === label.toLowerCase());

export interface ApplyReport {
  outcome: "applied" | "rate-limited" | "failed";
  performed: number;
  skipped: number;
  /** Plan-local ref to the issue number it became. */
  created: Map<string, number>;
  /** Issue number to the body it had before this apply changed it. */
  beforeImages: Map<number, string>;
  problem: string | null;
  rateLimit: RateLimitSignal | null;
}

/** GitHub said no because of a rate limit; anything else is an ordinary failure. */
class RateLimited extends Error {
  constructor(readonly signal: RateLimitSignal) {
    super(`rate limited: ${signal.kind}`);
  }
}

/** The repository has no dependency data to read, which only a derived edge may shrug off. */
class NoDependencyData extends Error {}

export async function applySteps(context: ApplyContext): Promise<ApplyReport> {
  const ledgerEntries = readLedger(context.ledger);
  const done = doneOps(ledgerEntries);
  const created = createdIssues(ledgerEntries);
  const refs = new Map<string, number>();
  for (const [opId, issue] of created) {
    const step = context.steps.find((candidate) => candidate.op.opId === opId);
    if (step !== undefined && step.op.op === "create-issue") refs.set(step.op.ref, issue);
  }

  const report: ApplyReport = {
    outcome: "applied",
    performed: 0,
    skipped: 0,
    created: refs,
    beforeImages: new Map(),
    problem: null,
    rateLimit: null,
  };

  let first = true;
  for (const { op } of context.steps) {
    if (done.has(op.opId)) {
      report.skipped += 1;
      continue;
    }
    // Spacing goes BEFORE the write and only between real ones: a rerun that
    // skips twenty already-applied ops should not sleep thirty seconds first.
    if (!first) await context.io.sleep(context.spacingMs);
    first = false;

    try {
      const entry = await perform(op, context, report);
      appendLedger(context.ledger, { ...entry, opId: op.opId, at: context.io.now() });
      if (entry.result === "applied") report.performed += 1;
      else report.skipped += 1;
    } catch (error) {
      if (error instanceof RateLimited) {
        report.outcome = "rate-limited";
        report.rateLimit = error.signal;
        report.problem = `stopped at ${op.opId}: ${error.message}`;
      } else {
        report.outcome = "failed";
        report.problem = `stopped at ${op.opId}: ${error instanceof Error ? error.message : String(error)}`;
      }
      return report;
    }
  }
  return report;
}

type Outcome = Pick<LedgerEntry, "op" | "result"> & Partial<Pick<LedgerEntry, "issue" | "commentId" | "detail">>;

async function perform(op: ApplyOp, context: ApplyContext, report: ApplyReport): Promise<Outcome> {
  if (isRefLabelOp(op)) {
    const issue = report.created.get(op.ref);
    if (issue === undefined) throw new Error(`no issue was created for ref ${op.ref}`);
    return addLabel(issue, op.label, op.op, context);
  }

  switch (op.op) {
    case "add-label":
      return addLabel(op.issue, op.label, op.op, context);

    // The same write, kept as two ops because they are two different
    // permissions: `remove-label` may not touch a `*-blocked` at all, and
    // `unblock` may touch nothing else. `validate.ts` holds that line; by the
    // time a step reaches here it has been earned, and what is left is one
    // idempotent `gh issue edit`.
    case "remove-label":
    case "unblock": {
      const state = context.state.get(op.issue);
      if (state !== undefined && !state.labels.has(op.label)) {
        return { op: op.op, result: "skipped", detail: `#${op.issue} does not carry ${op.label}` };
      }
      await write(
        context,
        ["issue", "edit", String(op.issue), "--remove-label", op.label],
        async () => !(await carriesLabel(op.issue, op.label, context)),
      );
      state?.labels.delete(op.label);
      return { op: op.op, result: "applied" };
    }

    case "set-section": {
      const state = context.state.get(op.issue);
      if (state === undefined) throw new Error(`no census body for #${op.issue}`);
      const next = applySection(state.body, op.heading, op.mode, op.body);
      // Against the NORMALISED body: `applySection` folds CRLF away, and
      // GitHub's web editor emits CRLF routinely, so comparing against the raw
      // census body would rewrite every such issue on every rerun.
      if (next === state.body.replace(/\r\n/g, "\n")) {
        return { op: op.op, result: "skipped", detail: `#${op.issue} already reads that way` };
      }
      if (!report.beforeImages.has(op.issue)) report.beforeImages.set(op.issue, state.body);
      await write(context, ["issue", "edit", String(op.issue), "--body", next], () => bodyReads(op.issue, next, context));
      state.body = next;
      return { op: op.op, result: "applied" };
    }

    case "comment": {
      const body = withOpMarker(unblockStamped(op, context), op.opId);
      if (await alreadyCommented(op.issue, op.opId, context)) {
        return { op: op.op, result: "skipped", detail: "a comment with this op id is already posted" };
      }
      const { run: posted } = await write(context, ["issue", "comment", String(op.issue), "--body", body], () =>
        alreadyCommented(op.issue, op.opId, context),
      );
      return { op: op.op, result: "applied", commentId: posted.stdout.trim() || undefined };
    }

    case "create-issue": {
      const existing = await alreadyCreated(op.opId, context);
      if (existing !== null) {
        report.created.set(op.ref, existing);
        return { op: op.op, result: "skipped", issue: existing, detail: "an issue with this op id exists" };
      }
      // The body posted and the body remembered must be one string, or a
      // later set-section on the child edits a body GitHub never received.
      const body = issueBodyWithOpMarker(op.body, op.opId, splitSpecOf(context.plan));
      const args = ["issue", "create", "--title", op.title, "--body", body];
      const labels = [...(op.labels ?? []), ...inheritedRepoLabel(context)];
      for (const label of labels) args.push("--label", label);
      const since = Date.parse(context.io.now());
      const { run: result, found } = await write(context, args, () => justCreated(op.opId, since, context));
      const number = found ?? issueNumberOf(result.stdout);
      if (number === null) throw new Error(`could not read the new issue number from ${result.stdout.trim()}`);
      report.created.set(op.ref, number);
      context.state.set(number, {
        body,
        labels: new Set(labels),
      });
      return { op: op.op, result: "applied", issue: number };
    }

    case "add-blocker": {
      const blocker =
        typeof op.blockedBy === "number" ? op.blockedBy : report.created.get(op.blockedBy);
      if (blocker === undefined) throw new Error(`no issue was created for ref ${String(op.blockedBy)}`);
      return addDependency(op.issue, blocker, op.op, context);
    }

    case "link-blocker": {
      const issue = typeof op.target === "number" ? op.target : report.created.get(op.target);
      if (issue === undefined) throw new Error(`no issue was created for ref ${String(op.target)}`);
      // On a rerun the created child is already in the census, so a body that
      // names its own number derives an edge from the child to itself.
      if (issue === op.blocker) {
        return { op: op.op, result: "skipped", detail: `#${issue} names itself as its blocker` };
      }
      return unlessNoDependencyData(op.op, issue, () => addDependency(issue, op.blocker, op.op, context));
    }

    case "unlink-blocker":
      return unlessNoDependencyData(op.op, op.issue, () => removeDependency(op.issue, op.blocker, op.op, context));

    case "close": {
      if (await isClosed(op.issue, context)) {
        return { op: op.op, result: "skipped", detail: `#${op.issue} is already closed` };
      }
      const args = ["issue", "close", String(op.issue)];
      if (op.evidence.kind === "duplicate-of") {
        // A duplicate is NOT planned work that got done, and GitHub renders the
        // two differently everywhere. The `duplicate` label goes on first, in a
        // write of its own, so the reason survives a reader who only sees
        // labels — and so a rerun that dies between the two still closes.
        await addLabel(op.issue, DUPLICATE_LABEL, "add-label", context);
        args.push("--reason", "not planned");
      }
      // `gh` posts the comment and then closes, so an earlier run that died in
      // between left the comment on an open issue.
      if (op.comment !== undefined && !(await alreadyCommented(op.issue, op.opId, context))) {
        args.push("--comment", withOpMarker(op.comment, op.opId));
      }
      await write(context, args, () => isClosed(op.issue, context));
      return { op: op.op, result: "applied" };
    }

    // A Linear or Jira project's Slack-intake ops. `validate.ts` refuses them
    // on GitHub before anything is applied, so reaching here is a bug.
    case "propose":
    case "to-person":
      throw new Error(`triage op "${op.op}" is unreachable on GitHub: the validator refuses it`);
  }
}

/**
 * The unblock's comment, with its `op=unblock` triage marker appended — that
 * marker being the only durable record that this ticket has been rescued
 * (felipearos/ralph#150).
 *
 * Stamped HERE rather than written into the plan because the marker carries
 * `triageBodyHash` of the issue body — a truncated sha256 no model can produce
 * by hand — so a plan required to supply one would be refused every time.
 *
 * It does NOT make the count safer than a plan-written marker would: this
 * comment is posted in the `comment` phase and the label comes off in the
 * `unblock` phase after it (`order.ts`), so a `gh` failure in between leaves
 * the marker posted and the block in place either way. That costs the ticket a
 * rescue slot it did not spend, which is the direction to fail in — but it is
 * the ordering that decides that, not where the marker is written.
 *
 * The body it hashes is the state as of this step, which the `set-section`
 * before it has already rewritten: a rescue's decision was made about the
 * re-specified ticket, not the one the coder gave up on. A ticket the census
 * gave no body for throws rather than hashing the empty string — the same
 * policy as `set-section` ten lines up, and for a sharper reason: a marker
 * pinned to nothing is a rescue COUNT entry that can never match a real body.
 *
 * `validate.ts` guarantees exactly one comment leads with the line, so this
 * cannot stamp two markers and count one rescue as two.
 */
function unblockStamped(op: Extract<ApplyOp, { op: "comment" }>, context: ApplyContext): string {
  const unblock = unblockFor(context.plan, op.issue);
  if (unblock === null) return op.body;
  const loop = blockedLoopOf(unblock.label);
  if (loop === null || !leadsWithUnblock(op.body, loop)) return op.body;

  const state = context.state.get(op.issue);
  if (state === undefined) throw new Error(`no census body for #${op.issue}`);
  const marker = formatTriageMarker(
    { attempt: context.plan.attempt, outcome: context.plan.outcome, body: triageBodyHash(state.body) },
    { loop: context.plan.loop, unit: context.plan.unit, op: UNBLOCK_MARKER_OP, labels: [unblock.label] },
  );
  return `${op.body}\n\n${marker}`;
}

async function addLabel(
  issue: number,
  label: string,
  op: ApplyOp["op"],
  context: ApplyContext,
): Promise<Outcome> {
  const state = context.state.get(issue);
  if (state !== undefined && state.labels.has(label)) {
    return { op, result: "skipped", detail: `#${issue} already carries ${label}` };
  }
  await write(context, ["issue", "edit", String(issue), "--add-label", label], () => carriesLabel(issue, label, context));
  state?.labels.add(label);
  return { op, result: "applied" };
}

const dependenciesPath = (issue: number): string => `repos/{owner}/{repo}/issues/${issue}/dependencies/blocked_by`;

/**
 * Add a native `blocked by` edge, unless GitHub already has it.
 *
 * Asked of GitHub, not only of the ledger: a rerun in a fresh worktree has no
 * ledger, and re-POSTing a dependency that exists is an error that would stop
 * the apply short of the writes still outstanding.
 */
async function addDependency(
  issue: number,
  blocker: number,
  op: ApplyOp["op"],
  context: ApplyContext,
): Promise<Outcome> {
  const existing = await readDependencies(issue, "[.[].number]", context);
  if (numbersIn(existing).includes(blocker)) {
    return { op, result: "skipped", detail: `#${issue} is already blocked by #${blocker}` };
  }
  const read = await run(context, ["api", `repos/{owner}/{repo}/issues/${blocker}`, "--jq", ".id"]);
  const id = read.stdout.trim();
  // `-F`, not `-f`: the endpoint takes issue_id as an integer, `-f` sends
  // every value as a string, and GitHub answers that with a 422 (#780).
  await write(context, ["api", "--method", "POST", dependenciesPath(issue), "-F", `issue_id=${id}`], async () =>
    hasEdge(await readEdges(issue, context), id),
  );
  return { op, result: "applied", detail: `#${issue} blocked by #${blocker}` };
}

/**
 * Take a native edge away, if GitHub has it.
 *
 * The body edit that drops the blocker from the section comes after this, and
 * once it lands no rerun can derive the removal again. So an answer this
 * cannot read throws instead of passing for "no such edge".
 */
async function removeDependency(
  issue: number,
  blocker: number,
  op: ApplyOp["op"],
  context: ApplyContext,
): Promise<Outcome> {
  const edges = await readEdges(issue, context);
  const absent: Outcome = { op, result: "skipped", detail: `#${issue} is not blocked by #${blocker}` };
  if (!edges.some((edge) => edge.number === blocker)) return absent;

  const read = await run(context, ["api", `repos/{owner}/{repo}/issues/${blocker}`, "--jq", ".id"]);
  const id = read.stdout.trim();
  if (!/^\d+$/.test(id)) throw new Error(`could not read the id of #${blocker} from ${id}`);
  // A dependency may be another repository's issue with the same number, and
  // that is not the edge the section named.
  if (!hasEdge(edges, id)) return absent;
  await write(
    context,
    ["api", "--method", "DELETE", `${dependenciesPath(issue)}/${id}`],
    async () => !hasEdge(await readEdges(issue, context), id),
  );
  return { op, result: "applied", detail: `#${issue} no longer blocked by #${blocker}` };
}

/**
 * The dependency list read, its "this repository has none" failure told apart
 * from every other. A full page: the default of 30 could hide an edge on a
 * second one, which would then be posted again or never removed.
 */
async function readDependencies(issue: number, jq: string, context: ApplyContext): Promise<string> {
  try {
    return (await run(context, ["api", `${dependenciesPath(issue)}?per_page=100`, "--jq", jq])).stdout;
  } catch (error) {
    if (error instanceof RateLimited || !(error instanceof Error)) throw error;
    if (classifyDependencyFailure(error.message) === "fatal") throw error;
    throw new NoDependencyData(error.message);
  }
}

interface Edge {
  number: number;
  id: number;
}

/** The edges with their REST ids. An answer that is not a list throws: it must not pass for "no edges". */
async function readEdges(issue: number, context: ApplyContext): Promise<Edge[]> {
  const answer = await readDependencies(issue, "[.[] | {number, id}]", context);
  const edges = dependencyRefsIn(answer);
  if (edges === null) throw new Error(`could not read the dependencies of #${issue} from ${answer.trim()}`);
  return edges;
}

const hasEdge = (edges: readonly Edge[], id: string): boolean => edges.some((edge) => String(edge.id) === id);

/**
 * A derived edge is a courtesy to the issue page: the section already gates
 * the ticket. So a repository without dependency data skips it, where an
 * `add-blocker` the plan asked for still fails.
 */
async function unlessNoDependencyData(
  op: ApplyOp["op"],
  issue: number,
  write: () => Promise<Outcome>,
): Promise<Outcome> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof NoDependencyData)) throw error;
    return { op, result: "skipped", detail: `no dependency data for #${issue}: ${error.message}` };
  }
}

/**
 * The marker lookup that covers the gap the ledger cannot: the line recording a
 * write is appended AFTER the write, so a kill in between leaves a comment with
 * no record of it. GitHub itself is the record in that window.
 */
export async function alreadyCommented(issue: number, opId: string, context: GhContext): Promise<boolean> {
  const read = await run(context, [
    "issue",
    "view",
    String(issue),
    "--json",
    "comments",
    "--jq",
    ".comments[].body",
  ]);
  return carriesOpMarker(read.stdout, opId);
}

/** Whether GitHub shows the label on the issue now. Its label names ignore case. */
export async function carriesLabel(issue: number, label: string, context: GhContext): Promise<boolean> {
  const read = await run(context, ["issue", "view", String(issue), "--json", "labels", "--jq", ".labels[].name"]);
  return hasLabel(new Set(read.stdout.split("\n").map((name) => name.trim())), label);
}

/** GitHub may hand a body back with other line ends and without its outer whitespace. */
const folded = (body: string): string => body.replaceAll("\r\n", "\n").trim();

async function bodyReads(issue: number, body: string, context: GhContext): Promise<boolean> {
  const read = await run(context, ["issue", "view", String(issue), "--json", "body", "--jq", ".body"]);
  return folded(read.stdout) === folded(body);
}

async function isClosed(issue: number, context: GhContext): Promise<boolean> {
  const read = await run(context, ["issue", "view", String(issue), "--json", "state", "--jq", ".state"]);
  return read.stdout.trim() === "CLOSED";
}

/**
 * The issue a stopped create left behind, or false. The plain list and not
 * `--search`: the search index lags, and would not know an issue seconds old.
 */
async function justCreated(opId: string, since: number, context: GhContext): Promise<number | false> {
  const read = await run(context, [
    "issue",
    "list",
    "--state",
    "all",
    "--limit",
    String(RECENT_ISSUES),
    "--json",
    "number,body,createdAt",
  ]);
  const rows = JSON.parse(read.stdout || "[]") as { number: number; body: string; createdAt: string }[];
  return landedIssue(rows, opMarker(opId), since)?.number ?? false;
}

/**
 * The spec a split plan's children are split from: the issue its `spec`
 * add-label demotes, else the unit. Undefined for any other outcome, so only
 * a split child is stamped `Split from #N.` (#348).
 */
function splitSpecOf(plan: TriagePlan): number | undefined {
  if (plan.outcome !== "split") return undefined;
  const demoted = plan.ops.find((op) => op.op === "add-label" && op.label === SPEC_LABEL);
  return demoted !== undefined && demoted.op === "add-label" ? demoted.issue : plan.unit;
}

/** The issue an earlier run made for this op, or null. An unreadable answer throws: taken for "none", it would make a second one. */
async function alreadyCreated(opId: string, context: ApplyContext): Promise<number | null> {
  const read = await run(context, [
    "issue",
    "list",
    "--state",
    "all",
    "--limit",
    "50",
    "--search",
    `"ralph:triage-op id=${opId}" in:body`,
    "--json",
    "number,body",
  ]);
  const rows = JSON.parse(read.stdout || "[]") as { number: number; body: string }[];
  const found = rows.find((row) => carriesOpMarker(row.body, opId));
  if (found !== undefined) return found.number;
  // The search index lags. A create that was cut off is answered by running the
  // plan again, often within seconds, so the newest issues are read as well.
  return (await justCreated(opId, 0, context)) || null;
}

/** The issue numbers in a `--jq '[.[].number]'` answer; anything unreadable is none. */
function numbersIn(stdout: string): number[] {
  try {
    const parsed = JSON.parse(stdout || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((value): value is number => typeof value === "number") : [];
  } catch {
    return [];
  }
}

/** The edges in a `--jq '[.[] | {number, id}]'` answer, or null when it is not one. */
function dependencyRefsIn(stdout: string): Edge[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const isRef = (value: unknown): value is Edge => {
    const ref = value as { number?: unknown; id?: unknown } | null;
    return typeof ref?.number === "number" && typeof ref.id === "number";
  };
  return Array.isArray(parsed) && parsed.every(isRef) ? parsed : null;
}

/** `gh issue create` prints the new issue's URL; the number is its last segment. */
export function issueNumberOf(stdout: string): number | null {
  const match = /\/(\d+)\s*$/.exec(stdout.trim());
  return match === null ? null : Number(match[1]);
}

async function run(context: GhContext, args: string[]): Promise<GhRun> {
  return checked(await context.io.gh(args));
}

/** The run when it worked; otherwise a throw that says whether GitHub throttled it. */
function checked(result: GhRun): GhRun {
  if (result.outcome === "ok") return result;
  if (result.throttle !== null) throw new RateLimited(result.throttle);
  throw new Error(`${result.reason ?? ""}\n${result.stdout}`.trim());
}

/**
 * Send one write, once.
 *
 * A write this side ended may have landed, and sending it again could make a
 * second comment or issue. So `look` asks GitHub for it: there, it counts as
 * made, and `found` is what the look returned. Missing or unreadable, the run
 * stays `unknown` with the doubt in its reason. A throttled look is unreadable
 * like any other: "rate limited" would invite a retry of a write that may be there.
 */
export async function writeOnce<T>(
  context: GhContext,
  args: string[],
  look: () => Promise<T | false>,
): Promise<{ run: GhRun; found: T | null }> {
  const sent = await context.io.gh(args);
  if (sent.outcome !== "unknown") return { run: sent, found: null };
  let doubt: "missing" | "unread" = "missing";
  try {
    const found = await look();
    if (found !== false) return { run: { outcome: "ok", stdout: "", reason: null, throttle: null }, found };
  } catch {
    doubt = "unread";
  }
  return { run: { ...sent, reason: inDoubt(sent.reason ?? "", doubt) }, found: null };
}

/** `writeOnce` for a step of the apply, which a write that did not work stops. */
async function write<T>(
  context: GhContext,
  args: string[],
  look: () => Promise<T | false>,
): Promise<{ run: GhRun; found: T | null }> {
  const written = await writeOnce(context, args, look);
  checked(written.run);
  return written;
}

/**
 * Put back every body this apply changed.
 *
 * The last resort, for a frontier that cannot read the result: the plan passed
 * the simulation, so a real frontier that throws means the world moved under
 * it, and a backlog no loop can select from is worse than an untriaged issue.
 * Labels and comments are deliberately NOT reverted — a label is visible and
 * harmless, and deleting a comment destroys the only trace of what happened.
 * Native blocker edges are not either: the section put back gates the ticket by
 * itself, and an added edge that stays can only hold the ticket longer.
 */
export async function restoreBodies(
  beforeImages: ReadonlyMap<number, string>,
  context: Pick<ApplyContext, "io" | "spacingMs">,
): Promise<{ restored: number[]; failed: number[] }> {
  const restored: number[] = [];
  const failed: number[] = [];
  let first = true;
  for (const [issue, body] of beforeImages) {
    if (!first) await context.io.sleep(context.spacingMs);
    first = false;
    const { run: result } = await writeOnce(context, ["issue", "edit", String(issue), "--body", body], () =>
      bodyReads(issue, body, context),
    );
    if (result.outcome === "ok") restored.push(issue);
    else failed.push(issue);
  }
  return { restored, failed };
}
