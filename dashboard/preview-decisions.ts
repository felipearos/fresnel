/**
 * The design preview's decision for every row of the route registry (#302).
 *
 * The preview is an adapter of the registry: it says, row by row, how it
 * answers, and the compiler holds it to saying so for every row. A decision is
 * one of three:
 *
 * - **Canned**: a handler over the preview's in-memory world, typed by its row
 *   (`RouteHandler`), so a body of another shape fails to compile.
 * - **Composed** (`COMPOSED`): the request is forwarded to the real local
 *   server, composed over the preview's canned dependencies, so the page sees
 *   what the server derives from the canned snapshot.
 * - **Not previewed** (`notPreviewed(reason)`): the preview has no answer, and
 *   says why. It answers the `{ error: "not found" }` 404 it always has.
 *
 * `previewWorld` turns the decisions into the `RouteWorld` the dispatcher
 * reads: a composed row becomes a handler that forwards, a not-previewed row
 * one that refuses with the 404. A not-previewed row is deliberately not `NOT_SERVED`: the dispatcher drops those before it
 * matches, so a path with one served method would answer its other, listed
 * method a 405 instead of the 404, and an unserved path would lose its row.
 * A method the table lists for no row of a path answers the dispatcher's 405,
 * as production's registry does; the page sends none.
 *
 * It may import only `./route-table`.
 */
import type { RouteHandler, RouteId, RouteRaw, RouteRefusal, RouteRequest, RouteWorld } from "./route-table";

/** The decision to forward a row to the composed local server. */
export const COMPOSED = "composed";

/** The decision to leave a row unanswered (the 404), with the reason why. */
export interface NotPreviewed {
  readonly notPreviewed: string;
}

export const notPreviewed = (reason: string): NotPreviewed => ({ notPreviewed: reason });

export type PreviewDecision<Id extends RouteId, C> = RouteHandler<Id, C> | typeof COMPOSED | NotPreviewed;

/** Every row's decision: each identity is a required key, so a row left out fails to compile. */
export type PreviewDecisions<C> = { readonly [Id in RouteId]: PreviewDecision<Id, C> };

export type PreviewDecisionKind = "canned" | "composed" | "not-previewed";

/** Which of the three a row's decision is, for a test or a listing that walks every row. */
export function decisionKind<C>(decision: PreviewDecisions<C>[RouteId]): PreviewDecisionKind {
  if (decision === COMPOSED) return "composed";
  if (typeof decision === "function") return "canned";
  return "not-previewed";
}

/** The world the dispatcher reads: canned handlers answer, composed rows go through `forward`, every other row is the 404. */
export function previewWorld<C>(decisions: PreviewDecisions<C>, forward: (context: C) => Promise<Response>): RouteWorld<C> {
  const composed = async ({ context }: RouteRequest<C>): Promise<RouteRaw> => ({ raw: await forward(context) });
  const missing = (): RouteRefusal => ({ status: 404, error: "not found" });
  // Built at runtime, so the key check is the decisions' own: a row they lack
  // cannot get here without failing their type first.
  const world: Record<string, unknown> = {};
  for (const [id, decision] of Object.entries(decisions)) {
    world[id] = typeof decision === "function" ? decision : decision === COMPOSED ? composed : missing;
  }
  return world as RouteWorld<C>;
}
