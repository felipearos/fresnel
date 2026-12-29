/**
 * The demo's unblocker chat (#105): `chat-group.ts`'s start, view, events,
 * turn and close answered in the browser over canned, context-aware turns, so
 * the chat panel works end to end with no model behind it.
 *
 * Every reply is written from the project's facts at the instant of the turn
 * — the project's id, the loop's role and what it is doing now (its ticket
 * and phase, or that it is idle, blocked or stopped) — and answers the
 * operator's question through a few keyword branches. The event vocabulary is
 * `preview-chat.ts`'s (`seed` on the first turn, then the operator's line and
 * the agent's stream-json lines up to a `turn-end`), and the outline is the
 * live `seedOutline`, so the panel cannot tell the demo from a real chat.
 *
 * Chats live in memory, per router: a live chat is lost on a dashboard
 * restart too, and the page keeps the chat id only in React state, so a
 * reload starts a new chat anyway. Every start opens a fresh chat, with no
 * session to resume, numbered `demo-1`, `demo-2` and on. A turn is answered
 * synchronously, so a chat is never `running` and a second turn is never
 * refused as in flight.
 *
 * A Create with agent chat (#167) starts from `{ create: { app, slot } }` as
 * the live one does, with the live refusals, and answers that the demo writes
 * no code: there is no worktree, branch or PR behind it.
 *
 * Each route is a handler typed by its row (`DEMO_CHAT_ROUTES`), calling the
 * router's per-router chats (`DemoContext.chat`). A refusal is a
 * `RouteRefusal` in the live `{ error, message }` shape; an invalid body
 * throws `ControlRouteError`, which the router answers.
 *
 * Browser-safe on purpose, like the router that wires it: no Node or Bun
 * module, and the clock is the router's. It imports `decisions.ts` for types
 * only, since `decisions.ts` imports this module.
 */
import { aggregateDashboard } from "../aggregate";
import { connectorAppName, connectorSeedTitle, connectorSlug, CONNECTOR_SLOTS, isConnectorSlot, type ConnectorSlot } from "../chat-connector-seed";
import { seedOutline } from "../chat-seed";
import { invalid, optionalText, readBody } from "../command-requests";
import type { ChatEvent, ChatEventsPage, ChatView, DashboardLoop, StartedChat } from "../contracts";
import type { RouteAnswer, RouteRefusal } from "../route-table";
import type { DemoHandlers } from "./decisions";
import type { DemoProjectFacts } from "./world";

/** How long an events read with nothing new waits before it answers empty: the live `CHAT_POLL_MS`. */
export const DEMO_CHAT_POLL_MS = 25_000;

interface DemoChat {
  project: string;
  view: Omit<ChatView, "events">;
  events: ChatEvent[];
  /** Long-polls waiting on this chat's next event, woken by an event or a close. */
  waiters: (() => void)[];
  turns: number;
}

const assistant = (text: string): string => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
/** The turn's end, with a believable wall time (the answer is canned and instant): the panel says how long a turn took. */
const result = (text: string, ms: number): string => JSON.stringify({ type: "result", subtype: "success", result: text, total_cost_usd: 0, duration_ms: ms });

/**
 * The look-around a live agent does before it answers, canned: it reads its
 * loop's state and its own log, so the panel's work log has calls to show,
 * as a real turn's would. Both answer from the same facts the reply does.
 */
export function demoLookAround(facts: DemoProjectFacts, loopName: string, nowMs: number): string[] {
  const loop = aggregateDashboard(facts.snapshot, { nowMs }).loops.find((entry) => entry.loop === loopName);
  const state = {
    loop: loopName,
    status: loop?.loopStatus ?? "unknown",
    stage: loop?.stage ?? null,
    issue: loop?.issue ?? null,
    stop: loop?.stopReason?.kind ?? null,
  };
  return [
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "demo-state", name: "Bash", input: { command: "bun loop/loop-state.ts status --json" } },
          { type: "tool_use", id: "demo-log", name: "Read", input: { file_path: `.ralph/logs/${loopName}/supervisor.log` } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "demo-state", content: JSON.stringify(state, null, 2) },
          { type: "tool_result", tool_use_id: "demo-log", content: `(demo) ${loopName} is ${doingOf(loop)}.` },
        ],
      },
    }),
  ];
}

const unknownChat = (): RouteRefusal => ({ status: 404, error: "UnknownChat", message: "no such chat: it ended, or the dashboard restarted" });
const unknownLoop = (loop: string): RouteRefusal => ({ status: 404, error: "UnknownLoop", message: `no loop '${loop}' in the roster` });

