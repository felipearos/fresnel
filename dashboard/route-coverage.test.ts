/**
 * The route registry (`route-table.ts`) and the local server held together:
 * every row the local server should serve is answered by it (#630), and a path
 * nothing serves is refused the same way wherever it is asked. The server is
 * built in-process with every option supplied, so every feature group is
 * configured; the fakes cannot act, because the test only asks whether a
 * route is ANSWERED — anything but the generic `{ error: "not found" }` 404 or
 * a 405 — not whether it succeeds. The opposite
 * direction needs no probe: the dispatcher answers only the table's own rows.
 * The one handler reached without a row is the lineup editor's, whose routes
 * `lineup-group.test.ts` holds to the table.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { ChatSessions } from "./chat";
import { coderRoster, type RuntimeSnapshot } from "./contracts";
import { ROUTE_TABLE, type RouteMethod, type RouteRow } from "./route-table";
import { createHandler, type ProjectScope } from "./server";
import { createHandler as createLineupHandler } from "../lineup/server";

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

/** The local dashboard with one project and every feature group configured. */
function machine() {
  const scope: ProjectScope = {
    project: { id: PROJECT, path: WORKTREE, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: { read: async () => runtime() },
    usage: vi.fn(async () => ({}) as never),
    intake: stub(),
    pulls: stub(),
    tickets: stub(),
    ticketOpen: stub(),
    sleep: stub(),
    claudeAccounts: stub(),
    connectors: stub(),
    learningsFile: stub(),
    projectRepos: stub(),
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
    push: stub(),
    harnessVersion: stub({ latest: () => ({}) }),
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

describe("a path the local server does not serve", () => {
  it("answers an unknown path with the generic 404", async () => {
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
    expect(await response.json()).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("refuses a zone the runtime does not know with a 400", async () => {
    const response = await ask({ method: "POST", body: JSON.stringify({ timeZone: "Mars/Olympus" }) });
    expect(response.status).toBe(400);
    expect(await ask().then((read) => read.json())).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });
});
