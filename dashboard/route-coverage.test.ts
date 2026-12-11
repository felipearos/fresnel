/**
 * The route table (`route-table.ts`) and the local server held together in
 * both directions (#630): every row the local server should serve is
 * answered by it, and every API path a route module answers has a row. The
 * server is built in-process with every option supplied, so every route
 * module is wired; the fakes cannot act, because the test only asks whether a
 * route is ANSWERED — anything but the generic `{ error: "not found" }` 404 or
 * a 405 — not whether it succeeds. It also pins, in `route-baseline.json`,
 * how every row answers GET, POST and DELETE (#297): scaffolding for the route
 * registry migration (#296), regenerated with `ROUTE_BASELINE=update`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { ChatSessions } from "./chat";
import { coderRoster, type RuntimeSnapshot } from "./contracts";
import * as controlGroup from "./control-group";
import * as lifecycleGroup from "./lifecycle-group";
import { matchRoute, ROUTE_TABLE, type RouteMethod, type RouteRow } from "./route-table";
import * as routes from "./routes";
import { createHandler, type ProjectScope } from "./server";
import { createHandler as createLineupHandler, ROUTES as LINEUP_ROUTES } from "../lineup/server";

const PROJECT = "alpha";
const LOOP = "ralph";
const CHAT_ID = "chat-1";
// Never created: the aggregate is pure, and every fake that would touch a
// checkout refuses before it does.
const WORKTREE = "/nonexistent/route-coverage/alpha";
// The XDG config home the host settings are read from and written to: a
// scratch folder, never the operator's real `~/.config`.
const CONFIG_HOME = mkdtempSync(join(tmpdir(), "route-coverage-xdg-"));
afterAll(() => rmSync(CONFIG_HOME, { recursive: true, force: true }));

/**
 * An object whose every method throws, except the ones given; never thenable.
 * It throws rather than rejects: an adapter method may be sync, and a promise
 * it never awaits would reject unhandled instead of failing the route.
 */
function stub<T>(known: Record<string, unknown> = {}): T {
  return new Proxy(known, {
    get: (target, key) => {
      if (key in target) return target[key as string];
      // A `then` would make the stub a thenable, and awaiting it would hang.
      if (key === "then") return undefined;
      return () => {
        throw new Error(`${String(key)} is not in this test`);
      };
    },
  }) as T;
}

const refuse = (): never => {
  throw new Error("this fake cannot act");
};

const runtime = (): RuntimeSnapshot => {
  const state = {
    version: 1 as const,
    run: "run-alpha",
    owner: { loop: LOOP, pid: null, host: "test" },
    worktree: WORKTREE,
    branch: "ralph/14",
    stage: "iteration" as const,
    iteration: { index: 1, max: 10 },
    heartbeat: "2026-10-09T00:00:00.000Z",
    lastEvent: null,
    stopReason: null,
  };
  return {
    roster: coderRoster(LOOP, "rafa"),
    loops: [
      {
        worktree: WORKTREE,
        identity: LOOP,
        loopStatus: "running",
        worktreeStatus: "live",
        branch: "ralph/14",
        state,
        stateProblem: null,
        supervisor: "alive",
        presence: null,
      },
    ],
    reconciliation: { orphaned: [], prunable: [] },
  };
};

