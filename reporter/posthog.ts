/**
 * The PostHog `Reporter` (#163): the loops' read of one PostHog project's
 * error tracking issues and their latest `$exception` events, held to
 * `contract.ts` beside the Sentry adapter.
 *
 * Read-only by check: `checkAccess` refuses a personal API key that carries
 * any write scope (the all-access `*` included). The issue reads are POSTs to
 * PostHog's query API, which only runs queries; nothing here writes. Nothing
 * throws; any failed call resolves to `Unreachable` with one line that never
 * holds the key.
 *
 * The wire shapes (the `ErrorTrackingQuery` and `HogQLQuery` bodies, their
 * result rows, `@current` key scopes) are recorded from PostHog's docs, not
 * from the live API; `posthog-emulator.ts` serves the same shapes.
 */
import { isOutageStatus } from "../secrets/check-exit";
import { boundEvidence, type RawEvidence } from "./evidence";
import {
  writeScopes,
  type AccessCheck,
  type Candidate,
  type CandidateList,
  type CandidateQuery,
  type EvidenceRead,
  type Fetch,
  type Frame,
  type IssueStatus,
  type Reporter,
  type Unreachable,
} from "./types";

export interface PostHogReporterOptions {
  /** PostHog Cloud US by default; EU (`https://eu.posthog.com`) and self-hosted pass theirs. */
  host?: string;
  /** The numeric project id. */
  project: string;
  /** Only this environment's events count; null reads every environment. */
  environment: string | null;
  /** A personal API key, passed in by the caller, never read from the environment here. */
  token: string;
  fetcher?: Fetch;
  /** Issues per page of the error tracking query. */
  pageSize?: number;
  /** Pages read before `listCandidates` stops and reports `truncated`. */
  pageCap?: number;
  /**
   * The candidate lookback the sentinel reads with, so the evidence read's
   * window covers every issue `listCandidates` can return. Absent, 30 days.
   */
  lookbackHours?: number;
}

export const DEFAULT_POSTHOG_HOST = "https://us.posthog.com";
/** One PostHog call's budget: a hung socket must not hang an unattended loop. */
const CALL_TIMEOUT_MS = 20_000;
const HOUR_MS = 3_600_000;
export const READ_ONLY_SCOPES = "error_tracking:read, query:read, project:read";
/**
 * The event property the environment filter reads. PostHog sets no
 * environment of its own, so it is the super property a project registers
 * on its events, under this name.
 */
export const ENVIRONMENT_PROPERTY = "environment";

/** A failed call, carrying the one-line `why` the read reports. */
class Failure extends Error {}

/** A reachable answer that still says no, carried out of a read the same way. */
class Refusal extends Error {}

interface Answer {
  status: number;
  body: unknown;
}

const firstLine = (text: string): string => text.split("\n")[0] ?? "";
const messageOf = (error: unknown): string => firstLine((error as Error)?.message ?? String(error));

/**
 * PostHog's issue statuses onto the interface's three. `suppressed` and
 * `archived` are PostHog's two ways of ignoring an issue; `pending_release`
 * is resolved, waiting for the release that fixes it. Anything else is
 * unknown, and guessing it could ticket something the operator ignored.
 */
