/**
 * Automations over HTTP, at the top level beside the project list, as registry
 * decisions (#350, #306): an automation belongs to the machine and may reach
 * every registered project.
 *
 *   GET  /api/automations          every automation, recent runs, the timer
 *   POST /api/automations          save one (`AutomationSpecView`; null id creates)
 *   POST /api/automations/remove   {"id"}
 *   POST /api/automations/enabled  {"id", "enabled"}
 *   POST /api/automations/run      {"id"}  run it now, detached
 *
 * A thin handler over the adapter: it checks the body's shape, the lengths the
 * contract caps and the id's spelling, and nothing else. Whether a cron
 * expression parses, a timezone exists or a project is registered is the
 * CLI's to say — it owns the scheduler that reads them — and its refusal is
 * answered 422 with its own sentence. The GET answers 200 with a `problem`,
 * like every view, so the page shows why rather than a bare error. The
 * dispatcher owns the path, the method and the 405. Without the adapter no row
 * here is served.
 */
import {
  AUTOMATION_LOOP_OPS,
  AUTOMATION_NAME_MAX,
  AUTOMATION_PRECHECK_TIMEOUT_MAX,
  AUTOMATION_PROMPT_MAX,
  AUTOMATION_RUNNERS,
  type AutomationActionView,
  type AutomationLoopOpView,
  type AutomationPrecheckView,
  type AutomationSpecView,
} from "./contracts";
import { ControlRouteError, invalid, readBody } from "./command-requests";
import type { AutomationWrite, AutomationsAdapter } from "./automations-adapter";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteAnswer, type RouteRefusal, type RouteWorld } from "./route-table";

export interface AutomationsGroupDeps {
  automations: AutomationsAdapter;
}

type AutomationsRows = Pick<
  RouteWorld<LocalContext>,
  | "GET /api/automations"
  | "POST /api/automations"
  | "POST /api/automations/remove"
  | "POST /api/automations/enabled"
  | "POST /api/automations/run"
>;

/** An id the CLI minted: it reaches argv and a file name, so only slug characters. */
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Loop names as the roster spells them. */
const SAFE_LOOP = /^[a-z][a-z0-9-]{0,39}$/;
const SCHEDULE_MAX = 120;
const TIMEZONE_MAX = 64;
const BRANCH_MAX = 200;
const PRECHECK_MAX = 2_000;
/** A week, as the CLI caps it. */
const GRACE_MAX = 7 * 24 * 60;

const record = (value: unknown, what: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(`${what} must be a JSON object`);
  return value as Record<string, unknown>;
};

function requiredText(fields: Record<string, unknown>, name: string, max: number): string {
  const value = fields[name];
  if (typeof value !== "string" || value.trim() === "") throw invalid(`'${name}' is required`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`'${name}' is ${trimmed.length} characters; keep it under ${max}`);
  return trimmed;
}

function oneLine(value: string, name: string): string {
  if (/[\r\n]/.test(value)) throw invalid(`'${name}' must be one line`);
  return value;
}

function parseAutomationId(body: unknown): string {
  const id = record(body, "the request body").id;
  if (typeof id !== "string" || !SAFE_ID.test(id)) throw invalid("'id' must name an automation");
  return id;
}

function parseAction(value: unknown): AutomationActionView {
  const fields = record(value, "'action'");
  if (fields.kind === "loop") {
    const op = fields.op;
    if (typeof op !== "string" || !(AUTOMATION_LOOP_OPS as readonly string[]).includes(op)) {
      throw invalid(`'action.op' must be one of ${AUTOMATION_LOOP_OPS.join(", ")}`);
    }
    const loops = fields.loops ?? [];
    if (!Array.isArray(loops) || loops.some((loop) => typeof loop !== "string" || !SAFE_LOOP.test(loop))) {
      throw invalid("'action.loops' must be a list of loop names");
    }
    return { kind: "loop", op: op as AutomationLoopOpView, loops: [...new Set(loops as string[])] };
  }
  if (fields.kind === "prompt") {
    const prompt = requiredText(fields, "prompt", AUTOMATION_PROMPT_MAX);
    const runner = fields.runner;
    if (typeof runner !== "string" || !(AUTOMATION_RUNNERS as readonly string[]).includes(runner)) {
      throw invalid(`'action.runner' must be one of ${AUTOMATION_RUNNERS.join(", ")}`);
    }
    let base: string | null = null;
    if (fields.base !== undefined && fields.base !== null && !(typeof fields.base === "string" && fields.base.trim() === "")) {
      base = oneLine(requiredText(fields, "base", BRANCH_MAX), "base");
      if (base.startsWith("-") || /\s/.test(base)) throw invalid("'action.base' must be a branch name");
    }
    if (fields.keepWorkspace !== undefined && typeof fields.keepWorkspace !== "boolean") {
      throw invalid("'action.keepWorkspace' must be true or false");
    }
    return {
      kind: "prompt",
      prompt,
      runner: runner as (typeof AUTOMATION_RUNNERS)[number],
      base,
      keepWorkspace: fields.keepWorkspace === true,
      ...(fields.repo === undefined || fields.repo === null || fields.repo === "" ? {} : { repo: oneLine(requiredText(fields, "repo", BRANCH_MAX), "repo") }),
    };
  }
  throw invalid("'action.kind' must be 'loop' or 'prompt'");
}