/** `chat-group.ts`'s `parseCreate`, refusal for refusal: null when the body has no `create`. */
function demoCreate(fields: Record<string, unknown>): { app: string; slot: ConnectorSlot } | null {
  if (fields.create === undefined) return null;
  if (fields.loop !== undefined || fields.ticket !== undefined) throw invalid("'create' opens a fresh chat of its own: send it without 'loop' or 'ticket'");
  const create = fields.create;
  if (typeof create !== "object" || create === null || Array.isArray(create)) throw invalid("'create' must be an object: { app, slot }");
  const { app: rawApp, slot } = create as Record<string, unknown>;
  const app = connectorAppName(rawApp);
  if (app === null) throw invalid("'create.app' must be 1 to 40 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit");
  if (!isConnectorSlot(slot)) throw invalid(`'create.slot' must be one of ${CONNECTOR_SLOTS.map((entry) => entry.id).join(", ")}`);
  return { app, slot };
}

/** A Create with agent chat's canned answer: the demo has no agent to write the Connector. */
export function demoCreateReply(app: string, slot: ConnectorSlot): string {
  return `(demo) In the live dashboard I would write a Custom connector for ${app} in the \`${slot}\` Slot, in a fresh clone of the harness, under a sandbox, and open a PR. This is the demo, so I write no code and open no PR.`;
}

/** What the loop is doing now, in one clause, from the dashboard's own view of it. */
function doingOf(loop: DashboardLoop | undefined): string {
  if (loop === undefined) return "no longer on the roster";
  const ticket = loop.issue === null ? "" : ` #${loop.issue}${loop.issueTitle === null ? "" : ` ("${loop.issueTitle}")`}`;
  const phase = loop.phase === null ? "" : `, in its ${loop.phase} phase`;
  if (loop.loopStatus === "blocked") return `blocked${ticket === "" ? "" : ` on${ticket}`}${phase}`;
  // A loop that ended still names the ticket it held, but it is not working on it.
  if (["failed", "completed", "interrupted"].includes(loop.loopStatus) || loop.supervisor === "dead") {
    const kind = loop.stopReason?.kind ?? loop.loopStatus;
    return `stopped (${kind})${ticket === "" ? "" : `, holding${ticket}`}`;
  }
  if (ticket !== "") return `working on${ticket}${phase}`;
  return "idle, waiting for my next ticket";
}

/** The canned answer to `text`, naming the project and the loop as they stand at this turn. */
export function demoReply(facts: DemoProjectFacts, loopName: string, text: string, nowMs: number): string {
  const project = facts.project.id;
  const loop = aggregateDashboard(facts.snapshot, { nowMs }).loops.find((entry) => entry.loop === loopName);
  const role = loop?.role ?? "agent";
  const doing = doingOf(loop);
  const intro = `(demo) I am ${loopName}, the ${role} on ${project}, and I am ${doing}.`;
  const asked = text.toLowerCase();
  if (/\b(why|stuck|blocked)\b/.test(asked)) {
    if (loop?.stopReason != null) return `${intro} I stopped because: ${loop.stopReason.why.replace(/\.$/, "")}. Tell me how you want it handled and I will carry it back to the loop.`;
    if (loop?.loopStatus === "blocked") return `${intro} The block is on the ticket: a check or a decision only you can give is missing.`;
    if (loop?.issue != null) return `${intro} Nothing is blocking me: #${loop.issue} is moving, and I will say so on its card if that changes.`;
    return `${intro} Nothing is blocking me; there is simply no ready ticket in ${project}'s frontier for me right now.`;
  }
  // "What comes next?" is about next, so it is asked before "what".
  if (/\bnext\b/.test(asked)) {
    if (loop?.issue != null) return `${intro} Once #${loop.issue} hands off, I take the next ready ticket ${project}'s frontier gives me.`;
    return `${intro} Next I take the first ready ticket ${project}'s frontier gives me, as soon as one appears.`;
  }
  if (/\b(what|doing|status)\b/.test(asked)) {
    if (loop?.issue != null) return `${intro} I took #${loop.issue} from ${project}'s frontier; my journal on the card records each iteration as it ends.`;
    return `${intro} There is no ticket in my hands on ${project} at the moment.`;
  }
  return `${intro} This is the demo, so my answers are canned: ask me why I am stuck, what I am doing, or what comes next.`;
}

/**
 * One router's chats: start, view, close, turn and events, each answered for
 * the project the request is scoped to. A chat is its project's: another
 * project's id is as unknown as a made-up one, as `ChatSessions.get` refuses it.
 */
export interface DemoChats {
  start(facts: DemoProjectFacts, request: Request, nowMs: number): Promise<RouteAnswer<StartedChat> | RouteRefusal>;
  view(facts: DemoProjectFacts, id: string | undefined): RouteAnswer<ChatView> | RouteRefusal;
  close(facts: DemoProjectFacts, id: string | undefined): RouteAnswer<null> | RouteRefusal;
  turn(facts: DemoProjectFacts, id: string | undefined, request: Request, nowMs: number): Promise<RouteAnswer<null> | RouteRefusal>;
  events(facts: DemoProjectFacts, id: string | undefined, request: Request): Promise<RouteAnswer<ChatEventsPage> | RouteRefusal>;
}

