/**
 * The Evals tab's writes over HTTP (#801). Its eight reads — `GET /api/evals`,
 * `/api/evals/patches`, `/api/evals/patch`, `/api/evals/set`,
 * `/api/evals/set/case`, `/api/evals/suggestions`, `/api/evals/inbox` and
 * `/api/evals/proposals` — are served through the route registry by the evals
 * feature group, `evals-group.ts` (#368); this module answers the writes:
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
 * A thin route over the adapter: it judges the body's shape and nothing else.
 * Whether a plan would run, or a PR makes a case, is the harness's answer,
 * returned as a refusal.
 */
import type { EvalImproveResult, EvalOpenPrResult, EvalInboxWriteResult, EvalSetWriteResult, EvalStartResult, EvalStopResult } from "./contracts";
import {
  ControlRouteError, json, parseEvalImprovePropose, parseEvalInboxAdd, parseEvalInboxEntry, parseEvalProposalOpenPr, parseEvalSetAdd, parseEvalSetCalibrate, parseEvalSetCheck, parseEvalSetEdit, parseEvalSetKeep, parseEvalSetRetire, parseEvalStart, parseEvalStop, readBody,
} from "./command-requests";
import type { EvalsAdapter } from "./evals-adapter";

export const EVALS_START_PATH = "/api/evals/start";
export const EVALS_STOP_PATH = "/api/evals/stop";
export const EVALS_SET_ADD_PATH = "/api/evals/set/add";
export const EVALS_SET_EDIT_PATH = "/api/evals/set/edit";
export const EVALS_SET_RETIRE_PATH = "/api/evals/set/retire";
export const EVALS_SET_KEEP_PATH = "/api/evals/set/keep";
export const EVALS_SET_CHECK_PATH = "/api/evals/set/check";
export const EVALS_SET_CALIBRATE_PATH = "/api/evals/set/calibrate";
export const EVALS_INBOX_ADD_PATH = "/api/evals/inbox/add";
export const EVALS_INBOX_START_PATH = "/api/evals/inbox/start";
export const EVALS_INBOX_DISMISS_PATH = "/api/evals/inbox/dismiss";
export const EVALS_IMPROVE_PROPOSE_PATH = "/api/evals/improve/propose";
export const EVALS_PROPOSAL_OPEN_PR_PATH = "/api/evals/proposals/open-pr";

/** The response for an evals write path, or null when the path is not one (a read included). */
export async function handleEvalsRoute(request: Request, pathname: string, evals: EvalsAdapter): Promise<Response | null> {
  const paths: Record<string, string> = {
    [EVALS_START_PATH]: "POST", [EVALS_STOP_PATH]: "POST",
    [EVALS_SET_ADD_PATH]: "POST", [EVALS_SET_EDIT_PATH]: "POST", [EVALS_SET_RETIRE_PATH]: "POST",
    [EVALS_SET_CHECK_PATH]: "POST", [EVALS_SET_KEEP_PATH]: "POST", [EVALS_SET_CALIBRATE_PATH]: "POST",
    [EVALS_INBOX_ADD_PATH]: "POST", [EVALS_INBOX_START_PATH]: "POST", [EVALS_INBOX_DISMISS_PATH]: "POST",
    [EVALS_PROPOSAL_OPEN_PR_PATH]: "POST",
    [EVALS_IMPROVE_PROPOSE_PATH]: "POST",
  };
  const method = paths[pathname];
  if (method === undefined) return null;
  if (request.method !== method) return new Response("method not allowed", { status: 405, headers: { allow: method } });
  try {
    const body = await readBody(request);
    if (pathname === EVALS_SET_ADD_PATH) return json((await evals.setAdd(parseEvalSetAdd(body))) satisfies EvalSetWriteResult);
    if (pathname === EVALS_SET_EDIT_PATH) return json((await evals.setEdit(parseEvalSetEdit(body))) satisfies EvalSetWriteResult);
    if (pathname === EVALS_SET_RETIRE_PATH) return json((await evals.setRetire(parseEvalSetRetire(body).case)) satisfies EvalSetWriteResult);
    if (pathname === EVALS_SET_KEEP_PATH) return json((await evals.setKeep(parseEvalSetKeep(body).case)) satisfies EvalSetWriteResult);
    if (pathname === EVALS_SET_CHECK_PATH) return json((await evals.setCheck(parseEvalSetCheck(body))) satisfies EvalSetWriteResult);
    if (pathname === EVALS_SET_CALIBRATE_PATH) return json((await evals.setCalibrate(parseEvalSetCalibrate(body))) satisfies EvalSetWriteResult);
    if (pathname === EVALS_INBOX_ADD_PATH) return json((await evals.inboxAdd(parseEvalInboxAdd(body))) satisfies EvalInboxWriteResult);
    if (pathname === EVALS_INBOX_START_PATH) return json((await evals.inboxStart(parseEvalInboxEntry(body).entry)) satisfies EvalInboxWriteResult);
    if (pathname === EVALS_INBOX_DISMISS_PATH) return json((await evals.inboxDismiss(parseEvalInboxEntry(body).entry)) satisfies EvalInboxWriteResult);
    if (pathname === EVALS_IMPROVE_PROPOSE_PATH) return json((await evals.improvePropose(parseEvalImprovePropose(body))) satisfies EvalImproveResult);
    if (pathname === EVALS_PROPOSAL_OPEN_PR_PATH) return json((await evals.openProposalPr(parseEvalProposalOpenPr(body))) satisfies EvalOpenPrResult);
    if (pathname === EVALS_START_PATH) return json((await evals.start(parseEvalStart(body).plan)) satisfies EvalStartResult);
    return json((await evals.stop(parseEvalStop(body).run)) satisfies EvalStopResult);
  } catch (error) {
    if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
    throw error;
  }
}
