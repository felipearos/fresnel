import { describe, expect, it } from "vitest";

import { NOW, hoursAgo, reporterContract, seedIssue, seedOf } from "./contract";
import { posthogEmulator } from "./posthog-emulator";
import { createPostHogReporter, type PostHogReporterOptions } from "./posthog";
import type { Fetch } from "./types";

const TOKEN = "phx-secret";
const HOST = "https://us.posthog.com";

const options = (fetcher: Fetch, overrides: Partial<PostHogReporterOptions> = {}): PostHogReporterOptions => ({
  project: "4242",
  environment: "production",
  token: TOKEN,
  pageSize: 5,
  pageCap: 3,
  fetcher,
  ...overrides,
});

reporterContract("posthog", {
  kind: "posthog",
  pageSize: 5,
  pageCap: 3,
  lacks: { breadcrumbs: true, transaction: true, regressed: true },
  permalink: (id) => `${HOST}/project/4242/error_tracking/${id}`,
  make: (seed) => createPostHogReporter(options(posthogEmulator(seed))),
});

const QUERY = { since: hoursAgo(6), lookbackHours: 24, now: NOW };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PROJECT = "/api/projects/4242/";
const KEY = "/api/personal_api_keys/@current/";
const QUERY_PATH = "/api/projects/4242/query/";

type Answer = () => Response | Promise<Response>;

interface Sent {
  url: string;
  init: RequestInit;
  kind: unknown;
  query: Record<string, unknown>;
}

/**
 * A fetcher that answers each path from a table, the query endpoint by the
 * query's kind, anything else 404.
 */
const routes =
  (table: Record<string, Answer>, sent: Sent[] = []): Fetch =>
  async (raw, init) => {
    const query =
      typeof init.body === "string" ? ((JSON.parse(init.body) as { query: Record<string, unknown> }).query ?? {}) : {};
    sent.push({ url: raw, init, kind: query.kind, query });
    const path = new URL(raw).pathname;
    const answer = path === QUERY_PATH ? table[String(query.kind)] : table[path];
    return answer === undefined ? json({ detail: "Not found." }, 404) : answer();
  };

// Recorded shapes, from PostHog's docs: one ErrorTrackingQuery result row and
// one HogQL row of a `$exception` event, extra fields included.
const RECORDED_ISSUE = {
  id: "01936e7f-d7ff-7314-b2d4-7627981e34f0",
  status: "active",
  name: "TypeError",
  description: "Cannot read properties of undefined (reading 'total')",
  first_seen: "2026-10-30T08:14:02.123000Z",
  last_seen: "2026-11-04T11:41:55.910000Z",
  assignee: null,
  external_issues: [],
  library: "web",
  aggregations: { occurrences: 37, sessions: 20, users: 11, volumeRange: [3, 0] },
};

const RECORDED_PROPERTIES = {
  $exception_issue_id: RECORDED_ISSUE.id,
  $exception_fingerprint: "a1b2",
  $exception_list: [
    {
      type: "TypeError",
      value: "Cannot read properties of undefined (reading 'total')",
      mechanism: { type: "onerror", handled: false, synthetic: false },
      stacktrace: {
        type: "resolved",
        frames: [
          {
            platform: "web:javascript",
            filename: "node_modules/react-dom/cjs/react-dom.production.min.js",
            function: "renderWithHooks",
            lineno: 1201,
            colno: 22,
            in_app: false,
            resolved: true,
          },
          { platform: "web:javascript", filename: null, function: null, lineno: null, colno: null, in_app: true },
          {
            platform: "web:javascript",
            filename: "app/checkout/page.tsx",
            function: "CheckoutSummary",
            lineno: 48,
            colno: 31,
            in_app: true,
            resolved: true,
          },
        ],
      },
    },
  ],
  $lib: "web",
  $lib_version: "1.200.0",
  $browser: "Chrome",
  $browser_version: 130,
  $os: "Windows",
  $current_url: "https://app.acme.example/checkout",
  $pathname: "/checkout",
  environment: "production",
  release: "web@2026.11.04-1",
};

const healthy = (overrides: Record<string, Answer> = {}): Record<string, Answer> => ({
  [PROJECT]: () => json({ id: 4242, name: "web" }),
  [KEY]: () => json({ id: "k1", label: "loop", scopes: ["error_tracking:read", "query:read", "project:read"] }),
  ErrorTrackingQuery: () => json({ results: [RECORDED_ISSUE], hasMore: false, limit: 5, offset: 0 }),
  HogQLQuery: () =>
    json({
      results: [[JSON.stringify(RECORDED_PROPERTIES), "2026-11-04T11:41:55.910000Z"]],
      columns: ["properties", "timestamp"],
      hasMore: false,
    }),
  ...overrides,
});

