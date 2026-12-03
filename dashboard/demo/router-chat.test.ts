/**
 * The demo's chat (#105) driven as the chat panel drives it: start, view,
 * turn, read the stream, close. The clock is injected and never slept on;
 * the long-poll is exercised by landing a turn, or aborting, while it waits,
 * never by its timer.
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatEvent, ChatEventsPage, ChatView, StartedChat } from "../contracts";
import { DEMO_CHAT_POLL_MS } from "./chat";
import { createDemoRouter, type DemoStore } from "./router";

const BASE = "http://demo.local";
/** A fixed real instant, a few minutes into the world so tickets are in hand. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const NOW = T0 + 3 * 60_000;

type Router = (request: Request) => Promise<Response>;

/** The visitor's storage, in memory. */
function memoryStore(): DemoStore {
  let value: string | null = JSON.stringify({ seed: 1, origin: T0 });
  return {
    load: () => value,
    save: (next) => {
      value = next;
    },
    clear: () => {
      value = null;
    },
  };
}

const routerOf = (): Router => createDemoRouter({ now: () => NOW, store: memoryStore() });

const post = (router: Router, path: string, body: unknown): Promise<Response> =>
  router(new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

const start = async (router: Router, project: string, loop: string): Promise<StartedChat> => {
  const response = await post(router, `/api/p/${project}/chat`, { loop });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()) as StartedChat;
};

const turn = async (router: Router, project: string, id: string, text: string): Promise<void> => {
  const response = await post(router, `/api/p/${project}/chat/${id}/turn`, { text });
  expect(response.status, await response.clone().text()).toBe(202);
};

const events = async (router: Router, project: string, id: string, after: number): Promise<ChatEventsPage> => {
  const response = await router(new Request(`${BASE}/api/p/${project}/chat/${id}/events?after=${after}`));
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as ChatEventsPage;
};

/** The text of the agent's answer on a page: its stream-json assistant lines. */
const replyOf = (page: ChatEvent[]): string =>
  page
    .filter((event) => event.kind === "agent")
    .map((event) => JSON.parse(event.text) as { type: string; message?: { content: { text?: string }[] } })
    .filter((line) => line.type === "assistant")
    .map((line) => line.message!.content.map((part) => part.text ?? "").join(""))
    .join("\n");

