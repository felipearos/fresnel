/**
 * The design preview's unblocker chat: `chat-routes.ts`'s routes over canned
 * answers, in memory, so the panel can be clicked through (and smoke-tested,
 * `ui/chat.e2e.test.ts`) without a `claude` or a redactor.
 *
 * It answers the same shapes the real routes do (`contracts.ts`'s chat
 * section) and refuses the same way: Fix without `confirm` is a 400, Fix
 * beside a live supervisor a 409 `SupervisorAlive`, a turn while one runs a
 * 409. Nothing here touches a loop but the preview's own in-memory copy,
 * through the callbacks `preview.ts` hands it.
 *
 * Two canned branches make the refusal paths visible: a summary containing
 * the word `dirty` is refused at the worktree step with two dirty paths, and
 * a turn containing `fail` ends in a withheld chat.
 */
import { seedOutline } from "./chat-seed";
import type {
  ChatEvent,
  ChatEventsPage,
  ChatMode,
  ChatStatus,
  ChatView,
  HandbackOutcome,
  HandbackResult,
  HandbackStep,
  HandbackStepResult,
  Liveness,
  StartedChat,
  StopAndFixAnswer,
} from "./contracts";
import { ROUTE_TABLE, routeIdOf } from "./route-table";
import type { RouteAnswer, RouteHandler, RouteParams, RouteRefusal } from "./route-table";

export interface PreviewChatLoops {
  /** The loop's halt, or null when it is not on the roster. */
  find: (loop: string) => { worktree: string; supervisor: Liveness; halted: boolean; ticket: number | null } | null;
  /** The soft stop Stop & fix sends: the preview loop's supervisor goes. */
  stop: (loop: string) => void;
  /** The restart a handback ends with. */
  start: (loop: string) => void;
}

/** What the preview hands each chat row: the request, for its body and abort signal. */
export type PreviewChatContext = { request: Request };

/** The chat rows of the route registry, each answered by `rows` below. */
export type ChatRowId =
  | "POST /api/chat"
  | "GET /api/chat/<id>"
  | "DELETE /api/chat/<id>"
  | "POST /api/chat/<id>/turn"
  | "GET /api/chat/<id>/events"
  | "POST /api/chat/<id>/mode"
  | "POST /api/chat/<id>/stop-and-fix"
  | "POST /api/chat/<id>/handback";

interface FakeChat {
  view: Omit<ChatView, "events">;
  events: ChatEvent[];
  waiters: (() => void)[];
  turns: number;
}

/** How long the fake agent "thinks" before it answers, so the pane shows a turn in flight. */
const THINK_MS = 400;
/** How long Stop & fix's fake boundary takes. */
const BOUNDARY_MS = 1500;
const POLL_MS = 25_000;

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const refuse = (status: number, error: string, message: string): RouteRefusal => ({ status, error, message });