const refused = (check: Awaited<ReturnType<ReturnType<typeof createPostHogReporter>["checkAccess"]>>): string => {
  if (!check.reachable || check.access !== "refused") throw new Error(`not refused: ${JSON.stringify(check)}`);
  return check.why;
};

describe("posthog reporter", () => {
  it("maps a recorded error tracking result to a candidate", async () => {
    const list = await createPostHogReporter(options(routes(healthy()))).listCandidates(QUERY);
    expect(list).toEqual({
      reachable: true,
      truncated: false,
      issues: [
        {
          id: RECORDED_ISSUE.id,
          title: "TypeError",
          culprit: "Cannot read properties of undefined (reading 'total')",
          level: "error",
          status: "unresolved",
          regressed: false,
          firstSeen: "2026-10-30T08:14:02.123000Z",
          lastSeen: "2026-11-04T11:41:55.910000Z",
          events: 37,
          users: 11,
          permalink: `${HOST}/project/4242/error_tracking/${RECORDED_ISSUE.id}`,
        },
      ],
    });
  });

  it("maps a recorded $exception event to evidence, the SDK version not read as the release", async () => {
    const read = await createPostHogReporter(options(routes(healthy()))).readEvidence(RECORDED_ISSUE.id);
    expect(read).toEqual({
      reachable: true,
      evidence: {
        issueId: RECORDED_ISSUE.id,
        release: "web@2026.11.04-1",
        environment: "production",
        frames: [
          { file: "app/checkout/page.tsx", function: "CheckoutSummary", line: 48, inApp: true },
          { file: "?", function: "?", line: null, inApp: true },
          {
            file: "node_modules/react-dom/cjs/react-dom.production.min.js",
            function: "renderWithHooks",
            line: 1201,
            inApp: false,
          },
        ],
        framesOmitted: 0,
        tags: { browser: "Chrome", os: "Windows", url: "https://app.acme.example/checkout" },
        breadcrumbs: [],
        breadcrumbsOmitted: 0,
      },
    });
    const { release: _release, ...noRelease } = RECORDED_PROPERTIES;
    const bare = routes(healthy({ HogQLQuery: () => json({ results: [[JSON.stringify(noRelease), "t"]] }) }));
    expect(await createPostHogReporter(options(bare)).readEvidence("1")).toMatchObject({
      reachable: true,
      evidence: { release: null },
    });
  });

  it("maps PostHog's statuses, suppressed and archived as ignored", async () => {
    const rows = ["active", "resolved", "suppressed", "archived"].map((status, index) => ({
      ...RECORDED_ISSUE,
      id: status,
      status,
      last_seen: hoursAgo(index + 1),
    }));
    const fetcher = routes(healthy({ ErrorTrackingQuery: () => json({ results: rows, hasMore: false }) }));
    const list = await createPostHogReporter(options(fetcher)).listCandidates(QUERY);
    if (!list.reachable) throw new Error(list.why);
    expect(list.issues.map((issue) => [issue.id, issue.status])).toEqual([
      ["active", "unresolved"],
      ["resolved", "resolved"],
      ["suppressed", "ignored"],
      ["archived", "ignored"],
    ]);
  });

  it("makes the whole list unreachable on an unknown status, naming it", async () => {
    const fetcher = routes(
      healthy({ ErrorTrackingQuery: () => json({ results: [{ ...RECORDED_ISSUE, status: "reprocessing" }] }) }),
    );
    const list = await createPostHogReporter(options(fetcher)).listCandidates(QUERY);
    expect(list).toEqual({ reachable: false, why: expect.stringContaining("reprocessing") });
  });

  it("posts an ErrorTrackingQuery over the lookback in the environment, paging by offset", async () => {
    const sent: Sent[] = [];
    const seen: string[] = [];
    const issues = Array.from({ length: 7 }, (_, index) => seedIssue(`p${index}`, index / 60));
    const emulator = posthogEmulator(seedOf(issues), seen);
    const fetcher: Fetch = async (raw, init) => {
      await routes({}, sent)(raw, init);
      return emulator(raw, init);
    };
    const list = await createPostHogReporter(options(fetcher)).listCandidates(QUERY);
    expect(list).toMatchObject({ reachable: true, truncated: false });
    if (list.reachable) expect(list.issues).toHaveLength(7);

    expect(sent).toHaveLength(2);
    for (const call of sent) {
      expect(call.url).toBe(`${HOST}${QUERY_PATH}`);
      expect(call.init.method).toBe("POST");
      expect(call.kind).toBe("ErrorTrackingQuery");
    }
    const first = sent[0]!.query;
    expect(first.dateRange).toEqual({ date_from: hoursAgo(24), date_to: NOW.toISOString() });
    expect(first).toMatchObject({ orderBy: "last_seen", orderDirection: "DESC", limit: 5, offset: 0 });
    expect(JSON.stringify(first.filterGroup)).toContain('"key":"environment"');
    expect(JSON.stringify(first.filterGroup)).toContain('"value":["production"]');
    expect(sent[1]!.query).toMatchObject({ limit: 5, offset: 5 });
  });

  it("sends no environment filter when built without one", async () => {
    const sent: Sent[] = [];
    const reporter = createPostHogReporter(options(routes(healthy(), sent), { environment: null }));
    expect(await reporter.listCandidates(QUERY)).toMatchObject({ reachable: true });
    expect(await reporter.readEvidence(RECORDED_ISSUE.id)).toMatchObject({ reachable: true });
    expect(sent[0]!.query.filterGroup).toBeUndefined();
    expect(sent[1]!.query.values).toEqual({ issue_id: RECORDED_ISSUE.id });
    expect(String(sent[1]!.query.query)).not.toContain("environment");
  });

  it("reads the latest $exception event through one HogQL query with the id as a value", async () => {
    const sent: Sent[] = [];
    await createPostHogReporter(options(routes(healthy(), sent))).readEvidence("x' OR 1=1");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.kind).toBe("HogQLQuery");
    expect(sent[0]!.query.values).toEqual({ issue_id: "x' OR 1=1", environment: "production" });
    expect(String(sent[0]!.query.query)).not.toContain("1=1");
    expect(String(sent[0]!.query.query)).toContain("$exception");
  });

  it("drops rows before the cursor and with no event in the window, and stops paging", async () => {
    const rows = [
      { ...RECORDED_ISSUE, id: "quiet", last_seen: hoursAgo(1), aggregations: { occurrences: 0, users: 0 } },
      { ...RECORDED_ISSUE, id: "kept", last_seen: hoursAgo(2) },
      { ...RECORDED_ISSUE, id: "stale", last_seen: hoursAgo(7) },
    ];
    const sent: Sent[] = [];
    const fetcher = routes(healthy({ ErrorTrackingQuery: () => json({ results: rows, hasMore: true }) }), sent);
    const list = await createPostHogReporter(options(fetcher)).listCandidates(QUERY);
    expect(list).toMatchObject({ reachable: true, truncated: false, issues: [{ id: "kept" }] });
    expect(sent).toHaveLength(1);
  });

  it("refuses an all-access key, naming *", async () => {
    const fetcher = routes(healthy({ [KEY]: () => json({ scopes: ["*"] }) }));
    const why = refused(await createPostHogReporter(options(fetcher)).checkAccess());
    expect(why).toContain("(*)");
    expect(why).toContain("error_tracking:read, query:read, project:read");
  });

  it("names every write scope", async () => {
    const fetcher = routes(healthy({ [KEY]: () => json({ scopes: ["query:read", "insight:write", "project:write"] }) }));
    const why = refused(await createPostHogReporter(options(fetcher)).checkAccess());
    expect(why).toContain("insight:write");
    expect(why).toContain("project:write");
  });

  it("refuses a key short of a read scope its queries use, naming the missing scope", async () => {
    const fetcher = routes(healthy({ [KEY]: () => json({ scopes: ["project:read"] }) }));
    const why = refused(await createPostHogReporter(options(fetcher)).checkAccess());
    expect(why).toContain("cannot read (error_tracking:read, query:read)");
    expect(why).toContain("store a read-only key (error_tracking:read, query:read, project:read)");
  });

  it("reads evidence over a window that covers the candidate lookback", async () => {
    const sent: Sent[] = [];
    await createPostHogReporter(options(routes(healthy(), sent), { lookbackHours: 1440 })).readEvidence("1");
    expect(String(sent[0]!.query.query)).toContain("INTERVAL 60 DAY");
    const fallback: Sent[] = [];
    await createPostHogReporter(options(routes(healthy(), fallback), { lookbackHours: Number.NaN })).readEvidence("1");
    expect(String(fallback[0]!.query.query)).toContain("INTERVAL 30 DAY");
  });

  it("reads evidence over 30 days by default", async () => {
    const sent: Sent[] = [];
    await createPostHogReporter(options(routes(healthy(), sent))).readEvidence("1");
    expect(String(sent[0]!.query.query)).toContain("INTERVAL 30 DAY");
  });

  it("refuses a key that reports no scopes", async () => {
    const fetcher = routes(healthy({ [KEY]: () => json({ id: "k1" }) }));
    expect(refused(await createPostHogReporter(options(fetcher)).checkAccess())).toContain("did not report its scopes");
  });

  it("refuses a key whose scopes it may not read, rather than handing it over unproved", async () => {
    for (const status of [400, 403, 404]) {
      const fetcher = routes(healthy({ [KEY]: () => json({ detail: "no" }, status) }));
      expect(refused(await createPostHogReporter(options(fetcher)).checkAccess())).toContain("nothing proves it is read-only");
    }
    for (const status of [429, 503]) {
      const fetcher = routes(healthy({ [KEY]: () => json({ detail: "busy" }, status) }));
      expect(await createPostHogReporter(options(fetcher)).checkAccess()).toMatchObject({ reachable: false });
    }
  });

  it("refuses on a 401, a 403 and a 404 from the project call", async () => {
    const cases: [number, string][] = [
      [401, "invalid"],
      [403, "cannot see project 4242"],
      [404, "cannot see project 4242"],
    ];
    for (const [status, text] of cases) {
      const fetcher = routes(healthy({ [PROJECT]: () => json({ detail: "no" }, status) }));
      expect(refused(await createPostHogReporter(options(fetcher)).checkAccess())).toContain(text);
    }
  });

  describe("unreachable", () => {
    const failing: Answer = () => json({ detail: "busy" }, 500);

    it("on a 500 from each call", async () => {
      for (const path of [PROJECT, KEY]) {
        const check = await createPostHogReporter(options(routes(healthy({ [path]: failing })))).checkAccess();
        expect(check).toEqual({ reachable: false, why: expect.stringContaining("500") });
      }
      const list = await createPostHogReporter(
        options(routes(healthy({ ErrorTrackingQuery: failing }))),
      ).listCandidates(QUERY);
      expect(list).toEqual({ reachable: false, why: expect.stringContaining("500") });
      const read = await createPostHogReporter(options(routes(healthy({ HogQLQuery: failing })))).readEvidence("1");
      expect(read).toEqual({ reachable: false, why: expect.stringContaining("500") });
    });

    it("on an unparseable body", async () => {
      const garbled: Answer = () => new Response("<html>oops", { status: 200 });
      const reporter = createPostHogReporter(
        options(routes(healthy({ [PROJECT]: garbled, ErrorTrackingQuery: garbled, HogQLQuery: garbled }))),
      );
      for (const result of [await reporter.checkAccess(), await reporter.listCandidates(QUERY), await reporter.readEvidence("1")]) {
        expect(result).toEqual({ reachable: false, why: expect.stringContaining("not JSON") });
      }
    });

    it("on a thrown fetch, with the key scrubbed from an echo", async () => {
      const fetcher: Fetch = async (_url, init) => {
        throw new Error(`bad header ${new Headers(init.headers).get("authorization")}\nmore`);
      };
      const reporter = createPostHogReporter(options(fetcher, { token: `${TOKEN}\n` }));
      for (const result of [await reporter.checkAccess(), await reporter.listCandidates(QUERY), await reporter.readEvidence("1")]) {
        expect(result.reachable).toBe(false);
        if (result.reachable) continue;
        expect(result.why).toContain("Bearer <redacted>");
        expect(result.why).not.toContain(TOKEN);
        expect(result.why).not.toMatch(/\n/);
      }
    });

    it("with an empty key, without a call", async () => {
      const sent: Sent[] = [];
      const reporter = createPostHogReporter(options(routes(healthy(), sent), { token: " " }));
      for (const result of [await reporter.checkAccess(), await reporter.listCandidates(QUERY), await reporter.readEvidence("1")]) {
        expect(result).toEqual({ reachable: false, why: "no PostHog key to read with" });
      }
      expect(sent).toEqual([]);
    });
  });

  it("sends the key as a Bearer header with a timeout", async () => {
    const sent: Sent[] = [];
    const reporter = createPostHogReporter(options(routes(healthy(), sent)));
    await reporter.checkAccess();
    await reporter.listCandidates(QUERY);
    await reporter.readEvidence(RECORDED_ISSUE.id);
    expect(sent.length).toBe(4);
    for (const call of sent) {
      const headers = new Headers(call.init.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(headers.get("accept")).toBe("application/json");
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(sent.slice(0, 2).map((call) => call.url)).toEqual([`${HOST}${PROJECT}`, `${HOST}${KEY}`]);
  });

  it("reads PostHog Cloud US by default and an EU host when given, in calls and permalinks", async () => {
    for (const host of [undefined, "https://eu.posthog.com/"]) {
      const sent: Sent[] = [];
      const list = await createPostHogReporter(options(routes(healthy(), sent), host === undefined ? {} : { host }))
        .listCandidates(QUERY);
      const base = host === undefined ? HOST : "https://eu.posthog.com";
      expect(sent[0]!.url).toBe(`${base}${QUERY_PATH}`);
      expect(list).toMatchObject({
        reachable: true,
        issues: [{ permalink: `${base}/project/4242/error_tracking/${RECORDED_ISSUE.id}` }],
      });
    }
  });
});
