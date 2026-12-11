/**
 * The Evals tab as registry decisions (#350, #368, #369). With an adapter,
 * every row is a handler. The eight reads answer the adapter's view; the patch
 * and case reads first judge their query (a 400 refusal unless each value is
 * one path segment, or a case id) and answer a 404 refusal for a patch or case
 * the host does not have. The thirteen writes read the body, judge its shape
 * with the row's own parser and answer what the adapter returned:
 *
 *   POST /api/evals/start        {"plan": {...}}  start a run (relayed)
 *   POST /api/evals/stop         {"run": "<id>"}  stop one, resumable (relayed)
 *   POST /api/evals/set/add      {"repo", "prs", "reason", "tags"?, "notes"?}  add a case (relayed)
 *   POST /api/evals/set/edit     {"case", "tags"?, "notes"?}  edit a case's curation (relayed)
 *   POST /api/evals/set/retire   {"case"}  retire a case (relayed)
 *   POST /api/evals/set/keep     {"case"}  keep a saturated case, restarting its saturation window (relayed; #860)
 *   POST /api/evals/set/check    {"case", "test" | "command"}  attach a check, verified on base and reference (relayed; #857)
 *   POST /api/evals/set/calibrate {"case", "arms", "axis", "preferred", "reason"}  record which of two arms was better on an axis (relayed; #876)
 *   POST /api/evals/inbox/add    {"plan", "reason"?}  recommend a plan into the inbox (relayed)
 *   POST /api/evals/inbox/start  {"entry"}  start an entry's plan, removing it once started (relayed)
 *   POST /api/evals/inbox/dismiss {"entry"}  drop an entry unrun (relayed)
 *   POST /api/evals/improve/propose {"run", "goal"}  start the improver on a finished run, detached; its proposal lands in the inbox (relayed; #873)
 *   POST /api/evals/proposals/open-pr {"proposal"}  open the PR a passed proposal stands for, or answer the one open (relayed; #875)
 *
 * A write judges the body's shape and nothing else: whether a plan would run,
 * or a PR makes a case, is the harness's answer, returned as the view. A
 * `ControlRouteError` (bad JSON, a malformed body, a refused read) answers as
 * its own refusal. The dispatcher owns the paths and the 405. Without an
 * adapter no row is served, so the server answers its generic 404.
 */
import {
  ControlRouteError, EVAL_CASE_ID_SHAPE, invalid, parseEvalImprovePropose, parseEvalInboxAdd, parseEvalInboxEntry, parseEvalProposalOpenPr, parseEvalSetAdd, parseEvalSetCalibrate, parseEvalSetCheck, parseEvalSetEdit, parseEvalSetKeep, parseEvalSetRetire, parseEvalStart, parseEvalStop, readBody,
} from "./command-requests";
import type { EvalsAdapter } from "./evals-adapter";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteRefusal, type RouteRequest, type RouteWorld } from "./route-table";

type EvalsRowId =
  | "GET /api/evals"
  | "GET /api/evals/patches"
  | "GET /api/evals/patch"
  | "GET /api/evals/set"
  | "GET /api/evals/set/case"
  | "GET /api/evals/suggestions"
  | "GET /api/evals/inbox"
  | "GET /api/evals/proposals"
  | "POST /api/evals/start"
  | "POST /api/evals/stop"
  | "POST /api/evals/set/add"
  | "POST /api/evals/set/edit"
  | "POST /api/evals/set/retire"
  | "POST /api/evals/set/check"
  | "POST /api/evals/set/keep"
  | "POST /api/evals/inbox/add"
  | "POST /api/evals/inbox/start"
  | "POST /api/evals/inbox/dismiss"
  | "POST /api/evals/improve/propose"
  | "POST /api/evals/set/calibrate"
  | "POST /api/evals/proposals/open-pr";

type EvalsRows = Pick<RouteWorld<LocalContext>, EvalsRowId>;

const SEGMENT = /^[\w.-]+$/;