describe("the demo's chat", () => {
  it("starts a fresh chat, answers a turn naming the project and the loop, and shows it in the view", async () => {
    const router = routerOf();
    const started = await start(router, "tiny-cli", "ralph");
    expect(started).toMatchObject({ id: "demo-1", session: null, source: null });
    expect(started.why).toContain("canned");
    expect(started.outline.map((item) => item.section)).toEqual(["block", "stop", "journal", "log"]);

    const fresh = (await (await router(new Request(`${BASE}/api/p/tiny-cli/chat/demo-1`))).json()) as ChatView;
    expect(fresh).toMatchObject({ id: "demo-1", loop: "ralph", ticket: 102, mode: "ask", status: "idle", events: [] });

    await turn(router, "tiny-cli", "demo-1", "What are you doing?");
    const page = await events(router, "tiny-cli", "demo-1", 0);
    expect(page.status).toBe("idle");
    expect(page.events.map((event) => event.kind)).toEqual(["seed", "operator", "agent", "agent", "agent", "agent", "turn-end"]);
    expect(page.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(page.next).toBe(7);
    expect(page.events.every((event) => event.at === new Date(NOW).toISOString())).toBe(true);
    expect(page.events[1]!.text).toBe("What are you doing?");
    const reply = replyOf(page.events);
    expect(reply).toContain("tiny-cli");
    expect(reply).toContain("ralph, the coder");
    expect(reply).toContain("working on #102");
    expect(reply).toContain("implement phase");
    // Before it answers it looks around, as a live agent would: its loop's state and its log, each answered.
    const parts = page.events
      .filter((event) => event.kind === "agent")
      .flatMap((event) => (JSON.parse(event.text) as { message?: { content: Record<string, unknown>[] } }).message?.content ?? []);
    expect(parts.filter((part) => part.type === "tool_use").map((part) => part.name)).toEqual(["Bash", "Read"]);
    const results = parts.filter((part) => part.type === "tool_result");
    expect(results.map((part) => part.tool_use_id)).toEqual(["demo-state", "demo-log"]);
    expect(JSON.parse(results[0]!.content as string)).toMatchObject({ loop: "ralph", issue: 102 });
    expect(results[1]!.content).toContain("working on #102");

    const view = (await (await router(new Request(`${BASE}/api/p/tiny-cli/chat/demo-1`))).json()) as ChatView;
    expect(view.events).toHaveLength(7);
  });

  it("answers from the asked project and loop: a blocked loop on another project, and an idle one", async () => {
    const router = routerOf();
    const blocked = await start(router, "legacy-portal", "rex");
    await turn(router, "legacy-portal", blocked.id, "Why are you stuck?");
    const rex = replyOf((await events(router, "legacy-portal", blocked.id, 0)).events);
    expect(rex).toContain("rex, the coder on legacy-portal");
    expect(rex).toContain("blocked on #301");
    expect(rex).not.toContain("tiny-cli");

    const idle = await start(router, "pocket", "ada");
    expect(idle.id).toBe("demo-2");
    await turn(router, "pocket", idle.id, "what comes next?");
    const ada = replyOf((await events(router, "pocket", idle.id, 0)).events);
    expect(ada).toContain("ada, the coder on pocket");
    expect(ada).toContain("idle");
    expect(ada).toContain("Next I take");

    // The second turn has no seed, and the stream reads on from where the page left it.
    await turn(router, "pocket", idle.id, "hello");
    const second = await events(router, "pocket", idle.id, 7);
    expect(second.events.map((event) => event.kind)).toEqual(["operator", "agent", "agent", "agent", "agent", "turn-end"]);
    expect(replyOf(second.events)).toContain("ada, the coder on pocket");
  });

  it("refuses an unknown loop, an empty turn, a bad after and an unknown or another project's chat", async () => {
    const router = routerOf();
    const unknownLoop = await post(router, "/api/p/tiny-cli/chat", { loop: "nobody" });
    expect(unknownLoop.status).toBe(404);
    expect(((await unknownLoop.json()) as { error: string }).error).toBe("UnknownLoop");

    const { id } = await start(router, "tiny-cli", "ralph");
    expect((await post(router, `/api/p/tiny-cli/chat/${id}/turn`, { text: "   " })).status).toBe(400);
    expect((await post(router, `/api/p/tiny-cli/chat/${id}/turn`, {})).status).toBe(400);
    expect((await router(new Request(`${BASE}/api/p/tiny-cli/chat/${id}/events?after=-1`))).status).toBe(400);
    expect((await router(new Request(`${BASE}/api/p/tiny-cli/chat/${id}/events?after=x`))).status).toBe(400);

    expect((await router(new Request(`${BASE}/api/p/tiny-cli/chat/demo-99`))).status).toBe(404);
    expect((await router(new Request(`${BASE}/api/p/pocket/chat/${id}`))).status).toBe(404);
    expect((await post(router, "/api/p/tiny-cli/chat/demo-99/turn", { text: "hi" })).status).toBe(404);
  });

  it("closes a chat: 204, then 404 on every read", async () => {
    const router = routerOf();
    const { id } = await start(router, "tiny-cli", "ralph");
    const closed = await router(new Request(`${BASE}/api/p/tiny-cli/chat/${id}`, { method: "DELETE" }));
    expect(closed.status).toBe(204);
    expect((await router(new Request(`${BASE}/api/p/tiny-cli/chat/${id}`))).status).toBe(404);
    expect((await router(new Request(`${BASE}/api/p/tiny-cli/chat/${id}/events?after=0`))).status).toBe(404);
    expect((await post(router, `/api/p/tiny-cli/chat/${id}/turn`, { text: "hi" })).status).toBe(404);
  });

  it("holds an events read with nothing new until a turn lands", async () => {
    const router = routerOf();
    const { id } = await start(router, "tiny-cli", "ralph");
    let settled = false;
    // Wait until the read has armed its long-poll cap, the one timer a held
    // read starts: only then does "not settled" mean held rather than slow.
    const timers = vi.spyOn(globalThis, "setTimeout");
    let waiting: Promise<ChatEventsPage>;
    try {
      waiting = events(router, "tiny-cli", id, 0).then((page) => {
        settled = true;
        return page;
      });
      await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), DEMO_CHAT_POLL_MS));
    } finally {
      timers.mockRestore();
    }
    expect(settled).toBe(false);
    await turn(router, "tiny-cli", id, "status?");
    const page = await waiting;
    expect(page.events.map((event) => event.kind)).toContain("turn-end");
  });

  it("ends a held events read empty when the request aborts", async () => {
    const router = routerOf();
    const { id } = await start(router, "tiny-cli", "ralph");
    const controller = new AbortController();
    const waiting = router(new Request(`${BASE}/api/p/tiny-cli/chat/${id}/events?after=0`, { signal: controller.signal }));
    controller.abort();
    const page = (await (await waiting).json()) as ChatEventsPage;
    expect(page).toEqual({ events: [], next: 0, status: "idle" });
  });

  it("keeps Fix, Stop & fix and Unblock & resume out of the demo", async () => {
    const router = routerOf();
    const { id } = await start(router, "tiny-cli", "ralph");
    for (const tail of ["mode", "stop-and-fix", "handback"]) {
      const response = await post(router, `/api/p/tiny-cli/chat/${id}/${tail}`, { confirm: true });
      expect(response.status).toBe(501);
    }
  });

  it("starts a Create with agent chat (#167): no loop, the connector outline, and turns that write no code", async () => {
    const router = routerOf();
    const response = await post(router, "/api/p/tiny-cli/chat", { create: { app: " Acme Pager ", slot: "error-monitoring" } });
    expect(response.status, await response.clone().text()).toBe(201);
    const started = (await response.json()) as StartedChat;
    expect(started).toMatchObject({
      id: "demo-1",
      session: null,
      source: null,
      create: {
        app: "Acme Pager",
        slot: "error-monitoring",
        title: "Create Acme Pager (Error monitoring)",
        branch: "connector/acme-pager-demo",
        worktree: "/home/demo/connector-worktrees/acme-pager-demo",
        model: null,
        effort: null,
      },
    });
    expect(started.outline.map((item) => item.section)).toEqual(["connector"]);

    const view = (await (await router(new Request(`${BASE}/api/p/tiny-cli/chat/demo-1`))).json()) as ChatView;
    expect(view).toMatchObject({ loop: "", ticket: null, status: "idle", create: started.create });

    await turn(router, "tiny-cli", "demo-1", "go ahead");
    const page = await events(router, "tiny-cli", "demo-1", 0);
    expect(page.events.map((event) => event.kind)).toEqual(["seed", "operator", "agent", "agent", "turn-end"]);
    expect(page.events[0]!.text).toContain("Acme Pager");
    const reply = replyOf(page.events);
    expect(reply).toContain("Acme Pager");
    expect(reply).toContain("write no code");
  });

  it("refuses a create with a loop, a bad app or a bad Slot, as the live route does", async () => {
    const router = routerOf();
    const refusals = [
      { loop: "ralph", create: { app: "Acme", slot: "ci" } },
      { ticket: 3, create: { app: "Acme", slot: "ci" } },
      { create: "Acme" },
      { create: { app: "-acme", slot: "ci" } },
      { create: { app: "acme/pager", slot: "ci" } },
      { create: { app: "Acme", slot: "pager" } },
      { create: { app: "Acme" } },
    ];
    for (const body of refusals) {
      const response = await post(router, "/api/p/tiny-cli/chat", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });
});
