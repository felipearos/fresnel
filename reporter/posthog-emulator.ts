/**
 * A PostHog API emulator over a `ReporterSeed` (#163), so the PostHog
 * reporter runs the shared contract with no network. It answers the
 * endpoints the adapter reads in PostHog's shapes, as recorded from its docs:
 * the project, the `@current` personal API key, and the query API's
 * `ErrorTrackingQuery` (window aggregations, limit/offset, `hasMore`) and
 * `HogQLQuery` (rows of `[properties JSON, timestamp]`). Any host is served
 * as project 4242; any other path is a 404, as PostHog answers one.
 */
import type { ReporterSeed, SeedIssue } from "./fake";
import type { Fetch } from "./types";

export const EMULATOR_POSTHOG_PROJECT = "4242";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const notFound = (): Response => json({ type: "invalid_request", code: "not_found", detail: "Not found." }, 404);
const badRequest = (detail: string): Response =>
  json({ type: "validation_error", code: "invalid_input", detail }, 400);

/** The seed's statuses as PostHog names them: "muted" is PostHog's suppressed. */
const STATUS: Record<SeedIssue["status"], string> = {
  unresolved: "active",
  resolved: "resolved",
  ignored: "archived",
  muted: "suppressed",
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** The environment an `ErrorTrackingQuery`'s filter group asks for, or null for none. */
function environmentOf(query: Record<string, unknown>): string | null {
  const groups = record(query.filterGroup).values;
  for (const group of Array.isArray(groups) ? groups : []) {
    const filters = record(group).values;
    for (const filter of (Array.isArray(filters) ? filters : []).map(record)) {
      if (filter.key === "environment" && Array.isArray(filter.value)) return String(filter.value[0]);
    }
  }
  return null;
}

/** An issue's events match an environment filter only when the issue's events carry that environment. */
const inEnvironment = (issue: SeedIssue, environment: string | null): boolean =>
  environment === null || issue.environment === undefined || issue.environment === null || issue.environment === environment;

function errorTracking(seed: ReporterSeed, query: Record<string, unknown>): Response {
  const range = record(query.dateRange);
  const start = Date.parse(String(range.date_from));
  const end = Date.parse(String(range.date_to));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return badRequest("dateRange needs date_from and date_to");
  const limit = typeof query.limit === "number" ? query.limit : 100;
  const offset = typeof query.offset === "number" ? query.offset : 0;
  const environment = environmentOf(query);

  const rows = seed.issues
    .filter((issue) => inEnvironment(issue, environment))
    .map((issue) => ({
      issue,
      inside: issue.events.filter((event) => {
        const at = Date.parse(event.at);
        return at >= start && at <= end;
      }),
    }))
    .filter(({ inside }) => inside.length > 0)
    .sort((a, b) => Date.parse(b.issue.lastSeen) - Date.parse(a.issue.lastSeen))
    .map(({ issue, inside }) => ({
      id: issue.id,
      status: STATUS[issue.status],
      name: issue.title,
      description: issue.culprit,
      first_seen: issue.firstSeen,
      last_seen: issue.lastSeen,
      assignee: null,
      external_issues: [],
      library: "web",
      aggregations: {
        occurrences: inside.length,
        sessions: inside.length,
        users: new Set(inside.flatMap((event) => (event.user === null ? [] : [event.user]))).size,
        volumeRange: [],
      },
    }));

  return json({
    results: rows.slice(offset, offset + limit),
    hasMore: offset + limit < rows.length,
    limit,
    offset,
    columns: ["id", "status", "name", "description", "first_seen", "last_seen", "aggregations"],
  });
}

/** An issue's latest `$exception` event properties, as PostHog's SDKs capture them. */
function exceptionProperties(issue: SeedIssue): Record<string, unknown> {
  const tags = issue.tags ?? {};
  return {
    $exception_issue_id: issue.id,
    $exception_list: [
      {
        type: "Error",
        value: issue.title,
        mechanism: { type: "onerror", handled: false, synthetic: false },
        stacktrace: {
          type: "resolved",
          frames: (issue.frames ?? []).map((frame) => ({
            platform: "web:javascript",
            filename: frame.file,
            function: frame.function,
            lineno: frame.line,
            colno: frame.line === null ? null : 7,
            in_app: frame.inApp,
            resolved: true,
          })),
        },
      },
    ],
    $lib: "web",
    // The SDK's own version, on every event: an adapter reading it as the release fails the contract.
    $lib_version: "1.200.0",
    ...(issue.release === undefined || issue.release === null ? {} : { release: issue.release }),
    ...(issue.environment === undefined || issue.environment === null ? {} : { environment: issue.environment }),
    ...(tags.browser === undefined ? {} : { $browser: tags.browser }),
    ...(tags.os === undefined ? {} : { $os: tags.os }),
    ...(tags.url === undefined ? {} : { $current_url: tags.url }),
  };
}

function latestException(seed: ReporterSeed, query: Record<string, unknown>): Response {
  const values = record(query.values);
  if (typeof query.query !== "string" || !/\$exception/.test(query.query)) return badRequest("unsupported HogQL");
  const environment = typeof values.environment === "string" ? values.environment : null;
  const issue = seed.issues.find((candidate) => candidate.id === values.issue_id);
  // An unknown id, or one with no event in the environment asked for, selects no rows.
  const rows =
    issue === undefined || !inEnvironment(issue, environment)
      ? []
      : [[JSON.stringify(exceptionProperties(issue)), issue.lastSeen]];
  return json({ results: rows, columns: ["properties", "timestamp"], types: [], hasMore: false });
}

/** A `Fetch` that answers like PostHog for project 4242, from the seed. `seen` collects every URL requested. */
export function posthogEmulator(seed: ReporterSeed, seen: string[] = []): Fetch {
  return async (raw, init) => {
    seen.push(raw);
    if (seed.outage !== undefined) return json({ detail: seed.outage }, 503);
    const auth = new Headers(init.headers).get("authorization") ?? "";
    if (!/^Bearer \S+$/.test(auth) || !seed.access.tokenValid) {
      return json({ type: "authentication_error", code: "invalid_api_key", detail: "Invalid API key." }, 401);
    }
    const path = new URL(raw).pathname;
    if (path === "/api/personal_api_keys/@current/") {
      return json({ id: "key-1", label: "loop", scopes: seed.access.scopes, scoped_teams: null });
    }
    if (path === `/api/projects/${EMULATOR_POSTHOG_PROJECT}/`) {
      if (!seed.access.projectVisible) return notFound();
      return json({ id: Number(EMULATOR_POSTHOG_PROJECT), name: "web", organization: "org-1" });
    }
    if (path === `/api/projects/${EMULATOR_POSTHOG_PROJECT}/query/`) {
      if (!seed.access.projectVisible) return notFound();
      if (init.method !== "POST") return json({ detail: 'Method "GET" not allowed.' }, 405);
      let query: Record<string, unknown>;
      try {
        query = record(record(JSON.parse(String(init.body))).query);
      } catch {
        return badRequest("body is not JSON");
      }
      if (query.kind === "ErrorTrackingQuery") return errorTracking(seed, query);
      if (query.kind === "HogQLQuery") return latestException(seed, query);
      return badRequest(`unsupported query kind ${JSON.stringify(query.kind)}`);
    }
    return notFound();
  };
}