// A client error the route judged, or one an adapter call threw, answers as
// its own refusal (the name, message and status it carries); anything else is
// the server's 500.
const refusing =
  <A>(handler: (request: RouteRequest<LocalContext>) => Promise<A>) =>
  async (request: RouteRequest<LocalContext>): Promise<A | RouteRefusal> => {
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
      "GET /api/evals": NOT_SERVED,
      "GET /api/evals/patches": NOT_SERVED,
      "GET /api/evals/patch": NOT_SERVED,
      "GET /api/evals/set": NOT_SERVED,
      "GET /api/evals/set/case": NOT_SERVED,
      "GET /api/evals/suggestions": NOT_SERVED,
      "GET /api/evals/inbox": NOT_SERVED,
      "GET /api/evals/proposals": NOT_SERVED,
      "POST /api/evals/start": NOT_SERVED,
      "POST /api/evals/stop": NOT_SERVED,
      "POST /api/evals/set/add": NOT_SERVED,
      "POST /api/evals/set/edit": NOT_SERVED,
      "POST /api/evals/set/retire": NOT_SERVED,
      "POST /api/evals/set/check": NOT_SERVED,
      "POST /api/evals/set/keep": NOT_SERVED,
      "POST /api/evals/inbox/add": NOT_SERVED,
      "POST /api/evals/inbox/start": NOT_SERVED,
      "POST /api/evals/inbox/dismiss": NOT_SERVED,
      "POST /api/evals/improve/propose": NOT_SERVED,
      "POST /api/evals/set/calibrate": NOT_SERVED,
      "POST /api/evals/proposals/open-pr": NOT_SERVED,
    };
  }
  // Each write parses with the named parser its row's relay uses: these are
  // the very function objects `COMMAND_PARSERS` holds for the row's command,
  // so the local page and the remote relay judge a body alike (#369). The
  // named imports keep each parser's own return type.
  const body = (request: RouteRequest<LocalContext>): Promise<unknown> => readBody(request.context.request);
  return {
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
    "POST /api/evals/start": refusing(async (request) => ({ body: await evals.start(parseEvalStart(await body(request)).plan) })),
    "POST /api/evals/stop": refusing(async (request) => ({ body: await evals.stop(parseEvalStop(await body(request)).run) })),
    "POST /api/evals/set/add": refusing(async (request) => ({ body: await evals.setAdd(parseEvalSetAdd(await body(request))) })),
    "POST /api/evals/set/edit": refusing(async (request) => ({ body: await evals.setEdit(parseEvalSetEdit(await body(request))) })),
    "POST /api/evals/set/retire": refusing(async (request) => ({ body: await evals.setRetire(parseEvalSetRetire(await body(request)).case) })),
    "POST /api/evals/set/check": refusing(async (request) => ({ body: await evals.setCheck(parseEvalSetCheck(await body(request))) })),
    "POST /api/evals/set/keep": refusing(async (request) => ({ body: await evals.setKeep(parseEvalSetKeep(await body(request)).case) })),
    "POST /api/evals/set/calibrate": refusing(async (request) => ({ body: await evals.setCalibrate(parseEvalSetCalibrate(await body(request))) })),
    "POST /api/evals/inbox/add": refusing(async (request) => ({ body: await evals.inboxAdd(parseEvalInboxAdd(await body(request))) })),
    "POST /api/evals/inbox/start": refusing(async (request) => ({ body: await evals.inboxStart(parseEvalInboxEntry(await body(request)).entry) })),
    "POST /api/evals/inbox/dismiss": refusing(async (request) => ({ body: await evals.inboxDismiss(parseEvalInboxEntry(await body(request)).entry) })),
    "POST /api/evals/improve/propose": refusing(async (request) => ({ body: await evals.improvePropose(parseEvalImprovePropose(await body(request))) })),
    "POST /api/evals/proposals/open-pr": refusing(async (request) => ({ body: await evals.openProposalPr(parseEvalProposalOpenPr(await body(request))) })),
  };
}
