/**
 * The Evals tab as registry decisions (#350, #368). With an adapter, the eight
 * reads are handlers: each answers the adapter's view, and the patch and case
 * reads first judge their query (a 400 refusal unless each value is one path
 * segment, or a case id) and answer a 404 refusal for a patch or case the host
 * does not have. A `ControlRouteError` a read throws answers as its own
 * refusal, as the chain's `handleEvalsRoute` does. The thirteen writes still
 * fall through to that chain until their own ticket moves them. Without an
 * adapter every row falls through, and the chain then answers none of them.
 */
import { ControlRouteError, EVAL_CASE_ID_SHAPE, invalid } from "./command-requests";
import type { EvalsAdapter } from "./evals-adapter";
import { FALL_THROUGH, type RouteRefusal, type RouteRequest, type RouteWorld } from "./route-table";

type EvalsReadRows =
  | "GET /api/evals"
  | "GET /api/evals/patches"
  | "GET /api/evals/patch"
  | "GET /api/evals/set"
  | "GET /api/evals/set/case"
  | "GET /api/evals/suggestions"
  | "GET /api/evals/inbox"
  | "GET /api/evals/proposals";

const WRITES = {
  "POST /api/evals/start": FALL_THROUGH,
  "POST /api/evals/stop": FALL_THROUGH,
  "POST /api/evals/set/add": FALL_THROUGH,
  "POST /api/evals/set/edit": FALL_THROUGH,
  "POST /api/evals/set/retire": FALL_THROUGH,
  "POST /api/evals/set/check": FALL_THROUGH,
  "POST /api/evals/set/keep": FALL_THROUGH,
  "POST /api/evals/inbox/add": FALL_THROUGH,
  "POST /api/evals/inbox/start": FALL_THROUGH,
  "POST /api/evals/inbox/dismiss": FALL_THROUGH,
  "POST /api/evals/improve/propose": FALL_THROUGH,
  "POST /api/evals/set/calibrate": FALL_THROUGH,
  "POST /api/evals/proposals/open-pr": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;

type EvalsRows = Pick<RouteWorld, EvalsReadRows | keyof typeof WRITES>;

const SEGMENT = /^[\w.-]+$/;

// The chain's `catch`: a client error the route judged, or one an adapter
// read threw, answers as its own refusal; anything else is the server's 500.
const refusing =
  <A>(handler: (request: RouteRequest<unknown>) => Promise<A>) =>
  async (request: RouteRequest<unknown>): Promise<A | RouteRefusal> => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
      throw error;
    }
  };

export function evalsGroup(evals: EvalsAdapter | undefined): EvalsRows {
  if (evals === undefined) {
    return {
      ...WRITES,
      "GET /api/evals": FALL_THROUGH,
      "GET /api/evals/patches": FALL_THROUGH,
      "GET /api/evals/patch": FALL_THROUGH,
      "GET /api/evals/set": FALL_THROUGH,
      "GET /api/evals/set/case": FALL_THROUGH,
      "GET /api/evals/suggestions": FALL_THROUGH,
      "GET /api/evals/inbox": FALL_THROUGH,
      "GET /api/evals/proposals": FALL_THROUGH,
    };
  }
  return {
    ...WRITES,
    "GET /api/evals": refusing(async () => ({ body: await evals.runs() })),
    "GET /api/evals/patches": refusing(async () => ({ body: await evals.patches() })),
    "GET /api/evals/patch": refusing(async ({ search }) => {
      const [run, ticket, arm] = ["run", "case", "arm"].map((name) => search.get(name) ?? "") as [string, string, string];
      for (const [name, value] of [["run", run], ["case", ticket], ["arm", arm]] as const) {
        if (!SEGMENT.test(value) || value.startsWith(".")) throw invalid(`'${name}' is required: one path segment`);
      }
      const patch = await evals.patch(run, ticket, arm);
      if (!patch.ok) return { status: 404, error: "NoPatch", message: patch.why };
      return { headers: { "content-type": "text/x-diff; charset=utf-8", "cache-control": "no-store" }, body: patch.text };
    }),
    "GET /api/evals/set": refusing(async () => ({ body: await evals.set() })),
    "GET /api/evals/set/case": refusing(async ({ search }) => {
      const id = search.get("id") ?? "";
      if (!EVAL_CASE_ID_SHAPE.test(id)) throw invalid("'id' is required: a case id in lowercase kebab-case");
      const found = await evals.setCase(id);
      if (!found.ok) return { status: 404, error: "NoCase", message: found.why };
      return { body: found.case };
    }),
    "GET /api/evals/suggestions": refusing(async () => ({ body: await evals.suggestions() })),
    "GET /api/evals/inbox": refusing(async () => ({ body: await evals.inbox() })),
    "GET /api/evals/proposals": refusing(async () => ({ body: await evals.proposals() })),
  };
}
