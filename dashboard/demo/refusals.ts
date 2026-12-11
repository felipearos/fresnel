/**
 * The demo's refusals as a table keyed `"<METHOD> <path>"`, kept for the
 * modules that read it that way. It is not a table of its own: it is read off
 * `DEMO_DECISIONS` in `decisions.ts`, where each refused row's reason is
 * written, so the two cannot disagree.
 *
 * Browser-safe: it imports only `decisions.ts`.
 */
import { DEMO_DECISIONS, isRefusal } from "./decisions";

export { DEMO_REFUSED_FALLBACK, DOCTOR_REPAIR_REFUSED } from "./decisions";

/** One reason per refused row, keyed `"<METHOD> <path>"` in the route table's spelling, derived from the mapping. */
export const DEMO_REFUSED: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(DEMO_DECISIONS).flatMap(([key, decision]) => (isRefusal(decision) ? [[key, decision.refuse]] : [])),
);