/** The local dashboard with one project and every route module mounted. */
function machine() {
  const scope: ProjectScope = {
    project: { id: PROJECT, path: WORKTREE, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: { read: async () => runtime() },
    usage: vi.fn(async () => ({}) as never),
    intake: stub(),
    pulls: stub(),
    tickets: stub(),
    sleep: stub(),
    claudeAccounts: stub(),
    connectors: stub(),
    learningsFile: stub(),
    evals: stub(),
    health: async () => ({}) as never,
    plan: async () => null,
  };
  return createHandler({
    projects: () => [scope],
    shell: "<html>shell</html>",
    clock: () => ({ nowMs: Date.parse("2026-10-09T00:00:05.000Z") }),
    controlStatus: async () => ({ kind: "unreadable", why: "not in this test" }),
    controls: refuse,
    lifecycle: refuse,
    interrupt: refuse,
    doctor: refuse,
    // The real editor over a refusing adapter, so its own 404s and 405s stand.
    lineup: createLineupHandler({ adapter: stub({ roots: [] }) }),
    jav: stub(),
    records: refuse,
    output: vi.fn(() => ({ stop: () => undefined })),
    chats: new ChatSessions({ claude: refuse, redactor: refuse }),
    handback: refuse,
    // Ready, so a start is not refused before its route sees it.
    onboarding: stub({ status: async () => ({ status: "ready" }) }),
    agents: () => stub({ agents: stub(), exec: async () => ({ status: 1, stdout: "", stderr: "not in this test" }) }),
    registry: stub(),
    hostSettingsEnv: { XDG_CONFIG_HOME: CONFIG_HOME },
    automations: stub(),
  });
}

const local = machine();

type Verdict = "answered" | "generic 404" | "405";

/** Send one request and say whether a route answered it. */
async function answer(
  method: RouteMethod,
  path: string,
): Promise<{ verdict: Verdict; status: number; text: string; headers: Headers }> {
  // The output route holds its response open: abort it once it has answered.
  const abort = new AbortController();
  const response = await local(
    new Request(`http://127.0.0.1${path}`, {
      method,
      signal: abort.signal,
      headers: { "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { body: "{}" }),
    }),
  );
  let text = "";
  if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
    abort.abort();
    await response.body?.cancel();
  } else {
    text = await response.text();
  }
  let generic = false;
  if (response.status === 404) {
    try {
      generic = JSON.stringify(JSON.parse(text)) === JSON.stringify({ error: "not found" });
    } catch {
      // A non-JSON 404 is some route's own answer, not the generic fallback.
    }
  }
  const verdict: Verdict = generic ? "generic 404" : response.status === 405 ? "405" : "answered";
  return { verdict, status: response.status, text, headers: response.headers };
}

/** A row's path as a request: placeholders filled, scoped under the project unless global. */
function requestPath(entry: RouteRow): string {
  const unscoped = entry.path.replace("<loop>", LOOP).replace("<id>", CHAT_ID);
  const query = entry.loopFrom === "query" ? `?loop=${LOOP}` : "";
  return entry.scope === "global" ? `${unscoped}${query}` : `/api/p/${PROJECT}${unscoped.slice("/api".length)}${query}`;
}

describe("every table row is answered by the local server", () => {
  // The hosted function alone serves the remote-only rows: none has a local twin.
  const rows = ROUTE_TABLE.filter((entry) => entry.kind !== "remote-only");

  it.each(rows.map((entry) => [`${entry.method} ${entry.path}`, entry] as const))("%s", async (name, entry) => {
    const { verdict, status, text } = await answer(entry.method, requestPath(entry));
    expect({ row: name, verdict }, `row ${name} has no local twin (${status} ${text.slice(0, 200)})`).toEqual({
      row: name,
      verdict: "answered",
    });
  });
});

/**
 * The paths the route modules answer, read off the modules so a new route
 * constant is a new candidate without anyone copying it here.
 */
const MODULES = {
  controlGroup,
  lifecycleGroup,
  routes,
};

const CANDIDATES: readonly string[] = [
  ...new Set([
    ...Object.values(MODULES).flatMap((module) =>
      Object.values(module).filter((value): value is string => typeof value === "string" && value.startsWith("/api/")),
    ),
    ...Object.keys(LINEUP_ROUTES),
    // Matched by the chat group's registry rows through the dispatcher, or by
    // regex in their modules (server.ts's table-read GETs) or by the
    // registry's segments (lifecycle-group.ts's checkout row, the records
    // group's rows), so no string constant names them.
    `/api/chat`,
    `/api/chat/${CHAT_ID}`,
    `/api/chat/${CHAT_ID}/turn`,
    `/api/chat/${CHAT_ID}/events`,
    `/api/chat/${CHAT_ID}/mode`,
    `/api/chat/${CHAT_ID}/stop-and-fix`,
    `/api/chat/${CHAT_ID}/handback`,
    `/api/loops/${LOOP}/control`,
    `/api/loops/${LOOP}/checkout`,
    `/api/loops/${LOOP}/history`,
    `/api/loops/${LOOP}/notifications`,
    `/api/loops/${LOOP}/output`,
    "/api/stream",
    // Answered by the route registry (pull-detail-group.ts,
    // control-group.ts, lifecycle-group.ts, ticket-detail-group.ts,
    // jav-group.ts, project-sleep-group.ts, claude-accounts-group.ts,
    // connectors-group.ts, learnings-file-group.ts, doctor-group.ts,
    // records-group.ts, host-settings-group.ts, intake-group.ts), not a
    // route module, so no module constant names them.
    "/api/control",
    "/api/start",
    "/api/restart",
    "/api/stop-now",
    "/api/resume-work",
    "/api/notifications",
    "/api/notifications/read",
    "/api/pull",
    "/api/pull/diff",
    "/api/ticket",
    "/api/jav",
    "/api/jav/save",
    "/api/sleep",
    "/api/claude-accounts",
    "/api/connectors",
    "/api/connectors/test",
    "/api/connectors/save",
    "/api/connectors/remove",
    "/api/learnings/file",
    "/api/doctor",
    // Answered by the route registry (agents-roster-group.ts), not a route
    // module, so no module constant names them (#359).
    "/api/agents",
    "/api/agents/delete",
    "/api/agents/guide",
    "/api/agents/preflight",
    "/api/agents/progress",
    "/api/agents/merge",
    "/api/agents/labels",
    "/api/agents/roster-pr",
    "/api/agents/checkout",
    "/api/agents/setup",
    "/api/agents/verifier",
    "/api/agents/sentinel",
    "/api/agents/reviewer",
    "/api/labels",
    "/api/sentinel",
    // Answered by the route registry (settings-group.ts), not a route
    // module, so no module constant names them (#360).
    "/api/settings",
    "/api/settings/prompts",
    "/api/reviewer",
    "/api/settings/project",
    "/api/settings/connector",
    "/api/settings/gates/run",
    "/api/settings/gates/stop",
    "/api/settings/suggestions",
    "/api/settings/worktrees",
    "/api/settings/worktrees/check",
    "/api/settings/worktrees/cleanup",
    "/api/projects/remove",
    "/api/host-settings",
    "/api/intake",
    "/api/intake/metrics",
    "/api/intake/session",
    // Answered by the route registry (onboarding-group.ts,
    // automations-group.ts), not a route module, so no module constant names them.
    "/api/projects",
    "/api/projects/sources",
    "/api/github/repos",
    "/api/projects/pick-folder",
    "/api/setup",
    "/api/setup/defaults",
    "/api/setup/validate",
    "/api/setup/tracker/test",
    "/api/setup/tracker/save",
    "/api/setup/tracker/remove",
    "/api/setup/secrets/test",
    "/api/automations",
    "/api/automations/remove",
    "/api/automations/enabled",
    "/api/automations/run",
  ]),
];

describe("every path the local server answers has a table row", () => {
  it("reads candidates off the modules", () => {
    // A guard against the namespace read silently finding nothing.
    expect(CANDIDATES).toEqual(expect.arrayContaining(["/api/start", "/api/labels", "/api/jav/save", "/api/doctor", "/api/lineup/save", "/api/setup"]));
  });

  it.each(CANDIDATES.map((path) => [path]))("%s", async (path) => {
    const global = matchRoute(path, "global");
    const match = global ?? matchRoute(path, "project");
    expect(match, `${path} is answered locally but has no row in ROUTE_TABLE`).not.toBeNull();

    // And the candidate is live, so the list cannot rot into dead paths.
    const url = global !== null ? path : `/api/p/${PROJECT}${path.slice("/api".length)}`;
    const answered: RouteMethod[] = [];
    for (const method of ["GET", "POST", "DELETE"] as const) {
      if ((await answer(method, url)).verdict === "answered") answered.push(method);
    }
    expect(answered, `${path} is answered by no method locally`).not.toEqual([]);
    // Per method too: a method answered locally with no row is one the remote
    // function would answer with a 405 instead of relaying or refusing it.
    const rowMethods = match!.rows.map((entry) => entry.method);
    expect(answered.filter((method) => !rowMethods.includes(method)), `${path}: methods answered locally with no row`).toEqual([]);
  });

  it("still answers an unknown path with the generic 404", async () => {
    expect((await answer("GET", `/api/p/${PROJECT}/nope`)).verdict).toBe("generic 404");
    expect((await answer("GET", "/api/nope-at-all")).verdict).toBe("generic 404");
  });

  it("answers a malformed escape on a row the server does not serve with the generic 404", async () => {
    // `/api/commands/<id>` is the hosted function's alone: decoding its id here
    // would turn a stray request into the decoder's 500.
    expect((await answer("GET", `/api/p/${PROJECT}/commands/%E0`)).verdict).toBe("generic 404");
  });

  it("answers a write with a malformed escape on a read's path with the read's 405, not the decoder's 500 (#354)", async () => {
    for (const path of ["loops/%E0", "loops/%E0/control", "loops/%E0/output"]) {
      for (const method of ["POST", "DELETE"] as const) {
        const answered = await answer(method, `/api/p/${PROJECT}/${path}`);
        expect(answered.status, `${method} ${path}`).toBe(405);
        expect(answered.headers.get("allow"), `${method} ${path}`).toBe("GET");
      }
    }
  });
});

describe("the host settings at the top level", () => {
  // The settings are the machine's: no project need be registered to read or write them.
  const bare = createHandler({
    projects: () => [],
    shell: "<html>shell</html>",
    hostSettingsEnv: { XDG_CONFIG_HOME: CONFIG_HOME },
  });
  const ask = (init?: RequestInit) =>
    bare(
      new Request("http://127.0.0.1/api/host-settings", {
        ...init,
        headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      }),
    );

  it("reads Automatic with no project registered", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, timeZone: null });
  });

  it("refuses a zone the runtime does not know with a 400", async () => {
    const response = await ask({ method: "POST", body: JSON.stringify({ timeZone: "Mars/Olympus" }) });
    expect(response.status).toBe(400);
    expect(await ask().then((read) => read.json())).toEqual({ version: 1, timeZone: null });
  });
});

