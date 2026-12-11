// @vitest-environment node
/**
 * The chat feature group (`chat-group.ts`, #365) through the composed local
 * server (`createHandler`): start, read, close, turn, events and mode answer
 * through the group's handlers once the server is given its `chats`; without
 * them a read is the generic 404 and a write the GET-only 405. Stop & fix and the handback are the group's
 * handlers too (#366); `chat-fix.test.ts` and `chat-handback.test.ts` cover them.
 *
 * Only Create with agent chats are opened, so no loop is looked up and no
 * process is spawned: the `claude` and redactor given to the registry throw
 * if anything asks for one. A loop chat needs a roster; `chat-routes.test.ts`
 * covers those.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ChatSessions } from "./chat";
import { createHandler, type ProjectScope } from "./server";

const ID = "0123abcd-ffff-4fff-8fff-0123456789ab";
const UNKNOWN = "99999999-ffff-4fff-8fff-0123456789ab";

const scratch: string[] = [];
const sessions: ChatSessions[] = [];

afterEach(() => {
  sessions.splice(0).forEach((chats) => chats.stopAll());
  scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function chatsFor(): ChatSessions {
  const dir = mkdtempSync(join(tmpdir(), "ralph-chat-group-"));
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

const scope = (id: string): ProjectScope => ({
  project: { id, path: `/nonexistent/chat-group/${id}`, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
  adapter: {
    read: async () => {
      throw new Error("no loop is looked up in these tests");
    },
  },
});

/** The local dashboard with `alpha` (where unscoped paths land) and `beta`; the chat is served only when `chats` is given. */
function machine(chats?: ChatSessions): (request: Request) => Promise<Response> {
  const handler = createHandler({
    projects: () => [scope("alpha"), scope("beta")],
    shell: "<html>shell</html>",
    ...(chats === undefined ? {} : { chats }),
  });
  return async (request) => handler(request);
}

const request = (method: string, path: string, body?: unknown, signal?: AbortSignal): Request =>
  new Request(`http://127.0.0.1${path}`, {
    method,
    headers: { "sec-fetch-site": "same-origin", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
  });

const answer = async <T,>(response: Response): Promise<{ status: number; text: string; body: T }> => {
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    // Not JSON: the text is the body.
  }
  return { status: response.status, text, body: body as T };
};

const call = async <T,>(local: (request: Request) => Promise<Response>, method: string, path: string, body?: unknown) =>
  answer<T>(await local(request(method, path, body)));

/**
 * An events read that is held open until its request is aborted: the abort
 * is what ends it, so the test never waits out the 25 s poll.
 */
async function pollAborted<T>(local: (request: Request) => Promise<Response>, path: string) {
  const controller = new AbortController();
  const pending = local(request("GET", path, undefined, controller.signal));
  controller.abort();
  return answer<T>(await pending);
}

async function startCreate(local: (request: Request) => Promise<Response>): Promise<string> {
  const started = await call<{ id: string }>(local, "POST", "/api/chat", { create: { app: "Acme CRM", slot: "ci" } });
  expect(started.status).toBe(201);
  expect(started.body.id).toBe(ID);
  return started.body.id;
}

/** The six rows the group answers, with a body for each write. */
const ROUTES: ReadonlyArray<readonly [method: string, tail: string, body?: unknown]> = [
  ["POST", "", { create: { app: "Acme CRM", slot: "ci" } }],
  ["GET", `/${UNKNOWN}`],
  ["DELETE", `/${UNKNOWN}`],
  ["POST", `/${UNKNOWN}/turn`, { text: "hi" }],
  ["GET", `/${UNKNOWN}/events?after=0`],
  ["POST", `/${UNKNOWN}/mode`, { mode: "ask" }],
];

describe("the chat group without chats", () => {
  it("answers a read with the generic 404 and a write with the GET-only 405, scoped and unscoped", async () => {
    const local = machine();
    for (const [method, tail, body] of ROUTES) {
      for (const prefix of ["/api", "/api/p/alpha", "/api/p/beta"]) {
        const path = `${prefix}/chat${tail}`;
        const response = await local(request(method, path, body));
        const { status, body: answered } = await answer(response);
        expect([method, path, status, response.headers.get("allow"), answered]).toEqual(
          method === "GET" ? [method, path, 404, null, { error: "not found" }] : [method, path, 405, "GET", "method not allowed"],
        );
      }
    }
  });
});

