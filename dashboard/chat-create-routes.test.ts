// @vitest-environment node
/**
 * The Create with agent routes (#167), driven in-process through the composed
 * local server (`createHandler`): start, mode, Stop & fix and the handback all
 * answer through the chat group's handlers (#365, #366).
 *
 * No turn is sent, so no process is spawned: the `claude` and redactor given
 * to the registry throw if anything asks for one. The project adapter's
 * roster read throws too, so "a Create chat's mode, stop and handback are
 * refused before any loop is looked up" is checked by it never being called.
 * No onboarding is given: its gate would answer the handback before the chat's
 * own 409 could.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ChatSessions } from "./chat";
import { parseCreate } from "./chat-group";
import { ControlRouteError } from "./command-requests";
import { createHandler, type ProjectScope } from "./server";

const CHAT_PATH = "/api/chat";

const ID = "0123abcd-ffff-4fff-8fff-0123456789ab";

const scratch: string[] = [];
const sessions: ChatSessions[] = [];

afterEach(() => {
  sessions.splice(0).forEach((chats) => chats.stopAll());
  scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function chatsFor(): ChatSessions {
  const dir = mkdtempSync(join(tmpdir(), "ralph-chat-create-route-"));
  scratch.push(dir);
  const chats = new ChatSessions({
    claude: () => {
      throw new Error("no turn is sent in these tests");
    },
    redactor: () => {
      throw new Error("no turn is sent in these tests");
    },
    harness: join(dir, "harness"),
    newId: () => ID,
    connectorRoot: join(dir, "connectors"),
    connectorWorktree: async ({ dir: worktree }) => {
      mkdirSync(join(worktree, ".ralph", "logs"), { recursive: true });
    },
    lineup: async () => ({ model: "claude-test-model", effort: "high", why: null }),
  });
  sessions.push(chats);
  return chats;
}

function handlerFor(chats: ChatSessions): { handler: (request: Request) => Promise<Response>; dashboardReads: () => number } {
  let reads = 0;
  const scope: ProjectScope = {
    project: { id: "alpha", path: "/nonexistent/chat-create-routes/alpha", addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: {
      read: async () => {
        reads += 1;
        throw new Error("a Create chat has no loop to look up");
      },
    },
  };
  const handler = createHandler({ projects: () => [scope], shell: "<html>shell</html>", chats });
  return { handler: async (request) => handler(request), dashboardReads: () => reads };
}

const call = async <T,>(
  handler: (request: Request) => Promise<Response>,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> => {
  const response = await handler(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: { "sec-fetch-site": "same-origin", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  try {
    return { status: response.status, body: (text === "" ? null : JSON.parse(text)) as T };
  } catch {
    return { status: response.status, body: text as T };
  }
};

function refused(fields: Record<string, unknown>): ControlRouteError {
  try {
    parseCreate(fields);
  } catch (error) {
    expect(error).toBeInstanceOf(ControlRouteError);
    return error as ControlRouteError;
  }
  throw new Error(`expected ${JSON.stringify(fields)} to be refused`);
}

describe("parseCreate", () => {
  it("is not a create body without 'create'", () => {
    expect(parseCreate({ loop: "ralph" })).toBeNull();
  });

  it("refuses 'create' beside a loop or a ticket", () => {
    expect(refused({ create: { app: "Acme", slot: "ci" }, loop: "ralph" }).status).toBe(400);
    expect(refused({ create: { app: "Acme", slot: "ci" }, ticket: 7 }).status).toBe(400);
  });

  it("refuses an app name that is empty, starts with a dash, is too long or is not a string", () => {
    for (const app of ["", "   ", "-x", "a".repeat(41), 41, null, ["Acme"]]) {
      expect([app, refused({ create: { app, slot: "ci" } }).status]).toEqual([app, 400]);
    }
  });

  it("refuses an unknown slot, and a create that is not an object", () => {
    expect(refused({ create: { app: "Acme", slot: "nope" } }).status).toBe(400);
    expect(refused({ create: "Acme" }).status).toBe(400);
    expect(refused({ create: [] }).status).toBe(400);
  });

  it("takes a trimmed app and a known slot", () => {
    expect(parseCreate({ create: { app: "  Acme CRM ", slot: "error-monitoring" } })).toEqual({ app: "Acme CRM", slot: "error-monitoring" });
    expect(parseCreate({ create: { app: "a".repeat(40), slot: "ci" } })).toEqual({ app: "a".repeat(40), slot: "ci" });
  });
});

describe("POST /api/chat with create", () => {
  it("opens a Create with agent chat without reading the roster", async () => {
    const { handler, dashboardReads } = handlerFor(chatsFor());
    const started = await call<{ id: string; session: string | null; create: { slot: string; app: string; branch: string } }>(handler, "POST", CHAT_PATH, {
      create: { app: "Acme CRM", slot: "ci" },
    });
    expect(started.status).toBe(201);
    expect(started.body.id).toBe(ID);
    expect(started.body.session).toBeNull();
    expect(started.body.create.slot).toBe("ci");
    expect(started.body.create.app).toBe("Acme CRM");
    expect(started.body.create.branch).toBe("connector/acme-crm-0123abcd");
    expect(dashboardReads()).toBe(0);
  });

  it("answers a refused create body with 400", async () => {
    const { handler } = handlerFor(chatsFor());
    for (const body of [{ create: { app: "Acme", slot: "ci" }, loop: "ralph" }, { create: { app: "-x", slot: "ci" } }, { create: { app: "Acme", slot: "nope" } }]) {
      expect((await call(handler, "POST", CHAT_PATH, body)).status).toBe(400);
    }
  });

  it("refuses mode, Stop & fix and handback on it with 409 CreateChat, before any loop is looked up", async () => {
    const { handler, dashboardReads } = handlerFor(chatsFor());
    const started = await call<{ id: string }>(handler, "POST", CHAT_PATH, { create: { app: "Acme CRM", slot: "ci" } });
    expect(started.status).toBe(201);
    for (const [tail, body] of [
      ["/mode", { mode: "fix", confirm: true }],
      ["/stop-and-fix", { confirm: true }],
      ["/handback", { draft: true }],
    ] as const) {
      const response = await call<{ error: string }>(handler, "POST", `${CHAT_PATH}/${started.body.id}${tail}`, body);
      expect([tail, response.status, response.body.error]).toEqual([tail, 409, "CreateChat"]);
    }
    expect(dashboardReads()).toBe(0);
  });
});
