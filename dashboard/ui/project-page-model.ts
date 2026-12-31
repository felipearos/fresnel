/**
 * What the Project page of a phone says: the project's other pages as rows,
 * each with a short status, and the ones that need a look on top. The words
 * and the grouping are decided here, without drawing them; `project-page.tsx`
 * hands in the reads.
 *
 * A status is a claim, so a row never guesses: a read on its way gives a
 * placeholder, a failed one says "Not read", and only an answer says that all
 * is well.
 */
import type { DashboardOverview, EvalProposalsView, LabelsView, MainCiView } from "../contracts";
import { rulesGlance, type MenuEntry } from "./agents-menu-model";
import { mainRedWords } from "./bottom-bar-model";
import { proposalGroups } from "./evals-model";
import { labelsPage } from "./labels-model";
import { sourceLine } from "./ownership-model";
import type { Read } from "./query-reads";
import { leftoverGroups } from "./reconciliation-model";
import { LOCAL_ONLY } from "./remote-model";
import { explainingWindow, limitsShown } from "./usage-limits-phone-model";
import type { LimitRow, LimitWindow } from "./usage-limits-model";

export type RowId = "ci" | "usage" | "ownership" | "reconciliation" | "rules" | "learnings" | "evals" | "labels" | "settings" | "sleep";

export interface RowStatus {
  text: string;
  tone: "quiet" | "warn" | "bad";
  /** It asks for the operator, so its row goes to the top. A read that failed is amber too, but its row stays. */
  look: boolean;
}

/** `loading` holds a status's place; null says nothing, for a row with nothing to say. */
export type RowSaid = RowStatus | "loading" | null;

const quiet = (text: string): RowStatus => ({ text, tone: "quiet", look: false });
const NOT_READ: RowStatus = { text: "Not read", tone: "warn", look: false };
const NOT_SET_UP = quiet("Not set up");
const count = (many: number, one: string, more = `${one}s`): string => `${many} ${many === 1 ? one : more}`;

/** A row's status from its read. An answer kept through a failed poll still counts; the frame says how old it is. */
export function saidOf<T>(read: Read<T>, words: (data: T) => RowSaid, notSetUp = false): RowSaid {
  if (read.state !== "loading" && read.data !== null) return words(read.data);
  // Its reads fail by design until the setup lands, which is no outage.
  if (notSetUp) return NOT_SET_UP;
  return read.state === "loading" ? "loading" : NOT_READ;
}

/** Main, of every repository somebody measures. Red first, since the others do not make it better. */
export function ciStatus(mains: readonly MainCiView[] | undefined): RowStatus {
  const red = mainRedWords(mains);
  if (red !== null) return { text: red, tone: "bad", look: true };
  // Absent from a dashboard older than this page: not known, as for one that could not be read.
  if (mains === undefined || mains.some(({ state }) => state === "unread")) return NOT_READ;
  const green = mains.filter(({ state }) => state === "green").length;
  if (green === 0) return quiet("Not checked");
  return quiet(green === mains.length ? "main is green" : `main is green in ${green} of ${mains.length}`);
}

export function ownershipStatus({ ownership }: Pick<DashboardOverview, "ownership">): RowStatus {
  const contested = ownership.contested.length;
  if (contested > 0) return { text: count(contested, "conflict"), tone: "bad", look: true };
  // With a source down a conflict may only be out of sight.
  return sourceLine(ownership.sources) === null ? quiet("No conflicts") : NOT_READ;
}

export function leftoversStatus(data: Pick<DashboardOverview, "reconciliation" | "unattributed">): RowStatus {
  const left = leftoverGroups(data).reduce((sum, { entries }) => sum + entries.length, 0);
  return left === 0 ? quiet("Nothing left over") : { text: `${left} left over`, tone: "warn", look: true };
}

export const learningsStatus = (open: number | null | undefined): RowStatus => (open == null ? NOT_READ : quiet(`${open} open`));

/** `41% of week`, in the window's own time where its name gives one. */
function windowWords({ label, percent }: LimitWindow): string {
  const of = /week|7[ -]?d/i.test(label) ? " of week" : /month/i.test(label) ? " of month" : /\b5[ -]?h/i.test(label) ? " of 5 hours" : /da(y|ily)/i.test(label) ? " of day" : " used";
  return `${percent}%${of}`;
}