describe("the chat group with chats", () => {
  it("answers an unknown chat id with 404 UnknownChat and a message", async () => {
    const local = machine(chatsFor());
    for (const [method, tail, body] of ROUTES.slice(1)) {
      const path = `/api/chat${tail}`;
      const response = await call<{ error: string; message: string }>(local, method, path, body);
      expect([method, path, response.status, response.body.error]).toEqual([method, path, 404, "UnknownChat"]);
      expect(typeof response.body.message, path).toBe("string");
      expect(response.body.message.length, path).toBeGreaterThan(0);
    }
  });

  it("reads and polls a Create chat in its own project, and refuses it in another", async () => {
    const local = machine(chatsFor());
    const id = await startCreate(local);
    for (const prefix of ["/api", "/api/p/alpha"]) {
      const view = await call<{ id: string; create: { app: string } | null }>(local, "GET", `${prefix}/chat/${id}`);
      expect([prefix, view.status, view.body.id, view.body.create?.app]).toEqual([prefix, 200, id, "Acme CRM"]);
      const events = await pollAborted<{ events: unknown[]; next: number; status: string }>(local, `${prefix}/chat/${id}/events?after=0`);
      expect([prefix, events.status, events.body.events, events.body.next]).toEqual([prefix, 200, [], 0]);
    }
    const elsewhere = await call<{ error: string }>(local, "GET", `/api/p/beta/chat/${id}`);
    expect(elsewhere.status).not.toBe(200);
    expect(elsewhere.body.error).toBe("UnknownChat");
    const polledElsewhere = await pollAborted(local, `/api/p/beta/chat/${id}/events?after=0`);
    expect(polledElsewhere.status).not.toBe(200);
  });

  it("refuses a Create chat's mode change with 409 CreateChat", async () => {
    const local = machine(chatsFor());
    const id = await startCreate(local);
    for (const body of [{ mode: "ask" }, { mode: "fix", confirm: true }]) {
      const response = await call<{ error: string; message: string }>(local, "POST", `/api/chat/${id}/mode`, body);
      expect([body, response.status, response.body.error]).toEqual([body, 409, "CreateChat"]);
      expect(typeof response.body.message).toBe("string");
    }
  });

  it("closes a chat with 204 and no body, after which it is not read", async () => {
    const local = machine(chatsFor());
    const id = await startCreate(local);
    const closed = await call(local, "DELETE", `/api/chat/${id}`);
    expect(closed.status).toBe(204);
    expect(closed.text).toBe("");
    const after = await call<{ error: string }>(local, "GET", `/api/chat/${id}`);
    expect(after.status).not.toBe(200);
    expect(after.body.error).toBe("UnknownChat");
  });

  it("closes a Create chat started unscoped under its project's path, and not under another's", async () => {
    const local = machine(chatsFor());
    const id = await startCreate(local);
    const elsewhere = await call<{ error: string }>(local, "DELETE", `/api/p/beta/chat/${id}`);
    expect([elsewhere.status, elsewhere.body.error]).toEqual([404, "UnknownChat"]);
    const closed = await call(local, "DELETE", `/api/p/alpha/chat/${id}`);
    expect(closed.status).toBe(204);
    expect((await call<{ error: string }>(local, "GET", `/api/chat/${id}`)).body.error).toBe("UnknownChat");
  });

  it("answers an events read with a bad 'after' with 400", async () => {
    const local = machine(chatsFor());
    const id = await startCreate(local);
    for (const after of ["-1", "x"]) {
      const response = await call(local, "GET", `/api/chat/${id}/events?after=${after}`);
      expect([after, response.status]).toEqual([after, 400]);
    }
  });

  it("ends an events read held open when its request is aborted", async () => {
    const local = machine(chatsFor());
    const id = await startCreate(local);
    const controller = new AbortController();
    const pending = local(request("GET", `/api/chat/${id}/events?after=0`, undefined, controller.signal));
    controller.abort();
    // A poll the abort did not end would hold this await until the test times out.
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ events: [], next: 0, status: expect.any(String) });
  });
});
