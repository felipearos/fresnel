/**
 * What the bottom bar of a phone decides (#991): which place is current, what
 * a mark says, when an agent needs the operator and when the keyboard is open.
 */
import type { ControlView, DashboardLoop, MainCiView } from "../contracts";
import { keyboardOver, LEAST_KEYBOARD } from "./detail-sheet-model";

/** The pages of a project the bar opens by itself, in its order. Project lists the others. */
export const BAR_PAGES = [
  { page: "agents", label: "Agents" },
  { page: "backlog", label: "Backlog" },
  { page: "notifications", label: "Alerts" },
  { page: "project", label: "Project" },
] as const;

export type BarPage = (typeof BAR_PAGES)[number]["page"];

/**
 * The place that is current for the page on screen. `behind`: the page is one
 * the place leads to and not the place's own, so a tap there goes back to it.
 * An agent's page is behind Agents, and every page the bar has no place for is
 * behind Project, which lists them.
 */
export function barPlaceOf(page: string): { page: BarPage; behind: boolean } {
  const own = BAR_PAGES.find((entry) => entry.page === page)?.page;
  if (own !== undefined) return { page: own, behind: false };
  return { page: page === "loop" ? "agents" : "project", behind: true };
}

/** What the mark on Project says while main is red, naming the repository when it is not the home one; null while no main is known to be red. */
export function mainRedWords(mains: readonly MainCiView[] | undefined): string | null {
  const red = (mains ?? []).filter(({ state }) => state === "red");
  if (red.length === 0) return null;
  if (red.length > 1) return `main is red in ${red.length} repositories`;
  const { repo } = red[0]!;
  return repo === null ? "main is red" : `main is red in ${repo}`;
}

/** A count as a badge has room for it. The sidebar and the bar both write it so, or they would not agree. */
export const badgeCount = (count: number): string => (count > 99 ? "99+" : String(count));

export type HoldKind = NonNullable<ControlView["hold"]>["kind"];

/** A live loop that asks for an approval: the one state the sidebar animates. */
export const awaitsApproval = (loop: Pick<DashboardLoop, "supervisor">, hold: HoldKind | null): boolean =>
  loop.supervisor === "alive" && hold === "approval";

/**
 * Whether a loop waits on the operator, by what its row in the sidebar shows:
 * an approval, a failed stop or a block. A pause the operator placed is
 * theirs already, and reads as blocked too: so while the hold is not known
 * (`undefined`) a block says nothing yet.
 *
 * Like the "needs you" of the other projects (`needsYouFor`,
 * `dashboard/health.ts`), but for what the row does not show: an approval
 * asked by a loop that is no longer alive, and a second supervisor of a loop.
 */
export function needsOperator(loop: Pick<DashboardLoop, "supervisor" | "loopStatus">, hold: HoldKind | null | undefined): boolean {
  if (awaitsApproval(loop, hold ?? null)) return true;
  if (loop.loopStatus === "failed") return true;
  return loop.loopStatus === "blocked" && hold !== undefined && hold !== "pause";
}

/** A screen this low has room for the field and what is typed, not for a bar too. */
const LOW_SCREEN = 500;

/**
 * Whether a keyboard is over the page, or has taken its room: some phones draw
 * it over the page, others make the page shorter. `tallest` is the highest the
 * window has been at this width. A field alone is no proof, since a tablet's
 * or a laptop's keyboard takes nothing.
 */
export function keyboardOpen({
  typing,
  frame,
  tallest,
  seen,
}: {
  /** A field that brings up the keyboard has focus. */
  typing: boolean;
  frame: number;
  tallest: number;
  seen: { height: number; offsetTop: number; scale: number } | null;
}): boolean {
  if (!typing) return false;
  return frame <= LOW_SCREEN || tallest - frame >= LEAST_KEYBOARD || (seen !== null && keyboardOver(frame, seen) !== null);
}