function parsePrecheck(value: unknown): AutomationPrecheckView | null {
  if (value === undefined || value === null) return null;
  const fields = record(value, "'precheck'");
  if (typeof fields.command === "string" && fields.command.trim() === "") return null;
  const command = requiredText(fields, "command", PRECHECK_MAX);
  const timeout = fields.timeoutSeconds;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > AUTOMATION_PRECHECK_TIMEOUT_MAX) {
    throw invalid(`'precheck.timeoutSeconds' must be a whole number from 1 to ${AUTOMATION_PRECHECK_TIMEOUT_MAX}`);
  }
  return { command, timeoutSeconds: timeout };
}

/** Narrow `POST /api/automations`'s body to a spec the CLI is handed on stdin. */
function parseAutomationSpec(body: unknown): AutomationSpecView {
  const fields = record(body, "the request body");
  let id: string | null = null;
  if (fields.id !== undefined && fields.id !== null) id = parseAutomationId(fields);
  const name = oneLine(requiredText(fields, "name", AUTOMATION_NAME_MAX), "name");
  let project: string | null = null;
  if (fields.project !== undefined && fields.project !== null) {
    project = oneLine(requiredText(fields, "project", 200), "project");
  }
  const schedule = oneLine(requiredText(fields, "schedule", SCHEDULE_MAX), "schedule");
  const timezone = oneLine(requiredText(fields, "timezone", TIMEZONE_MAX), "timezone");
  const grace = fields.graceMinutes;
  if (typeof grace !== "number" || !Number.isInteger(grace) || grace < 0 || grace > GRACE_MAX) {
    throw invalid(`'graceMinutes' must be a whole number from 0 to ${GRACE_MAX}`);
  }
  if (typeof fields.enabled !== "boolean") throw invalid("'enabled' must be true or false");
  return {
    id,
    name,
    project,
    action: parseAction(fields.action),
    schedule,
    timezone,
    graceMinutes: grace,
    precheck: parsePrecheck(fields.precheck),
    enabled: fields.enabled,
  };
}

/** A parsed boolean field, or a 400. */
function parseEnabled(body: unknown): boolean {
  const enabled = record(body, "the request body").enabled;
  if (typeof enabled !== "boolean") throw invalid("'enabled' must be true or false");
  return enabled;
}

/** A write's answer: what it produced under `field`, the CLI's refusal as a 422, or its fault as a 502. */
function answer<K extends string, T>(field: K, write: AutomationWrite<T>): RouteAnswer<Record<K, T>> | RouteRefusal {
  if (!write.ok) {
    return write.refused
      ? { status: 422, error: "AutomationRefused", message: write.problem }
      : { status: 502, error: "AutomationFailed", message: write.problem };
  }
  return { body: { [field]: write.value } as Record<K, T> };
}

// A malformed body is the refusal it names; anything else propagates to the
// server's own error mapping, so a fault still surfaces as a 500.
function refused(error: unknown): RouteRefusal {
  if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
  throw error;
}

/** Each POST reads its body, checks it, and answers the adapter's write. */
const writing = <Body>(
  request: Request,
  work: (body: unknown) => Promise<RouteAnswer<Body> | RouteRefusal>,
): Promise<RouteAnswer<Body> | RouteRefusal> => readBody(request).then(work).catch(refused);

export function automationsGroup(deps: AutomationsGroupDeps | undefined): AutomationsRows {
  if (deps === undefined) {
    return {
      "GET /api/automations": NOT_SERVED,
      "POST /api/automations": NOT_SERVED,
      "POST /api/automations/remove": NOT_SERVED,
      "POST /api/automations/enabled": NOT_SERVED,
      "POST /api/automations/run": NOT_SERVED,
    };
  }
  const { automations } = deps;
  return {
    "GET /api/automations": async () => ({ body: await automations.list() }),
    "POST /api/automations": ({ context }) =>
      writing(context.request, async (body) => answer("automation", await automations.save(parseAutomationSpec(body)))),
    "POST /api/automations/remove": ({ context }) =>
      writing(context.request, async (body) => answer("removed", await automations.remove(parseAutomationId(body)))),
    "POST /api/automations/enabled": ({ context }) =>
      writing(context.request, async (body) => {
        const id = parseAutomationId(body);
        return answer("automation", await automations.setEnabled(id, parseEnabled(body)));
      }),
    "POST /api/automations/run": ({ context }) =>
      writing(context.request, async (body) => answer("run", await automations.runNow(parseAutomationId(body)))),
  };
}