const STATUSES: Record<string, IssueStatus> = {
  active: "unresolved",
  resolved: "resolved",
  pending_release: "resolved",
  suppressed: "ignored",
  archived: "ignored",
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function parseIssues(body: unknown, permalink: (id: string) => string): { issues: Candidate[]; hasMore: unknown } {
  const answer = record(body);
  if (!Array.isArray(answer.results)) throw new Failure("PostHog's error tracking results were not an array");
  const issues = answer.results.map((item, index): Candidate => {
    const row = record(item);
    for (const field of ["id", "first_seen", "last_seen"]) {
      if (typeof row[field] !== "string" || row[field] === "") {
        throw new Failure(`PostHog's error tracking result ${index} had no '${field}'`);
      }
    }
    const status = typeof row.status === "string" ? STATUSES[row.status] : undefined;
    if (status === undefined) {
      throw new Failure(`PostHog's error tracking result ${index} had an unknown status ${JSON.stringify(row.status)}`);
    }
    // The aggregations are computed over the query's dateRange, which is the
    // lookback, so they are the window's counts the interface promises.
    const aggregations = record(row.aggregations);
    const events = count(aggregations.occurrences);
    if (events === null) throw new Failure(`PostHog's error tracking result ${index} had no numeric 'occurrences'`);
    const users = count(aggregations.users);
    if (users === null) throw new Failure(`PostHog's error tracking result ${index} had no numeric 'users'`);
    const id = row.id as string;
    return {
      id,
      title: typeof row.name === "string" && row.name !== "" ? row.name : "(no name)",
      // PostHog's issue carries the exception message as `description`; it is
      // the nearest thing to Sentry's culprit the result row offers.
      culprit: typeof row.description === "string" ? row.description : "",
      // Error tracking only holds exceptions, and PostHog reports no level.
      level: "error",
      status,
      // PostHog reopens a resolved issue that fires again as plain `active`;
      // its issue result has no field that marks a regression, so none is claimed.
      regressed: false,
      firstSeen: row.first_seen as string,
      lastSeen: row.last_seen as string,
      events,
      users,
      permalink: permalink(id),
    };
  });
  return { issues, hasMore: answer.hasMore };
}

/** The properties of the one `$exception` row a HogQL query returned; HogQL sends them as a JSON string. */
function propertiesOf(issueId: string, body: unknown): Record<string, unknown> {
  const answer = record(body);
  if (!Array.isArray(answer.results)) throw new Failure(`PostHog's latest event of issue ${issueId} was not a result list`);
  if (answer.results.length === 0) throw new Failure(`PostHog has no $exception event for issue ${issueId}`);
  const row = answer.results[0];
  const raw = Array.isArray(row) ? row[0] : undefined;
  if (typeof raw === "string") {
    try {
      return record(JSON.parse(raw));
    } catch (error) {
      throw new Failure(`PostHog's latest event of issue ${issueId} had unreadable properties: ${messageOf(error)}`);
    }
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return raw as Record<string, unknown>;
  throw new Failure(`PostHog's latest event of issue ${issueId} had no properties`);
}

function parseEvidence(issueId: string, properties: Record<string, unknown>): RawEvidence {
  // A chained exception comes as several entries, each trace outermost first
  // (PostHog's SDKs follow Sentry's frame order), which `boundEvidence` expects.
  const frames: Frame[] = (Array.isArray(properties.$exception_list) ? properties.$exception_list : [])
    .map(record)
    .flatMap((exception) => {
      const raw = record(exception.stacktrace).frames;
      return (Array.isArray(raw) ? raw : []).map(record);
    })
    .map((frame) => ({
      file: (typeof frame.filename === "string" && frame.filename) || "?",
      function: (typeof frame.function === "string" && frame.function) || "?",
      line: typeof frame.lineno === "number" ? frame.lineno : null,
      inApp: frame.in_app === true,
    }));

  const tags: Record<string, string> = {};
  for (const [tag, property] of [
    ["browser", "$browser"],
    ["os", "$os"],
    ["url", "$current_url"],
  ] as const) {
    const value = properties[property];
    if (typeof value === "string" && value !== "") tags[tag] = value;
  }

  const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
  return {
    issueId,
    // `release` is the app's release when the project registers one.
    // `$lib_version` is deliberately not read: it is the PostHog SDK's own
    // version, on every event, and would pass for the app's release.
    release: text(properties.release),
    environment: text(properties[ENVIRONMENT_PROPERTY]),
    frames,
    tags,
    // PostHog's exception events carry no breadcrumbs.
    breadcrumbs: [],
  };
}

/**
 * The issue's latest `$exception` event. The id and environment go in as
 * HogQL placeholders filled from `values`, never spliced into the text, so an
 * id cannot change the query.
 */
const LATEST_EVENT_HOGQL = (withEnvironment: boolean, windowDays: number): string =>
  [
    "SELECT properties, timestamp FROM events",
    // Bounded, so a large project's history is not scanned past the call's
    // timeout. `windowDays` is an integer `evidenceWindowDays` computed in
    // code, never caller text, so splicing it into the query is safe.
    `WHERE event = '$exception' AND timestamp >= now() - INTERVAL ${windowDays} DAY AND properties.$exception_issue_id = {issue_id}`,
    withEnvironment ? `AND properties.${ENVIRONMENT_PROPERTY} = {environment}` : "",
    "ORDER BY timestamp DESC LIMIT 1",
  ]
    .filter((part) => part !== "")
    .join(" ");

/** The evidence read's floor, and its window when no lookback is given. */
const EVIDENCE_WINDOW_DAYS = 30;

/**
 * The evidence window in whole days: at least 30, and wide enough to cover
 * the candidate lookback, so an issue whose events are all older than 30 days
 * but inside the lookback still has readable evidence. A non-finite or
 * non-positive lookback is ignored.
 */
export const evidenceWindowDays = (lookbackHours: number | undefined): number =>
  typeof lookbackHours === "number" && Number.isFinite(lookbackHours) && lookbackHours > 0
    ? Math.max(EVIDENCE_WINDOW_DAYS, Math.ceil(lookbackHours / 24))
    : EVIDENCE_WINDOW_DAYS;

export function createPostHogReporter(options: PostHogReporterOptions): Reporter {
  const { project, environment, token } = options;
  const fetcher: Fetch = options.fetcher ?? ((url, init) => globalThis.fetch(url, init));
  const host = (options.host ?? DEFAULT_POSTHOG_HOST).replace(/\/+$/, "");
  const pageSize = options.pageSize ?? 100;
  const pageCap = options.pageCap ?? 5;
  const windowDays = evidenceWindowDays(options.lookbackHours);
  const projectPath = `/api/projects/${encodeURIComponent(project)}/`;
  const permalink = (id: string): string =>
    `${host}/project/${encodeURIComponent(project)}/error_tracking/${encodeURIComponent(id)}`;

  /** One call; the status is the caller's to read, a network or JSON failure is not. */
  const call = async (path: string, what: string, body?: unknown): Promise<Answer> => {
    let response: Response;
    try {
      response = await fetcher(`${host}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Failure(`PostHog could not be reached for ${what}: ${messageOf(error)}`);
    }
    if (!response.ok) return { status: response.status, body: null };
    try {
      return { status: response.status, body: await response.json() };
    } catch (error) {
      throw new Failure(`PostHog's ${what} was not JSON: ${messageOf(error)}`);
    }
  };

  /** A query that must succeed; any non-2xx is a failed read. */
  const query = async (what: string, body: unknown): Promise<unknown> => {
    const answer = await call(`${projectPath}query/`, what, body);
    if (answer.status < 200 || answer.status >= 300) throw new Failure(`PostHog answered ${answer.status} for ${what}`);
    return answer.body;
  };

  /** One line, the key scrubbed out: a vendor error could echo the header back. */
  // A blank token is not scrubbed: splitting on "" or a space would redact between every word.
  // The trimmed form too: fetch strips header whitespace, so that is what a vendor would echo.
  const secrets = [...new Set([token, token.trim()])].filter((secret) => secret.trim() !== "");
  const oneLine = (why: string): string =>
    secrets.reduce((text, secret) => text.split(secret).join("<redacted>"), why).replace(/\s+/g, " ").trim() ||
    "PostHog read failed";

  const unreachable = (why: string): Unreachable => ({ reachable: false, why: oneLine(why) });

  /** Runs a read, turning any failure into `Unreachable` and a refusal into its result. */
  async function guarded<T>(read: () => Promise<T>): Promise<T | Unreachable | { refused: string }> {
    if (token.trim() === "") return unreachable("no PostHog key to read with");
    try {
      return await read();
    } catch (error) {
      if (error instanceof Refusal) return { refused: oneLine(error.message) };
      if (error instanceof Failure) return unreachable(error.message);
      return unreachable(`reading PostHog failed: ${messageOf(error)}`);
    }
  }

  // The environment is an event property, so it filters the events the
  // aggregations count, not the issues themselves.
  const environmentFilter =
    environment === null
      ? {}
      : {
          filterGroup: {
            type: "AND",
            values: [
              {
                type: "AND",
                values: [{ type: "event", key: ENVIRONMENT_PROPERTY, operator: "exact", value: [environment] }],
              },
            ],
          },
        };

  return {
    kind: "posthog",

    async checkAccess(): Promise<AccessCheck> {
      const result = await guarded(async (): Promise<AccessCheck> => {
        const details = await call(projectPath, `the project ${project}`);
        if (details.status === 401) throw new Refusal("PostHog refused the key: it is an invalid or revoked key");
        if (details.status === 403 || details.status === 404) {
          throw new Refusal(`the PostHog key cannot see project ${project}`);
        }
        if (isOutageStatus(details.status)) throw new Failure(`PostHog answered ${details.status} for the project ${project}`);
        if (details.status < 200 || details.status >= 300) {
          throw new Refusal(`PostHog answered ${details.status} for the project ${project}`);
        }

        const key = await call("/api/personal_api_keys/@current/", "the key's scopes");
        if (key.status === 401) throw new Refusal("PostHog refused the key: it is an invalid or revoked key");
        // PostHog answered for the project a moment ago, so only a busy or
        // failing PostHog (408, 429, 5xx) is an outage here. Any other answer (a
        // 403, a self-hosted PostHog with no `@current`) leaves no proof the
        // key is read-only: refused, never handed over unproved.
        if (isOutageStatus(key.status)) {
          throw new Failure(`PostHog answered ${key.status} for the key's scopes`);
        }
        if (key.status < 200 || key.status >= 300) {
          throw new Refusal(`PostHog answered ${key.status} when asked for the key's scopes, so nothing proves it is read-only`);
        }
        // Without the scopes there is no proof the key is read-only, so it is refused.
        const scopes = record(key.body).scopes;
        if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string")) {
          throw new Refusal("the PostHog key did not report its scopes");
        }
        const writes = writeScopes(scopes as string[]);
        if (writes.length > 0) {
          throw new Refusal(
            `the PostHog key can write (${writes.join(", ")}); store a read-only key (${READ_ONLY_SCOPES})`,
          );
        }
        // A key short of a read scope the queries use would pass here and
        // then 403 on every unattended poll, so it is refused up front.
        const missing = READ_ONLY_SCOPES.split(", ").filter((scope) => !(scopes as string[]).includes(scope));
        if (missing.length > 0) {
          throw new Refusal(
            `the PostHog key cannot read (${missing.join(", ")}); store a read-only key (${READ_ONLY_SCOPES})`,
          );
        }
        return { reachable: true, access: "ok", scopes: [...(scopes as string[])] };
      });
      if ("refused" in result) return { reachable: true, access: "refused", why: result.refused };
      return result;
    },

    async listCandidates(window: CandidateQuery): Promise<CandidateList> {
      const result = await guarded(async (): Promise<CandidateList> => {
        const end = window.now.getTime();
        const since = Date.parse(window.since);
        const what = `the error tracking issues of project ${project}`;
        const issues: Candidate[] = [];
        let more = true;
        for (let page = 0; page < pageCap && more; page += 1) {
          const body = await query(what, {
            query: {
              kind: "ErrorTrackingQuery",
              dateRange: {
                date_from: new Date(end - window.lookbackHours * HOUR_MS).toISOString(),
                date_to: new Date(end).toISOString(),
              },
              // Every status comes back, and the caller decides.
              status: "all",
              orderBy: "last_seen",
              orderDirection: "DESC",
              limit: pageSize,
              offset: page * pageSize,
              ...environmentFilter,
            },
          });
          const parsed = parseIssues(body, permalink);
          more = typeof parsed.hasMore === "boolean" ? parsed.hasMore : parsed.issues.length >= pageSize;
          for (const issue of parsed.issues) {
            // The query has no cursor on last seen; the rows come newest
            // first, so the first one before the cursor ends the read.
            if (Date.parse(issue.lastSeen) < since) {
              more = false;
              break;
            }
            // An issue with no event inside the lookback is not a candidate,
            // whatever the query's date range let through.
            if (issue.events > 0) issues.push(issue);
          }
        }
        return { reachable: true, issues, truncated: more };
      });
      if ("refused" in result) return unreachable(result.refused);
      return result;
    },

    async readEvidence(issueId: string): Promise<EvidenceRead> {
      const result = await guarded(async (): Promise<EvidenceRead> => {
        // The same environment the candidates were counted in, so the
        // evidence is not a staging event behind production counts.
        const values: Record<string, string> = { issue_id: issueId };
        if (environment !== null) values.environment = environment;
        const body = await query(`the latest event of issue ${issueId}`, {
          query: { kind: "HogQLQuery", query: LATEST_EVENT_HOGQL(environment !== null, windowDays), values },
        });
        return { reachable: true, evidence: boundEvidence(parseEvidence(issueId, propertiesOf(issueId, body))) };
      });
      if ("refused" in result) return unreachable(result.refused);
      return result;
    },
  };
}
