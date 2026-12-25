/**
 * The triage panel's derivations (#147).
 *
 * The panel answers three questions an operator has about the triager: what is
 * waiting in its intake, what has it decided lately, and how much has it
 * written. All three are already on the dashboard; what is left is picking the
 * honest shape, which is what lives here — `.tsx` has no tests, so every
 * decision this panel makes is made in this file.
 */
import { REPO_NOT_SET_UP, TRIAGE_BUCKETS, triagers, type DashboardOverview, type TriageBucket, type TriageUnitView } from "../contracts";
import type { FoldLine } from "./fold-model";

/** One intake bucket on the panel. */
export interface TriageBucketRow {
  bucket: TriageBucket;
  count: number;
  /**
   * The bucket the intake would hand over next: the first NON-EMPTY one in
   * `TRIAGE_BUCKETS` order, so a cleared intake has none. Marked because
   * without it every count reads like a queue, when only this one is work
   * anybody is about to do.
   *
   * This is the single source for both the badge and the tint. The panel used
   * to re-derive `leading && count > 0` for the badge, which is `bucketTone`'s
   * own predicate — two copies of "which bucket is being worked", one of them
   * in a `.tsx` no test compiles.
   */
  next: boolean;
}

/** One triager's own row: what it wrote, and the units it decided. */
export interface TriagerRow {
  loop: string;
  /** Null when its ledgers could not be read — unknown, not nothing written. */
  writesLastHour: number | null;
  /** Null when nothing configured a cap, or the runtime never read one. */
  maxWrites: number | null;
  units: TriageUnitView[];
}

export interface TriagePanelView {
  /** Null when the frontier could not be read: the intake is unknown, not empty. */
  buckets: TriageBucketRow[] | null;
  /** Why the latest read of the intake failed; the buckets are then missing, or from an older read. */
  problem: string | null;
  /** The project's repositories whose tickets the buckets lack, each with its reason. No failure of the read, which has the others. */
  unread: string | null;
  /** Ready tickets no loop can take for want of a difficulty label; null is unknown. */
  untriaged: number | null;
  /** One row per triager on the roster, in roster order. */
  triagers: TriagerRow[];
}

function intakeProblem(frontier: DashboardOverview["frontier"]): string | null {
  return frontier?.view != null && frontier.failedAt == null ? null : (frontier?.problem ?? "no reason was reported");
}

/** A repository with no config yet is left out: there is nothing of it to read. */
function unreadRepositories(frontier: DashboardOverview["frontier"]): string | null {
  const unread = (frontier?.repos ?? []).filter(({ problem }) => problem !== null && problem !== REPO_NOT_SET_UP);
  return unread.length === 0 ? null : unread.map(({ key, problem }) => `${key}: ${problem}`).join("; ");
}

/**
 * The panel, or null when this project has no triager.
 *
 * Null rather than an empty panel: a project that staffs no triager has no
 * intake to show, and drawing one with a zero per bucket would read as a clear
 * backlog rather than as a question nobody is asking.
 */
export function triagePanel(data: DashboardOverview): TriagePanelView | null {
  const rows = triagers(data.loops);
  if (rows.length === 0) return null;
  const view = data.frontier?.view ?? null;
  const leading = view === null ? null : (TRIAGE_BUCKETS.find((bucket) => view.triage[bucket] > 0) ?? null);
  return {
    buckets:
      view === null
        ? null
        : TRIAGE_BUCKETS.map((bucket) => ({ bucket, count: view.triage[bucket], next: bucket === leading })),
    problem: intakeProblem(data.frontier),
    unread: unreadRepositories(data.frontier),
    untriaged: view === null ? null : view.untriaged.length,
    triagers: rows.map((entry) => ({
      loop: entry.loop,
      writesLastHour: entry.triage?.writesLastHour ?? null,
      maxWrites: entry.triage?.maxWrites ?? null,
      units: entry.triage?.units ?? [],
    })),
  };
}

/** Every bucket's count added up, or null while the intake is unknown. */
export const triageWaiting = (panel: TriagePanelView): number | null =>
  panel.buckets === null ? null : panel.buckets.reduce((sum, row) => sum + row.count, 0);

/**
 * How a bucket's count reads: the leading bucket is what a triager takes next,
 * and anything behind it is backlog nobody is stuck on.
 *
 * A cleared intake has no `next` bucket at all, so nothing is tinted — an
 * intake with nothing in it is the good case, and colouring it would make a
 * cleared backlog look like an alert.
 */
export const bucketTone = (row: TriageBucketRow): "neutral" | "info" => (row.next ? "info" : "neutral");

/** The closed panel's line. It names the next bucket, since only that one is work anybody is about to do. */
export function triageLine(panel: TriagePanelView): FoldLine {
  const waiting = triageWaiting(panel);
  if (waiting === null) return { summary: "The intake could not be read", tone: "warn", failed: true };
  const next = panel.buckets?.find((row) => row.next);
  const summary = next === undefined ? "Nothing waiting" : `${waiting} waiting, ${next.bucket} next`;
  // A kept census must not read as current.
  return panel.problem === null ? { summary, failed: false } : { summary: `${summary}, the latest read failed`, tone: "warn", failed: true };
}
