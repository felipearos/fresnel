/**
 * The demo's pages the simulation does not drive: usage, Jav,
 * settings, labels, the Claude accounts, evals, intake and the plugin doctor.
 * Each is fixed facts laid out beside the clock by its own module
 * (`models-pages.ts`, `settings-pages.ts`, `evals-pages.ts`,
 * `intake-pages.ts`, `doctor.ts`), and this is the one place that turns a
 * request into a call to one of them: the query each route reads, checked as
 * the live route checks it, and the status the live route answers when it is
 * wrong. The lineup editor and a loop's chat are the router's own (`lineup.ts`,
 * `chat.ts`): they take writes, and these pages do not.
 *
 * Reads only, with one POST that reads: `POST /api/doctor` answers a
 * diagnosis, which live is a POST only because it is recorded. Every write on
 * these pages (a repair, a saved setting, a started eval) stays refused with
 * `NotInDemo`.
 *
 * Browser-safe: it imports the page modules and the request helpers, nothing
 * of Node or Bun.
 */
import { ControlRouteError, invalid, json, LOOP_NAME_SHAPE, readBody } from "../command-requests";
import { DOCTOR_ACTIONS } from "../contracts";
import { PROJECTIONS } from "../route-table";
import { demoDoctor } from "./doctor";
import { demoEvalInbox, demoEvalPatches, demoEvalProposals, demoEvals, demoEvalSet, demoEvalSetCase, demoEvalSuggestions } from "./evals-pages";
import { demoIntake, demoIntakeMetrics, demoIntakeSession } from "./intake-pages";
import { demoJav, demoUsage } from "./models-pages";
import type { DemoPageContext } from "./page-context";
import { DOCTOR_REPAIR_REFUSED, refusalReason } from "./refusals";
import {
  demoAddProgress,
  demoAgentGuide,
  demoClaudeAccounts,
  demoGateRun,
  demoLabels,
  demoSentinel,
  demoReviewer,
  demoSettings,
  demoSettingsPrompts,
  demoSettingsSuggestions,
  demoVerifier,
  demoWorktreesCheck,
} from "./settings-pages";

/** The route-table rows this module answers, as `"<METHOD> <path>"` in the table's own spelling. */
export const DEMO_PAGE_ROWS: readonly string[] = [
  "GET /api/usage",
  "GET /api/jav",
  "GET /api/settings",
  "GET /api/settings/prompts",
  "GET /api/settings/suggestions",
  "GET /api/settings/gates/run",
  "GET /api/settings/worktrees/check",
  "GET /api/labels",
  "GET /api/agents/guide",
  "GET /api/agents/progress",
  "GET /api/agents/verifier",
  "GET /api/agents/sentinel",
  "GET /api/agents/reviewer",
  "GET /api/claude-accounts",
  "GET /api/evals",
  "GET /api/evals/patches",
  "GET /api/evals/patch",
  "GET /api/evals/set",
  "GET /api/evals/set/case",
  "GET /api/evals/suggestions",
  "GET /api/evals/inbox",
  "GET /api/evals/proposals",
  "GET /api/intake",
  "GET /api/intake/metrics",
  "GET /api/intake/session",
  "POST /api/doctor",
];

const PAGE_ROWS = new Set(DEMO_PAGE_ROWS);

export interface DemoPageRequest {
  /** `"<METHOD> <path>"`, the row's key. */
  key: string;
  request: Request;
  /** The context at the instant asked for. */
  contextAt: (nowMs: number) => DemoPageContext;
  now: () => number;
  /** Every demo project's id, for the views that span the account; asked for only by the row that needs it. */
  projectIds: () => readonly string[];
}

const refused = (status: number, error: string, message: string): Response => json({ error, message }, status);

/** A case id as the live `GET /api/evals/set/case` takes one. */
const CASE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The page row's answer, or null for a row this module does not serve. */
export async function answerPage(input: DemoPageRequest): Promise<Response | null> {
  if (!PAGE_ROWS.has(input.key)) return null;
  try {
    return await answer(input);
  } catch (error) {
    if (error instanceof ControlRouteError) return refused(error.status, error.name, error.message);
    throw error;
  }
}