/**
 * How every row answers each method (#297), so the registry's dispatcher
 * (#296) can take over method checks, `allow`, body and query validation and
 * not-found answers without any of them changing unseen. The file is written
 * from the table only with `ROUTE_BASELINE=update`; a plain run never writes it,
 * so a missing or stale baseline fails instead of quietly re-recording itself.
 */
describe("every row answers as its recorded baseline", () => {
  type Facts = { status: number; allow: string | null; contentType: string | null; refusal: string | null };
  type RowFacts = Record<(typeof METHODS)[number], Facts>;

  const METHODS = ["GET", "POST", "DELETE"] as const;
  const FILE = join(import.meta.dirname, "route-baseline.json");
  const UPDATE = process.env.ROUTE_BASELINE === "update";
  const REGENERATE = "ROUTE_BASELINE=update bun x vitest run dashboard/route-coverage.test.ts";
  const COMMENT = `Generated by dashboard/route-coverage.test.ts; regenerate with \`${REGENERATE}\`. Temporary scaffolding for the route registry migration (#296).`;

  // Never read when regenerating: a baseline left unparseable (a merge
  // conflict in the generated file) must not stop the run that replaces it.
  const baseline: Record<string, unknown> | null =
    !UPDATE && existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null;
  const recorded = new Map<string, RowFacts>();
  const keyOf = (entry: RouteRow) => `${entry.method} ${entry.path}`;

  /**
   * A JSON refusal's `error` field: its name (`ControlRequestError`), or the
   * sentence a route puts there instead. Never `message`, which carries stub text.
   */
  function refusalOf(text: string): string | null {
    try {
      const body: unknown = JSON.parse(text);
      if (typeof body === "object" && body !== null && !Array.isArray(body)) {
        const error = (body as { error?: unknown }).error;
        return typeof error === "string" ? error : null;
      }
    } catch {
      // Not JSON: no refusal name to record.
    }
    return null;
  }

  it("names every row once", () => {
    // Two rows with one key would share a baseline entry and hide each other.
    const keys = ROUTE_TABLE.map(keyOf);
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });

  // Sequential and in table order: some routes share state.
  it.each(ROUTE_TABLE.map((entry) => [keyOf(entry), entry] as const))("%s", async (key, entry) => {
    const facts = {} as RowFacts;
    for (const method of METHODS) {
      const { status, text, headers } = await answer(method, requestPath(entry));
      facts[method] = {
        status,
        allow: headers.get("allow"),
        contentType: headers.get("content-type"),
        refusal: refusalOf(text),
      };
    }
    recorded.set(key, facts);
    if (UPDATE) return;

    expect(baseline, `dashboard/route-baseline.json is missing; generate it with \`${REGENERATE}\``).not.toBeNull();
    const pinned = baseline![key] as RowFacts | undefined;
    expect(pinned, `${key} is in ROUTE_TABLE but not in the baseline; regenerate it with \`${REGENERATE}\``).toBeDefined();
    const differences: string[] = [];
    for (const method of METHODS) {
      for (const fact of ["status", "allow", "contentType", "refusal"] as const) {
        const was = pinned![method]?.[fact];
        const now = facts[method][fact];
        if (was !== now) differences.push(`${key} — ${method}: ${fact} ${JSON.stringify(was)} → ${JSON.stringify(now)}`);
      }
    }
    expect(differences, `${key} answers differently from the baseline:\n${differences.join("\n")}`).toEqual([]);
  });

  it(UPDATE ? "writes the baseline" : "holds no row the table has dropped", () => {
    if (UPDATE) {
      // Every row must have answered, or the file would silently lose it.
      expect(ROUTE_TABLE.filter((entry) => !recorded.has(keyOf(entry))).map(keyOf)).toEqual([]);
      const file: Record<string, unknown> = { $comment: COMMENT };
      for (const entry of ROUTE_TABLE) file[keyOf(entry)] = recorded.get(keyOf(entry));
      writeFileSync(FILE, `${JSON.stringify(file, null, 2)}\n`);
      return;
    }
    expect(baseline, `dashboard/route-baseline.json is missing; generate it with \`${REGENERATE}\``).not.toBeNull();
    const keys = new Set(ROUTE_TABLE.map(keyOf));
    const stale = Object.keys(baseline!).filter((key) => key !== "$comment" && !keys.has(key));
    expect(stale, `baseline rows no longer in ROUTE_TABLE; regenerate with \`${REGENERATE}\``).toEqual([]);
  });
});
