/**
 * The demo's pages the simulation does not drive: usage, Jav,
 * settings, labels, the Claude accounts, evals, intake, the plugin doctor and
 * the full reads of a ticket or a pull request.
 * Each is fixed facts laid out beside the clock by its own module
 * (`models-pages.ts`, `settings-pages.ts`, `evals-pages.ts`,
 * `intake-pages.ts`, `doctor.ts`, `full-reads.ts`), and this is the one place that turns a
 * request into a call to one of them: one handler per route-table row, typed
 * by that row (`DemoHandlers`, from `decisions.ts`), so a page that drifts from
 * the live route's contract fails to compile. Each checks the query its route
 * reads as the live route checks it, and answers the status the live route
 * answers when it is wrong. `DEMO_DECISIONS` in `decisions.ts` names each
 * handler as its row's decision, and the router dispatches it. The lineup
 * editor and a loop's chat have their own handlers (`lineup-routes.ts`,
 * `chat.ts`): they take writes, and these pages do not.
 *
 * Reads only, with one POST that reads: `POST /api/doctor` answers a
 * diagnosis, which live is a POST only because it is recorded. Every write on
 * these pages (a repair, a saved setting, a started eval) stays refused with
 * `NotInDemo`.
 *
 * Browser-safe: it imports the page modules and the request helpers, nothing
 * of Node or Bun. It imports `decisions.ts` for types only, since that module
 * imports this one.
 */
import { ControlRouteError, invalid, LOOP_NAME_SHAPE, readBody } from "../command-requests";
import { DOCTOR_ACTIONS } from "../contracts";
import { PROJECTIONS } from "../route-table";
import type { DemoHandlers } from "./decisions";
import { demoDoctor } from "./doctor";
import { demoEvalInbox, demoEvalPatches, demoEvalProposals, demoEvals, demoEvalSet, demoEvalSetCase, demoEvalSuggestions } from "./evals-pages";
import type { DemoPageContext } from "./page-context";
import { demoPull, demoPullDiff, demoTicket } from "./full-reads";
import { demoIntake, demoIntakeMetrics, demoIntakeSession } from "./intake-pages";
import { demoJav, demoUsage } from "./models-pages";
import { parseUsageAsk, usageAnswer } from "../usage-tasks";
import {
  demoAddProgress,
  demoAgentGuide,
  demoClaudeAccounts,
  demoGateRun,
  demoLabels,
  demoSentinel,
  demoRepository,
  demoReviewer,
  demoSettings,
  demoSettingsPrompts,
  demoSettingsSuggestions,
  demoVerifier,
  demoWorktreesCheck,
} from "./settings-pages";

/** A doctor repair or Fix all: the one write on the pages this module answers. */
export const DOCTOR_REPAIR_REFUSED = "A repair would change the project's plugins, and the demo only diagnoses them.";

/** The full reads, on a number the demo has nothing written for: each says why its live read has no match here. */
const TICKET_REFUSED = "A ticket's full view is read from the project's tracker on the machine, and the demo's tickets are simulated.";
const PULL_REFUSED = "A pull request's full view is read from GitHub on the machine, and the demo's pull requests are simulated.";
const PULL_DIFF_REFUSED = "A pull request's patch is read from GitHub on the machine, and the demo's pull requests have no code behind them.";

/** A ticket's or a pull request's number, as the live groups take one. */
const NUMBER = /^[1-9][0-9]{0,8}$/;

/** What a malformed request is answered, in the live routes' words. */
type Refusal = { status: 400 | 404; error: string };

/** A pull request's full read: as the live route, a `repo` the project does not have is a 404. */
function pullRead<T>(context: DemoPageContext, search: URLSearchParams, read: (context: DemoPageContext, number: number) => T | null, reason: string): { body: T } | Refusal {
  const repository = demoRepository(context, search.get("repo"));
  if (repository === null && NUMBER.test(search.get("number") ?? "")) return { status: 404, error: "this project has no such repository" };
  // Another repository can have a pull request of the same number, and it is not this one.
  const isHome = repository?.repo === context.repo;
  return fullRead(context, search, (home, number) => (isHome ? read(home, number) : null), "pull request", reason);
}

/** One full read, by its `number`. */
function fullRead<T>(context: DemoPageContext, search: URLSearchParams, read: (context: DemoPageContext, number: number) => T | null, what: string, reason: string): { body: T } | Refusal {
  const raw = search.get("number") ?? "";
  if (!NUMBER.test(raw)) return { status: 400, error: `number must be a ${what} number` };
  const body = read(context, Number(raw));
  if (body === null) throw new ControlRouteError(501, "NotInDemo", reason);
  return { body };
}

/** A case id as the live `GET /api/evals/set/case` takes one. */
const CASE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;


/** The repository a settings read is about, refused as the live route refuses a name the project does not have (#928). */
function settingsContext(context: DemoPageContext, search: URLSearchParams): DemoPageContext {
  const key = search.get("repo");
  const target = demoRepository(context, key);
  if (target === null) throw new ControlRouteError(404, "UnknownRepository", `this project has no repository '${key}'`);
  return target;
}