/** A row handler's answer as the `Response` `handle` returns: JSON with no-store, or a 204/202 with no body. */
const responseOf = (outcome: RouteAnswer<unknown> | RouteRefusal): Response => {
  if (!("body" in outcome)) {
    const { status, error, message, headers } = outcome;
    const response = json(message === undefined ? { error } : { error, message }, status);
    for (const [name, value] of Object.entries(headers ?? {})) response.headers.set(name, value);
    return response;
  }
  const { status = 200, headers = {}, body } = outcome;
  if (body === null || typeof body === "string" || body instanceof ReadableStream) return new Response(body, { status, headers });
  const response = json(body, status);
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const assistant = (text: string): string => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
const toolUse = (name: string, input: Record<string, string>): string =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const result = (text: string): string => JSON.stringify({ type: "result", subtype: "success", result: text, total_cost_usd: 0.04 });

/** The canned reply to a turn: the reason the fixture loop halted, as the agent would tell it. */
const REPLY =
  "(preview) I stopped because the gate failed three times on the same test: `media-mode.test.ts` times out waiting for the poster grid. " +
  "I believe it is a real regression from my change, not a flake — the timeout only appears with the new lazy loader. " +
  "If you agree, I will revert the lazy loader for posters and keep it for backdrops.";

const DRAFT =
  "What was wrong: the gate failed three times on media-mode.test.ts; the lazy poster loader regressed the grid.\n" +
  "What was decided: revert the lazy loader for posters only; keep it for backdrops.\n" +
  "What the loop should do next: resume the ticket, revert the poster path, rerun the gate.";

export function createPreviewChat(loops: PreviewChatLoops) {
  const chats = new Map<string, FakeChat>();

  const emit = (chat: FakeChat, kind: ChatEvent["kind"], text: string, extra: Partial<ChatEvent> = {}): void => {
    chat.events.push({ seq: chat.events.length + 1, at: new Date().toISOString(), kind, text, ...extra });
    chat.waiters.splice(0).forEach((wake) => wake());
  };
  const viewOf = (chat: FakeChat): ChatView => ({ ...chat.view, events: [...chat.events] });
  const page = (chat: FakeChat, after: number): ChatEventsPage => ({
    events: chat.events.filter((event) => event.seq > after),
    next: Math.max(after, chat.events.at(-1)?.seq ?? 0),
    status: chat.view.status,
  });
  const setStatus = (chat: FakeChat, status: ChatStatus): void => {
    chat.view.status = status;
    chat.waiters.splice(0).forEach((wake) => wake());
  };
  const setMode = (chat: FakeChat, mode: ChatMode, why: string): void => {
    if (chat.view.mode === mode) return;
    chat.view.mode = mode;
    const label = mode === "fix" ? "Fix mode: the loop's executor rails, in its worktree" : "Ask mode: read-only tools";
    emit(chat, "mode", `${label} — ${why}`, { mode });
  };
  const handback = (chat: FakeChat, step: HandbackStep, outcome: HandbackOutcome, text: string): HandbackStepResult => {
    emit(chat, "handback", text, { step, outcome });
    return { step, outcome, why: text };
  };

  async function turn(chat: FakeChat, text: string): Promise<void> {
    setStatus(chat, "running");
    if (chat.view.mode === "fix") emit(chat, "fix-turn", `the next turn runs under the executor's rails, in ${chat.view.loop}'s worktree`, { mode: "fix" });
    if (chat.turns === 0) {
      emit(
        chat,
        "seed",
        [
          "```operator-chat",
          `The operator is talking to you from the dashboard about ${chat.view.loop}'s block. This is a ${chat.view.session === null ? "FRESH session" : "fork of your session"}; nothing reaches the loop unless the operator hands it back.`,
          `Stop reason: blocked — The gate failed three times on the same test.`,
          "Iteration log tail: bun run test exited 1 — media-mode.test.ts timed out after 30000ms",
          "```",
        ].join("\n"),
      );
    }
    chat.turns += 1;
    emit(chat, "operator", text);
    await sleep(THINK_MS);
    if (!chats.has(chat.view.id)) return;
    emit(chat, "agent", JSON.stringify({ type: "system", subtype: "init", session_id: `fork-${chat.view.id}` }));
    if (/\bfail\b/i.test(text)) {
      emit(chat, "withheld", "output withheld: the redactor exited before the turn's end marker (preview)");
      setStatus(chat, "withheld");
      return;
    }
    chat.view.fork ??= `fork-${chat.view.id}`;
    if (chat.view.mode === "fix") {
      emit(chat, "agent", toolUse("Edit", { file_path: "src/media/poster-grid.tsx" }));
      emit(chat, "agent", assistant("(preview) Reverted the lazy loader for posters. The worktree has the change uncommitted."));
    } else {
      emit(chat, "agent", toolUse("Bash", { command: "git log --oneline -3" }));
      emit(chat, "agent", assistant(REPLY));
    }
    emit(chat, "agent", result("ok"));
    emit(chat, "turn-end", "");
    setStatus(chat, "idle");
  }

  async function stopAndFix(chat: FakeChat): Promise<StopAndFixAnswer> {
    const answer = (outcome: StopAndFixAnswer["outcome"], why: string): StopAndFixAnswer => ({ outcome, why, mode: chat.view.mode, stopping: chat.view.stopping });
    if (chat.view.mode === "fix") return answer("fix", "the chat is already in Fix");
    const loop = loops.find(chat.view.loop);
    if (loop === null) return answer("unknown", "the loop is not on the roster");
    if (loop.supervisor !== "alive") {
      setMode(chat, "fix", "the loop's supervisor is not running");
      return answer("fix", "the loop's supervisor is not running");
    }
    chat.view.stopping = true;
    emit(chat, "stop", "stopping — waiting for the iteration boundary", { mode: chat.view.mode });
    await sleep(BOUNDARY_MS);
    loops.stop(chat.view.loop);
    chat.view.stopping = false;
    emit(chat, "stop", "the supervisor exited at the iteration boundary", { mode: chat.view.mode });
    setMode(chat, "fix", "the supervisor exited at the iteration boundary");
    return answer("fix", "the supervisor exited at the iteration boundary");
  }

  async function confirm(chat: FakeChat, summary: string): Promise<HandbackResult> {
    chat.view.handingBack = true;
    const steps: HandbackStepResult[] = [];
    const base = { loop: chat.view.loop, ticket: chat.view.ticket, checkout: null, restart: null };
    try {
      handback(chat, "decision", "confirmed", summary);
      await sleep(150);
      if (/\bdirty\b/i.test(summary)) {
        const dirty = ["src/media/poster-grid.tsx", "src/media/lazy.ts"];
        steps.push(handback(chat, "worktree", "refused", `${dirty.length} uncommitted paths outside .ralph/`));
        return { ...base, outcome: "refused", step: "worktree", why: `${dirty.length} uncommitted paths outside .ralph/`, steps, dirty };
      }
      steps.push(handback(chat, "worktree", "done", "the worktree is clean and detached"));
      if (chat.view.ticket === null) {
        steps.push(handback(chat, "comment", "skipped", "no ticket"), handback(chat, "label", "skipped", "no ticket"));
      } else {
        steps.push(handback(chat, "comment", "done", `posted the operator decision on #${chat.view.ticket} (preview: nothing was posted)`));
        steps.push(handback(chat, "label", "done", `removed ${chat.view.loop}-blocked (preview)`));
      }
      steps.push(handback(chat, "journal", "done", "published the journal entry (preview)"));
      loops.start(chat.view.loop);
      steps.push(handback(chat, "restart", "done", `started ${chat.view.loop} (preview: nothing was started)`));
      return { ...base, outcome: "resumed", step: null, why: `${chat.view.loop} is running again`, steps, dirty: [] };
    } finally {
      chat.view.handingBack = false;
    }
  }

  const busy = (chat: FakeChat): RouteRefusal | null =>
    chat.view.status === "withheld"
      ? refuse(409, "ChatWithheld", "this chat's output was withheld; start a new one")
      : chat.view.status === "running"
        ? refuse(409, "TurnInFlight", "a turn is still running; wait for its answer")
        : chat.view.handingBack
          ? refuse(409, "HandbackInFlight", "an unblock & resume is running")
          : null;

  const fixRefusal = (chat: FakeChat): RouteRefusal | null => {
    const loop = loops.find(chat.view.loop);
    if (loop?.supervisor === "dead") return null;
    return loop?.supervisor === "alive"
      ? refuse(409, "SupervisorAlive", `${chat.view.loop}'s supervisor is running: Fix needs a stopped loop — use Stop & fix, which stops it at the iteration boundary`)
      : refuse(409, "SupervisorUnknown", `${chat.view.loop}'s supervisor could not be read, and cannot tell is not stopped`);
  };

  const body = async (request: Request): Promise<Record<string, unknown>> => {
    const value: unknown = await request.json().catch(() => null);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  };

  const unknownChat = (): RouteRefusal => refuse(404, "UnknownChat", "no such chat: it ended, or the dashboard restarted");
  const chatOf = (params: RouteParams): FakeChat | undefined => (params.id === undefined ? undefined : chats.get(params.id));

  /** One typed handler per chat row: the compiler holds each body to its row's type. */
  const rows: { readonly [Id in ChatRowId]: RouteHandler<Id, PreviewChatContext> } = {
    "POST /api/chat": async ({ context }) => {
      const fields = await body(context.request);
      const name = typeof fields.loop === "string" ? fields.loop : "";
      const loop = loops.find(name);
      if (loop === null) return refuse(404, "UnknownLoop", `no loop '${name}' in the roster`);
      const ticket = typeof fields.ticket === "number" ? fields.ticket : null;
      const id = crypto.randomUUID().slice(0, 12);
      // A halt resolves to the halting iteration's session; a ticket, in the
      // preview, to nothing — so both of the header's readings can be seen.
      const target = ticket ?? loop.ticket;
      // The same outline the server builds, over canned evidence, so the
      // preview cannot drift from what a real chat lists.
      const outline = seedOutline({
        loop: name,
        worktree: loop.worktree,
        harness: "/opt/ralph",
        stopReason: loop.halted ? { kind: "blocked", why: "(preview)" } : null,
        session: null,
        source: null,
        why: null,
        log: loop.halted ? "iter-20261007T105001.log" : null,
        tail: loop.halted ? Array.from({ length: 80 }, () => "") : null,
        evidence: {
          ticket: target,
          block: target === null ? null : { kind: "other", reason: null, pr: 2020, migration: null, at: null },
          journal: null,
        },
      });
      const started: StartedChat =
        ticket === null && loop.halted
          ? { id, session: "5f0c2a9e-7d41-4b8e-9c55-0a6f1e2d3b4c", source: "iter-20261007T105001.log → supervisor-run-remo-01.log", why: null, outline, create: null }
          : { id, session: null, source: null, why: `none of the newest 40 iteration logs records a block of #${ticket ?? "?"} by '${name}' (preview)`, outline, create: null };
      chats.set(id, {
        view: {
          ...started,
          loop: name,
          ticket: ticket ?? loop.ticket,
          handingBack: false,
          mode: "ask",
          stopping: false,
          status: "idle",
          fork: null,
          transcript: `${loop.worktree}/.ralph/logs/chat-${id}.jsonl`,
          transcriptProblem: null,
        },
        events: [],
        waiters: [],
        turns: 0,
      });
      return { status: 201, body: started };
    },

    "GET /api/chat/<id>": ({ params }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      return { body: viewOf(chat) };
    },

    "DELETE /api/chat/<id>": ({ params }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      chats.delete(chat.view.id);
      chat.view.status = "closed";
      chat.waiters.splice(0).forEach((wake) => wake());
      return { status: 204, body: null };
    },

    "GET /api/chat/<id>/events": async ({ params, search, context }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      const after = Number(search.get("after") ?? "0");
      if (chat.events.some((event) => event.seq > after)) return { body: page(chat, after) };
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS);
        const wake = (): void => {
          clearTimeout(timer);
          resolve();
        };
        chat.waiters.push(wake);
        context.request.signal.addEventListener("abort", wake, { once: true });
      });
      return { body: page(chat, after) };
    },

    "POST /api/chat/<id>/turn": async ({ params, context }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      const fields = await body(context.request);
      const text = typeof fields.text === "string" ? fields.text.trim() : "";
      if (text === "") return refuse(400, "InvalidRequest", "'text' is required: there is nothing to say to the agent");
      const refused = busy(chat) ?? (chat.view.mode === "fix" ? fixRefusal(chat) : null);
      if (refused !== null) return refused;
      void turn(chat, text);
      return { status: 202, body: null };
    },

    "POST /api/chat/<id>/mode": async ({ params, context }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      const fields = await body(context.request);
      if (fields.mode === "ask") {
        setMode(chat, "ask", "the operator went back to Ask");
        return { body: viewOf(chat) };
      }
      if (fields.mode !== "fix") return refuse(400, "InvalidRequest", "'mode' must be one of ask, fix");
      if (fields.confirm !== true) return refuse(400, "ConfirmationRequired", 'Fix runs the agent under the loop\'s executor rails: send it with "confirm": true');
      const refused = busy(chat) ?? fixRefusal(chat);
      if (refused !== null) return refused;
      setMode(chat, "fix", "the loop's supervisor is not running");
      return { body: viewOf(chat) };
    },

    "POST /api/chat/<id>/stop-and-fix": async ({ params, context }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      const fields = await body(context.request);
      if (fields.confirm !== true) return refuse(400, "ConfirmationRequired", 'stop & fix stops the loop: send it with "confirm": true');
      return { body: await stopAndFix(chat) };
    },

    "POST /api/chat/<id>/handback": async ({ params, context }) => {
      const chat = chatOf(params);
      if (chat === undefined) return unknownChat();
      const fields = await body(context.request);
      const refused = busy(chat);
      if (refused !== null) return refused;
      if (fields.draft === true) {
        handback(chat, "draft", "asked", "asked the agent for an operator-decision summary");
        await sleep(THINK_MS);
        emit(chat, "agent", assistant(DRAFT));
        emit(chat, "turn-end", "");
        handback(chat, "draft", "done", DRAFT);
        return { body: { draft: DRAFT } };
      }
      const summary = typeof fields.summary === "string" ? fields.summary.trim() : "";
      if (summary === "") return refuse(400, "InvalidRequest", "'summary' is required");
      if (fields.confirm !== true) return refuse(400, "ConfirmationRequired", 'unblock & resume starts the loop: send it with "confirm": true');
      return { body: await confirm(chat, summary) };
    },
  };

  const answer = async <Id extends ChatRowId>(id: Id, request: Request, params: RouteParams): Promise<Response> => {
    const row = ROUTE_TABLE.find((candidate) => routeIdOf(candidate) === id);
    if (row === undefined) throw new Error(`preview chat: no route row ${id}`);
    const search = new URL(request.url).searchParams;
    const handler: RouteHandler<Id, PreviewChatContext> = rows[id];
    return responseOf(await handler({ row, params, loop: "", search, context: { request } }));
  };

  const methodNotAllowed = (): Response => new Response("method not allowed", { status: 405, headers: { allow: "POST" } });

  /** Answer a chat path, or null when the path is not one. */
  async function handle(request: Request, pathname: string): Promise<Response | null> {
    if (pathname === "/api/chat") {
      if (request.method !== "POST") return methodNotAllowed();
      return answer("POST /api/chat", request, {});
    }
    const match = /^\/api\/chat\/([^/]+)(\/turn|\/events|\/mode|\/stop-and-fix|\/handback)?$/.exec(pathname);
    if (match === null) return null;
    const params: RouteParams = { id: decodeURIComponent(match[1]!) };
    const tail = match[2];
    // An unknown chat is a 404 whatever the method, ahead of the 405 below,
    // as it always was: the id is checked before the method.
    if (chatOf(params) === undefined) return responseOf(unknownChat());

    // Any method but DELETE reads the chat, and any reads its events: the
    // registry would refuse the rest, but `handle` keeps answering as it did.
    if (tail === undefined) return answer(request.method === "DELETE" ? "DELETE /api/chat/<id>" : "GET /api/chat/<id>", request, params);
    if (tail === "/events") return answer("GET /api/chat/<id>/events", request, params);
    if (request.method !== "POST") return methodNotAllowed();
    if (tail === "/turn") return answer("POST /api/chat/<id>/turn", request, params);
    if (tail === "/mode") return answer("POST /api/chat/<id>/mode", request, params);
    if (tail === "/stop-and-fix") return answer("POST /api/chat/<id>/stop-and-fix", request, params);
    return answer("POST /api/chat/<id>/handback", request, params);
  }

  // Still callable as `handle` itself, as `preview.ts` calls it, until the
  // preview dispatches through the registry and reads `rows` instead.
  return Object.assign(handle, { handle, rows });
}
