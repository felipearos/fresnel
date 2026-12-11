/**
 * A project's sleep, answered by the registry (#351): `GET /api/sleep` reads
 * it, `POST /api/sleep` sets it.
 *
 *   {"asleep": true, "why"?: "<text>", "until"?: "<ISO>"}
 *                                        put every loop of the project to sleep,
 *                                        until woken or until the wake time
 *   {"asleep": false}                    wake them
 *
 * `until` is an instant with an explicit `Z` or offset, after now: the browser
 * converts the operator's wall time to UTC, so a bare local time here would be
 * read in the server's zone rather than the one the operator meant. It is
 * passed on as `toISOString()`.
 *
 * Both answer the `ProjectSleepView` the harness printed afterwards. Sleeping
 * is soft: the CLI writes one marker each loop reads at its iteration
 * boundary, so a loop mid-iteration finishes it first. Both verbs are
 * idempotent in the CLI, so a double click is harmless.
 *
 * A thin handler over the adapter: it validates the body's shape and nothing
 * else. A CLI that failed is a view with a `problem`, answered 200 like any
 * other view, so the page shows why rather than a bare error. The dispatcher
 * owns the path and the 405; a malformed body is the `ControlRouteError`
 * refusal it names. Without an adapter the rows are not served, so the server
 * answers its generic 404.
 */
import type { LocalContext } from "./local-world";
import { PROJECT_SLEEP_WHY_MAX } from "./contracts";
import { ControlRouteError, invalid, optionalText, readBody } from "./command-requests";
import type { ProjectSleepAdapter } from "./project-sleep-adapter";
import { NOT_SERVED, type RouteWorld } from "./route-table";
import { parseWakeTime } from "./ui/wake-time";

type ProjectSleepRows = Pick<RouteWorld<LocalContext>, "GET /api/sleep" | "POST /api/sleep">;

export type ProjectSleepRequest = { asleep: true; why: string | null; until: string | null } | { asleep: false };

/** An instant's explicit zone: `Z` or `±HH:MM` at the end. */
const EXPLICIT_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/;

/** The body's wake time as `toISOString()`, null when absent; anything but a future instant is a 400. */
function parseUntil(fields: Record<string, unknown>, now: Date): string | null {
  if (fields.until === undefined || fields.until === null) return null;
  if (typeof fields.until !== "string") throw invalid("'until' must be an ISO date-time string");
  const until = fields.until.trim();
  if (!EXPLICIT_OFFSET.test(until)) throw invalid(`'until' must end in Z or a UTC offset: "${until.slice(0, 60)}"`);
  const parsed = parseWakeTime(until, "UTC", now);
  if (!parsed.ok) throw invalid(`'until' ${parsed.error}`);
  return parsed.until.toISOString();
}

export function parseProjectSleepRequest(body: unknown, now: Date = new Date()): ProjectSleepRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("the request body must be a JSON object");
  const fields = body as Record<string, unknown>;
  if (typeof fields.asleep !== "boolean") throw invalid("'asleep' is required: true to sleep the project, false to wake it");
  const why = optionalText(fields, "why");
  if (!fields.asleep) {
    if (why !== null) throw invalid("'why' applies only when putting the project to sleep");
    if (fields.until !== undefined && fields.until !== null) {
      throw invalid("'until' applies only when putting the project to sleep");
    }
    return { asleep: false };
  }
  if (why !== null && why.length > PROJECT_SLEEP_WHY_MAX) {
    throw invalid(`'why' is ${why.length} characters; keep it under ${PROJECT_SLEEP_WHY_MAX}`);
  }
  // One line: the marker's reason is shown in a single-line banner.
  if (why !== null && /[\r\n]/.test(why)) throw invalid("'why' must be one line");
  return { asleep: true, why, until: parseUntil(fields, now) };
}

export function projectSleepGroup(sleep: ProjectSleepAdapter | undefined): ProjectSleepRows {
  if (sleep === undefined) return { "GET /api/sleep": NOT_SERVED, "POST /api/sleep": NOT_SERVED };
  return {
    "GET /api/sleep": async () => ({ body: await sleep.status() }),
    "POST /api/sleep": async ({ context }) => {
      try {
        const parsed = parseProjectSleepRequest(await readBody(context.request));
        return { body: parsed.asleep ? await sleep.sleep(parsed.why, parsed.until) : await sleep.wake() };
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
    },
  };
}
