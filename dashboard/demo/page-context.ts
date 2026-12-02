/**
 * What a demo page's fixed facts are built from: the project the page is about
 * and the instant the request was answered at. The pages the simulation does
 * not drive (usage, the lineup, evals, settings, intake) are laid out beside
 * the clock from this, as `automations.ts` lays out the schedule: every stamp
 * is `nowMs` less an age, so nothing on them ever reads stale.
 *
 * Browser-safe: types only.
 */
import type { LoopRole, TrackerLinkView } from "../contracts";

export interface DemoPageContext {
  /** The project's id, as the rail spells it. */
  id: string;
  /** Its checkout on the demo host. */
  path: string;
  /** `owner/name` on GitHub. */
  repo: string;
  baseBranch: string;
  /** How its tracker spells a ticket. */
  tracker: TrackerLinkView;
  /** The loops on its roster now, in roster order. */
  roster: readonly { name: string; role: LoopRole }[];
  /** Real ms the request is answered at: the only clock a page reads. */
  nowMs: number;
}

/** The project every page shows every state on: the place a visitor goes to see all the examples. */
export const SHOWCASE_ID = "kitchen-sink";

/** A stamp `agoMs` before the request's instant. */
export const agoOf = (context: DemoPageContext, agoMs: number): string => new Date(context.nowMs - agoMs).toISOString();

/**
 * A small whole number that differs from project to project and never changes
 * for one: what lets every project show a different page without a
 * random draw (the demo never calls `Math.random`).
 *
 * The hash mixes poorly into its low bits, so two ids can share a draw at a
 * small modulo whatever the salt: ask for a large prime and reduce that
 * (`variantOf(context, salt, 9973) % 4`) where an even spread matters, as
 * `models-pages.ts` and `evals-pages.ts` do.
 */
export function variantOf(context: DemoPageContext, salt: string, modulo: number): number {
  let hash = 2_166_136_261;
  for (const char of `${context.id}:${salt}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16_777_619) >>> 0;
  return modulo <= 0 ? 0 : hash % modulo;
}
