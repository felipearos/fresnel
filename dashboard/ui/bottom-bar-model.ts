/**
 * What the bottom bar of a phone decides (#991): which place is current, what
 * a mark says, when an agent needs the operator and when the keyboard is open.
 */
import type { ControlView, DashboardLoop } from "../contracts";
import { keyboardOver, LEAST_KEYBOARD } from "./detail-sheet-model";

/** The pages of a project the bar opens by itself, in its order. Any other is behind More. */
export const BAR_PAGES = [
  { page: "agents", label: "Agents" },
  { page: "backlog", label: "Backlog" },
  { page: "notifications", label: "Alerts" },
  { page: "ci", label: "CI" },
] as const;

export type BarPage = (typeof BAR_PAGES)[number]["page"];

/** The bar's page for the one on screen; null for a page behind More. */
export const barPageOf = (page: string): BarPage | null => BAR_PAGES.find((entry) => entry.page === page)?.page ?? null;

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