async function answer({ key, request, contextAt, now, projectIds }: DemoPageRequest): Promise<Response> {
  const search = new URL(request.url).searchParams;
  const context = contextAt(now());
  switch (key) {
    case "GET /api/usage":
      return json(demoUsage(context, projectIds()));
    case "GET /api/jav":
      return json(demoJav(context));
    case "GET /api/settings":
      return json(demoSettings(context));
    case "GET /api/settings/prompts":
      return json(demoSettingsPrompts(context));
    case "GET /api/settings/suggestions":
      return json(demoSettingsSuggestions(context));
    case "GET /api/settings/gates/run":
      return json(demoGateRun(context));
    case "GET /api/settings/worktrees/check": {
      const folder = search.get("folder");
      if (folder === null || folder === "") throw invalid("'folder' is required: the folder to check");
      return json(demoWorktreesCheck(context, folder));
    }
    case "GET /api/labels":
      return json(demoLabels(context));
    case "GET /api/agents/guide":
      return json(demoAgentGuide(context));
    case "GET /api/agents/progress": {
      const name = search.get("name");
      if (name === null || name === "") throw invalid("'name' is required: name the agent");
      if (!LOOP_NAME_SHAPE.test(name)) throw invalid(`'name' must be one lowercase word (a-z, then a-z or 0-9); got '${name}'`);
      return json(demoAddProgress(context, name));
    }
    case "GET /api/agents/verifier": {
      const view = demoVerifier(context);
      // `?pending=skip` is the menu's cheap read: it leaves the PR lookup out.
      return json(search.get("pending") === "skip" ? { ...view, pending: null } : view);
    }
    case "GET /api/agents/sentinel": {
      const view = demoSentinel(context);
      return json(search.get("pending") === "skip" ? { ...view, pending: null } : view);
    }
    case "GET /api/agents/reviewer": {
      const view = demoReviewer(context);
      return json(search.get("pending") === "skip" ? { ...view, pending: null } : view);
    }
    case "GET /api/claude-accounts":
      return json(demoClaudeAccounts(context));
    case "GET /api/evals":
      return json(demoEvals(context));
    case "GET /api/evals/patches":
      return json(demoEvalPatches(context));
    case "GET /api/evals/patch": {
      // As the live route: each of the three names is one path segment, or the request is malformed.
      for (const name of ["run", "case", "arm"]) {
        const value = search.get(name);
        if (value === null || value === "" || value.includes("/")) throw invalid(`'${name}' is required: one path segment`);
      }
      // The relayed route's own projection over the patches view: a diff as text, or its 404.
      const projected = PROJECTIONS["eval-patch"](demoEvalPatches(context), { loop: "", search });
      if (!projected.found) return json({ error: projected.why ?? "no such patch" }, 404);
      if (projected.contentType === undefined) return json(projected.body);
      return new Response(String(projected.body), { headers: { "content-type": projected.contentType, "cache-control": "no-store" } });
    }
    case "GET /api/evals/set":
      return json(demoEvalSet(context));
    case "GET /api/evals/set/case": {
      const caseId = search.get("id");
      if (caseId === null || !CASE_ID.test(caseId)) throw invalid("'id' is required: a case id in lowercase kebab-case");
      const detail = demoEvalSetCase(context, caseId);
      return detail === null ? refused(404, "NoCase", `no case '${caseId}' in the test set`) : json(detail);
    }
    case "GET /api/evals/suggestions":
      return json(demoEvalSuggestions(context));
    case "GET /api/evals/inbox":
      return json(demoEvalInbox(context));
    case "GET /api/evals/proposals":
      return json(demoEvalProposals(context));
    case "GET /api/intake":
      return json(demoIntake(context));
    case "GET /api/intake/metrics":
      return json(demoIntakeMetrics(context));
    case "GET /api/intake/session":
      return json(demoIntakeSession(context));
    case "POST /api/doctor": {
      const body = await readBody(request);
      const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const loop = fields.loop;
      if (typeof loop !== "string" || loop === "") throw invalid("'loop' is required: name the loop whose plugins to diagnose");
      const action = fields.action ?? "diagnose";
      if (typeof action !== "string" || !(DOCTOR_ACTIONS as readonly string[]).includes(action)) {
        throw invalid(`unknown doctor action '${String(action)}'; expected one of ${DOCTOR_ACTIONS.join(", ")}`);
      }
      // A repair or Fix all would have to change the project: refused, as every write on these pages is.
      if (action !== "diagnose") return json({ error: "NotInDemo", message: DOCTOR_REPAIR_REFUSED }, 501);
      if (!context.roster.some((entry) => entry.name === loop)) return json({ error: `no loop '${loop}'` }, 404);
      return json(demoDoctor(context, loop));
    }
  }
  return json({ error: "NotInDemo", message: refusalReason(key) }, 501);
}