/** The provider closest to its limit, by the rule the Usage page opens on. */
export function usageStatus(rows: LimitRow[]): RowStatus {
  const row = limitsShown(rows).shown[0];
  if (row === undefined) return quiet("No limits known");
  const window = explainingWindow(row);
  const words = window === null || window.percent === null ? row.state.text : windowWords(window);
  if (row.state.tone === "bad" || row.state.tone === "warn") {
    // Refused below 100%: the figure would hide that work has stopped.
    const stopped = row.refusedBy !== null || (window?.percent ?? 0) >= 100;
    return { text: stopped ? "Limit reached" : words, tone: row.state.tone, look: true };
  }
  if (row.readFailed) return NOT_READ;
  // A neutral row's figure is from before a reset or carried forward, so it says nothing of now.
  return quiet(row.state.tone === "good" ? words : "No reading");
}

export function evalsStatus(view: EvalProposalsView): RowStatus {
  if (view.problem !== null) return NOT_READ;
  const { ready, waiting } = proposalGroups(view.proposals);
  const many = ready.length + waiting.length;
  return quiet(many === 0 ? "No proposals" : count(many, "proposal"));
}

export function labelsStatus(view: LabelsView): RowStatus {
  const { needed, missing } = labelsPage(view);
  if (missing > 0) return { text: `${missing} missing`, tone: "warn", look: true };
  // A label nobody could check, or a loop whose labels were not read, may be a missing one.
  if (needed.length === 0 || view.problems.length > 0 || needed.some((label) => label.onRepo === null)) return NOT_READ;
  return quiet("None missing");
}

export function rulesStatus(entries: readonly MenuEntry[]): RowSaid {
  const glance = rulesGlance(entries);
  return glance === null ? "loading" : { text: glance.text, tone: glance.tone, look: glance.tone !== "quiet" && glance.unread !== true };
}

export const localOnly: RowStatus = quiet(LOCAL_ONLY);

export interface ProjectRow {
  id: RowId;
  title: string;
  /** What is behind it, in a few words. */
  line: string;
  said: RowSaid;
}

export interface ProjectGroup {
  title: string;
  rows: ProjectRow[];
}

const ROWS: Record<RowId, { title: string; line: string }> = {
  ci: { title: "CI", line: "Checks on main" },
  usage: { title: "Usage", line: "Tokens and limits" },
  ownership: { title: "Ownership", line: "Who holds each ticket" },
  reconciliation: { title: "Reconciliation", line: "Leftover branches and folders" },
  rules: { title: "Agent rules", line: "Verifier, sentinel, routing" },
  learnings: { title: "Learnings", line: "What agents ran into" },
  evals: { title: "Evals", line: "Tests of the agents" },
  labels: { title: "Labels", line: "Labels agents need" },
  settings: { title: "Settings", line: "This project and the host" },
  sleep: { title: "Sleep project", line: "Pause every agent after its current work" },
};

const GROUPS: readonly { title: string; rows: readonly RowId[] }[] = [
  { title: "Running", rows: ["ci", "usage", "ownership", "reconciliation"] },
  { title: "Improving the agents", rows: ["rules", "learnings", "evals"] },
  { title: "Setup", rows: ["labels", "settings", "sleep"] },
];

/** The page's groups. A row that needs a look leaves its own group for the first one; a group with no row is not there. */
export function projectGroups(said: Record<Exclude<RowId, "settings" | "sleep">, RowSaid>, sleep: { shown: boolean; said: RowSaid }): ProjectGroup[] {
  const all: Record<RowId, RowSaid> = { ...said, settings: null, sleep: sleep.said };
  const rowOf = (id: RowId): ProjectRow => ({ id, ...ROWS[id], said: all[id] });
  const looks = (row: ProjectRow): boolean => row.said !== null && row.said !== "loading" && row.said.look;
  const own = GROUPS.map(({ title, rows }) => ({ title, rows: rows.filter((id) => id !== "sleep" || sleep.shown).map(rowOf) }));
  return [
    { title: "Needs a look", rows: own.flatMap(({ rows }) => rows.filter(looks)) },
    ...own.map(({ title, rows }) => ({ title, rows: rows.filter((row) => !looks(row)) })),
  ].filter(({ rows }) => rows.length > 0);
}