export function createDemoChat(): DemoChats {
  const chats = new Map<string, DemoChat>();
  let minted = 0;

  const wake = (chat: DemoChat): void => {
    chat.waiters.splice(0).forEach((resume) => resume());
  };
  const emit = (chat: DemoChat, kind: ChatEvent["kind"], text: string, nowMs: number): void => {
    chat.events.push({ seq: chat.events.length + 1, at: new Date(nowMs).toISOString(), kind, text });
    wake(chat);
  };
  const page = (chat: DemoChat, after: number): ChatEventsPage => ({
    events: chat.events.filter((event) => event.seq > after),
    next: Math.max(after, chat.events.at(-1)?.seq ?? 0),
    status: chat.view.status,
  });

  const start = async (facts: DemoProjectFacts, request: Request, nowMs: number): Promise<RouteAnswer<StartedChat> | RouteRefusal> => {
    const body = await readBody(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("the request body must be a JSON object");
    const fields = body as Record<string, unknown>;
    const create = demoCreate(fields);
    if (create !== null) return startCreate(facts, create.app, create.slot);
    const name = optionalText(fields, "loop");
    if (name === null) throw invalid("'loop' is required: name the loop whose block this chat is about");
    const asked = fields.ticket ?? null;
    if (asked !== null && (typeof asked !== "number" || !Number.isInteger(asked) || asked <= 0)) throw invalid("'ticket' must be a positive issue number");
    const ticket = asked as number | null;
    const loop = aggregateDashboard(facts.snapshot, { nowMs }).loops.find((entry) => entry.loop === name);
    if (loop === undefined) return unknownLoop(name);
    minted += 1;
    const id = `demo-${minted}`;
    const target = ticket ?? loop.issue;
    const worktree = loop.worktree ?? `/home/demo/worktrees/${name}-loop`;
    const stopReason = loop.stopReason === null ? null : { kind: loop.stopReason.kind, why: loop.stopReason.why, at: loop.stopReason.at };
    const why = "the demo has no session to resume: this chat answers canned turns from the simulated project";
    // The live outline over the demo's evidence: no block record, journal or log is simulated.
    const outline = seedOutline({
      loop: name,
      worktree,
      harness: "/home/demo/ralph",
      stopReason,
      session: null,
      source: null,
      why,
      log: null,
      tail: null,
      evidence: { ticket: target, block: null, journal: null },
    });
    const started: StartedChat = { id, session: null, source: null, why, outline, create: null };
    chats.set(id, {
      project: facts.project.id,
      view: {
        ...started,
        loop: name,
        ticket: target,
        handingBack: false,
        mode: "ask",
        stopping: false,
        status: "idle",
        fork: null,
        transcript: `${worktree}/.ralph/logs/chat-${id}.jsonl`,
        transcriptProblem: null,
      },
      events: [],
      waiters: [],
      turns: 0,
    });
    return { status: 201, body: started };
  };

  /** A Create with agent chat: no loop and no ticket, and a worktree and branch that only name what the live one would make. */
  const startCreate = (facts: DemoProjectFacts, app: string, slot: ConnectorSlot): RouteAnswer<StartedChat> => {
    minted += 1;
    const id = `demo-${minted}`;
    const slug = `${connectorSlug(app)}-demo`;
    const worktree = `/home/demo/connector-worktrees/${slug}`;
    const branch = `connector/${slug}`;
    const title = connectorSeedTitle(app, slot);
    const why = "a Create with agent chat starts a fresh session; the demo has no agent behind it and writes no code";
    // The live outline's one section, as `chat.ts` `startCreate` writes it.
    const started: StartedChat = {
      id,
      session: null,
      source: null,
      why,
      outline: [{ section: "connector", label: title, note: `branch ${branch}, in ${worktree}`, found: true }],
      create: { app, slot, title, branch, worktree, model: null, effort: null },
    };
    chats.set(id, {
      project: facts.project.id,
      view: {
        ...started,
        loop: "",
        ticket: null,
        handingBack: false,
        mode: "ask",
        stopping: false,
        status: "idle",
        fork: null,
        transcript: `${worktree}/.ralph/logs/chat-${id}.jsonl`,
        transcriptProblem: null,
      },
      events: [],
      waiters: [],
      turns: 0,
    });
    return { status: 201, body: started };
  };

  const turn = async (chat: DemoChat, facts: DemoProjectFacts, request: Request, nowMs: number): Promise<RouteAnswer<null> | RouteRefusal> => {
    const body = await readBody(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("the request body must be a JSON object");
    const text = optionalText(body as Record<string, unknown>, "text");
    if (text === null || text === "") throw invalid("'text' is required: there is nothing to say to the agent");
    // Closed while the body was read: gone, as the UI reads a 404.
    if (!chats.has(chat.view.id)) return unknownChat();
    const create = chat.view.create;
    if (chat.turns === 0 && create !== null) {
      emit(chat, "seed", `You are in a FRESH session. Your task: write a Custom connector for ${create.app} that fills the \`${create.slot}\` Slot. (demo: no worktree exists.)`, nowMs);
    } else if (chat.turns === 0) {
      // As the live first turn: the evidence the agent is seeded with, before the operator's line.
      emit(
        chat,
        "seed",
        [
          "```operator-chat",
          `The operator is talking to you from the dashboard about ${chat.view.loop} on ${chat.project}. This is a FRESH session; nothing reaches the loop unless the operator hands it back.`,
          `Ticket: ${chat.view.ticket === null ? "none" : `#${chat.view.ticket}`}`,
          "```",
        ].join("\n"),
        nowMs,
      );
    }
    chat.turns += 1;
    emit(chat, "operator", text, nowMs);
    if (create === null) for (const line of demoLookAround(facts, chat.view.loop, nowMs)) emit(chat, "agent", line, nowMs);
    const reply = create === null ? demoReply(facts, chat.view.loop, text, nowMs) : demoCreateReply(create.app, create.slot);
    emit(chat, "agent", assistant(reply), nowMs);
    // A few seconds, varied by the question so two turns do not read the same.
    emit(chat, "agent", result("ok", 2_400 + ((text.length * 397) % 6_000)), nowMs);
    emit(chat, "turn-end", "", nowMs);
    return { status: 202, body: null };
  };

  /** The page after `after`, at once when it holds an event, else when one lands, the read aborts or the cap passes. */
  const events = async (chat: DemoChat, request: Request): Promise<RouteAnswer<ChatEventsPage>> => {
    const raw = new URL(request.url).searchParams.get("after") ?? "0";
    const after = Number(raw);
    if (raw.trim() === "" || !Number.isInteger(after) || after < 0) throw invalid("'after' must be a sequence number");
    if (!chat.events.some((event) => event.seq > after) && !request.signal.aborted) {
      // Never an empty page at once: the panel would poll again straight away and spin.
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          request.signal.removeEventListener("abort", done);
          // Off the list too: an idle chat re-polls every cap, and a read that
          // timed out or aborted must not stay held until the next turn.
          const at = chat.waiters.indexOf(done);
          if (at >= 0) chat.waiters.splice(at, 1);
          resolve();
        };
        const timer = setTimeout(done, DEMO_CHAT_POLL_MS);
        chat.waiters.push(done);
        request.signal.addEventListener("abort", done, { once: true });
      });
    }
    return { body: page(chat, after) };
  };

  /** The project's chat by its id, or undefined for one closed, made up or another project's. */
  const chatOf = (facts: DemoProjectFacts, id: string | undefined): DemoChat | undefined => {
    const chat = id === undefined ? undefined : chats.get(id);
    return chat === undefined || chat.project !== facts.project.id ? undefined : chat;
  };

  return {
    start,
    view: (facts, id) => {
      const chat = chatOf(facts, id);
      if (chat === undefined) return unknownChat();
      return { body: { ...chat.view, events: [...chat.events] } };
    },
    close: (facts, id) => {
      const chat = chatOf(facts, id);
      if (chat === undefined) return unknownChat();
      chats.delete(chat.view.id);
      chat.view.status = "closed";
      wake(chat);
      return { status: 204, body: null };
    },
    turn: async (facts, id, request, nowMs) => {
      const chat = chatOf(facts, id);
      return chat === undefined ? unknownChat() : turn(chat, facts, request, nowMs);
    },
    events: async (facts, id, request) => {
      const chat = chatOf(facts, id);
      return chat === undefined ? unknownChat() : events(chat, request);
    },
  };
}

/** The chat rows the demo answers, each calling the router's chats; the rest of the chat's routes are refused. */
export const DEMO_CHAT_ROUTES = {
  "POST /api/chat": ({ context }) => context.chat.start(context.project(), context.request, context.nowMs),
  "GET /api/chat/<id>": ({ params, context }) => context.chat.view(context.project(), params.id),
  "DELETE /api/chat/<id>": ({ params, context }) => context.chat.close(context.project(), params.id),
  "POST /api/chat/<id>/turn": ({ params, context }) => context.chat.turn(context.project(), params.id, context.request, context.nowMs),
  "GET /api/chat/<id>/events": ({ params, context }) => context.chat.events(context.project(), params.id, context.request),
} satisfies DemoHandlers;