/** The page rows' handlers. */
export const DEMO_PAGE_READS = {
  "GET /api/usage": ({ context, search }) => ({ body: usageAnswer(demoUsage(context.page(), context.projectIds()), parseUsageAsk(search)) }),
  "GET /api/jav": ({ context }) => ({ body: demoJav(context.page()) }),
  "GET /api/settings": ({ context, search }) => {
    settingsContext(context.page(), search);
    return { body: demoSettings(context.page(), search.get("repo")) };
  },
  "GET /api/settings/prompts": ({ context, search }) => ({ body: demoSettingsPrompts(settingsContext(context.page(), search)) }),
  "GET /api/settings/suggestions": ({ context, search }) => ({ body: demoSettingsSuggestions(settingsContext(context.page(), search)) }),
  "GET /api/settings/gates/run": ({ context, search }) => ({ body: demoGateRun(settingsContext(context.page(), search)) }),
  "GET /api/settings/worktrees/check": ({ context, search }) => {
    const folder = search.get("folder");
    if (folder === null || folder === "") throw invalid("'folder' is required: the folder to check");
    return { body: demoWorktreesCheck(context.page(), folder) };
  },
  "GET /api/labels": ({ context }) => ({ body: demoLabels(context.page()) }),
  "GET /api/agents/guide": ({ context }) => ({ body: demoAgentGuide(context.page()) }),
  "GET /api/agents/progress": ({ context, search }) => {
    const name = search.get("name");
    if (name === null || name === "") throw invalid("'name' is required: name the agent");
    if (!LOOP_NAME_SHAPE.test(name)) throw invalid(`'name' must be one lowercase word (a-z, then a-z or 0-9); got '${name}'`);
    return { body: demoAddProgress(context.page(), name) };
  },
  "GET /api/agents/verifier": ({ context, search }) => {
    const view = demoVerifier(context.page());
    // `?pending=skip` is the menu's cheap read: it leaves the PR lookup out.
    return { body: search.get("pending") === "skip" ? { ...view, pending: null } : view };
  },
  "GET /api/agents/sentinel": ({ context, search }) => {
    const view = demoSentinel(context.page());
    return { body: search.get("pending") === "skip" ? { ...view, pending: null } : view };
  },
  "GET /api/agents/reviewer": ({ context, search }) => {
    const view = demoReviewer(context.page());
    return { body: search.get("pending") === "skip" ? { ...view, pending: null } : view };
  },
  "GET /api/claude-accounts": ({ context }) => ({ body: demoClaudeAccounts(context.page()) }),
  "GET /api/evals": ({ context }) => ({ body: demoEvals(context.page()) }),
  "GET /api/evals/patches": ({ context }) => ({ body: demoEvalPatches(context.page()) }),
  "GET /api/evals/patch": ({ context, search }) => {
    // As the live route: each of the three names is one path segment, or the request is malformed.
    for (const name of ["run", "case", "arm"]) {
      const value = search.get(name);
      if (value === null || value === "" || value.includes("/")) throw invalid(`'${name}' is required: one path segment`);
    }
    // The relayed route's own projection over the patches view: a diff as text, or its 404.
    const projected = PROJECTIONS["eval-patch"](demoEvalPatches(context.page()), { loop: "", search });
    if (!projected.found) return { status: 404, error: projected.why ?? "no such patch" };
    // A row that answers text: a projection with no content type is still JSON, spelled as `json()` spells it.
    if (projected.contentType === undefined) {
      return {
        body: JSON.stringify(projected.body, null, 2),
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      };
    }
    return { body: String(projected.body), headers: { "content-type": projected.contentType, "cache-control": "no-store" } };
  },
  "GET /api/evals/set": ({ context }) => ({ body: demoEvalSet(context.page()) }),
  "GET /api/evals/set/case": ({ context, search }) => {
    const caseId = search.get("id");
    if (caseId === null || !CASE_ID.test(caseId)) throw invalid("'id' is required: a case id in lowercase kebab-case");
    const detail = demoEvalSetCase(context.page(), caseId);
    // A refusal carries only `error`; the live 404 also says which case, so it is thrown with its message.
    if (detail === null) throw new ControlRouteError(404, "NoCase", `no case '${caseId}' in the test set`);
    return { body: detail };
  },
  "GET /api/evals/suggestions": ({ context }) => ({ body: demoEvalSuggestions(context.page()) }),
  "GET /api/evals/inbox": ({ context }) => ({ body: demoEvalInbox(context.page()) }),
  "GET /api/evals/proposals": ({ context }) => ({ body: demoEvalProposals(context.page()) }),
  "GET /api/intake": ({ context }) => ({ body: demoIntake(context.page()) }),
  "GET /api/intake/metrics": ({ context }) => ({ body: demoIntakeMetrics(context.page()) }),
  "GET /api/intake/session": ({ context }) => ({ body: demoIntakeSession(context.page()) }),
  "GET /api/ticket": ({ context, search }) => fullRead(context.page(), search, demoTicket, "ticket", TICKET_REFUSED),
  "GET /api/pull": ({ context, search }) => pullRead(context.page(), search, demoPull, PULL_REFUSED),
  "GET /api/pull/diff": ({ context, search }) => pullRead(context.page(), search, demoPullDiff, PULL_DIFF_REFUSED),
  "POST /api/doctor": async ({ context }) => {
    const body = await readBody(context.request);
    const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const loop = fields.loop;
    if (typeof loop !== "string" || loop === "") throw invalid("'loop' is required: name the loop whose plugins to diagnose");
    const action = fields.action ?? "diagnose";
    if (typeof action !== "string" || !(DOCTOR_ACTIONS as readonly string[]).includes(action)) {
      throw invalid(`unknown doctor action '${String(action)}'; expected one of ${DOCTOR_ACTIONS.join(", ")}`);
    }
    // A repair or Fix all would have to change the project: refused, as every write on these pages is.
    if (action !== "diagnose") throw new ControlRouteError(501, "NotInDemo", DOCTOR_REPAIR_REFUSED);
    const page = context.page();
    if (!page.roster.some((entry) => entry.name === loop)) return { status: 404, error: `no loop '${loop}'` };
    return { body: demoDoctor(page, loop) };
  },
} satisfies DemoHandlers;
