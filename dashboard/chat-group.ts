/**
 * The unblocker chat's rows as registry decisions (#350, #365). Six are
 * handlers: start, view, close, turn, events and mode, each doing what its
 * branch of `handleChatRoute` did. The dispatcher owns the path, the 405 and
 * the decoded chat id; a handler reads the body or the query and answers. A
 * `ChatError` or `ControlRouteError` thrown on the way is the refusal it
 * names, `{ error, message }` as the chain answered it.
 *
 * Stop & fix and Unblock & resume stay on the chain (`chat-routes.ts`): they
 * fall through here whether or not the chat is served. Without the chat's
 * deps the six rows are not served, so the server answers its generic 404.
 */
import { ControlRouteError, invalid, readBody } from "./command-requests";
import { ChatError } from "./chat";
import {
  CHAT_POLL_MS,
  createChatRefusal,
  evidenceOf,
  parseCreate,
  parseMode,
  parseStart,
  parseTurn,
  requireStopped,
  stopReasonOf,
  type ChatRouteOptions,
} from "./chat-routes";
import { targetFor } from "./control-routes";
import { FALL_THROUGH, NOT_SERVED, type RouteRefusal, type RouteWorld } from "./route-table";

/** What a chat handler is called with: the request, for its body and its abort signal. */
export interface ChatContext {
  request: Request;
}

/** Everything the chain's chat routes take but the handback, which stays on the chain. */
export type ChatGroupDeps = Omit<ChatRouteOptions, "handback">;

type ChatRows = Pick<
  RouteWorld<ChatContext>,
  | "POST /api/chat"
  | "GET /api/chat/<id>"
  | "DELETE /api/chat/<id>"
  | "POST /api/chat/<id>/turn"
  | "GET /api/chat/<id>/events"
  | "POST /api/chat/<id>/mode"
  | "POST /api/chat/<id>/stop-and-fix"
  | "POST /api/chat/<id>/handback"
>;

/** A chat or control refusal thrown by the work becomes the refusal it names; anything else is not ours to answer. */
async function refusing<T>(work: () => Promise<T>): Promise<T | RouteRefusal> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ChatError || error instanceof ControlRouteError) {
      return { status: error.status, error: error.name, message: error.message };
    }
    throw error;
  }
}

// The dispatcher matched `<id>`, so it is there; a missing one is no chat's.
const idOf = (params: { id?: string }): string => params.id ?? "";

export function chatGroup(deps: ChatGroupDeps | undefined): ChatRows {
  const chain = { "POST /api/chat/<id>/stop-and-fix": FALL_THROUGH, "POST /api/chat/<id>/handback": FALL_THROUGH } as const;
  if (deps === undefined) {
    return {
      "POST /api/chat": NOT_SERVED,
      "GET /api/chat/<id>": NOT_SERVED,
      "DELETE /api/chat/<id>": NOT_SERVED,
      "POST /api/chat/<id>/turn": NOT_SERVED,
      "GET /api/chat/<id>/events": NOT_SERVED,
      "POST /api/chat/<id>/mode": NOT_SERVED,
      ...chain,
    };
  }
  // The chat belongs to the project that started it, and `ChatSessions` refuses another's.
  const project = deps.project ?? null;
  const { chats } = deps;
  return {
    "POST /api/chat": ({ context }) =>
      refusing(async () => {
        const body = await readBody(context.request);
        const create = typeof body === "object" && body !== null && !Array.isArray(body) ? parseCreate(body as Record<string, unknown>) : null;
        if (create !== null) return { status: 201, body: await chats.startCreate(create.app, create.slot, project) };
        const { loop, target } = parseStart(body);
        // The roster read is what refuses an unknown loop, and the same call
        // gives the checkout the chat runs in: a loop with no checkout has no
        // worktree to resume a session in, and is refused with that reason.
        const resolved = await targetFor(deps.dashboard, loop);
        const dashboard = await deps.dashboard();
        const started = chats.start(
          { name: resolved.loop, worktree: resolved.worktree, stopReason: stopReasonOf(dashboard, resolved.loop) },
          target,
          project,
          evidenceOf(dashboard, resolved.loop, target),
        );
        return { status: 201, body: started };
      }),
    "GET /api/chat/<id>": ({ params }) => refusing(async () => ({ body: chats.view(idOf(params), project) })),
    "DELETE /api/chat/<id>": ({ params }) =>
      refusing(async () => {
        chats.close(idOf(params), project);
        return { status: 204, body: null };
      }),
    "POST /api/chat/<id>/turn": ({ params, context }) =>
      refusing(async () => {
        const chat = idOf(params);
        const text = parseTurn(await readBody(context.request));
        // Asked again before EVERY Fix turn, not only at the switch: a loop
        // started again after the switch is a running loop, and a Fix turn
        // beside it is two writers in one worktree.
        if (chats.view(chat, project).mode === "fix") await requireStopped(chat, deps);
        chats.send(chat, text, project);
        return { status: 202, body: null };
      }),
    "GET /api/chat/<id>/events": ({ params, search, context }) =>
      refusing(async () => {
        const after = Number(search.get("after") ?? "0");
        if (!Number.isInteger(after) || after < 0) throw invalid("'after' must be a sequence number");
        return { body: await chats.waitSince(idOf(params), after, deps.pollMs ?? CHAT_POLL_MS, context.request.signal, project) };
      }),
    "POST /api/chat/<id>/mode": ({ params, context }) =>
      refusing(async () => {
        const chat = idOf(params);
        // A Create with agent chat has no loop: its mode is refused before
        // the body is read or any loop is looked up on the roster.
        if (chats.view(chat, project).create !== null) {
          throw createChatRefusal();
        }
        const mode = parseMode(await readBody(context.request));
        if (mode === "ask") return { body: chats.setMode(chat, "ask", "the operator went back to Ask", project) };
        await requireStopped(chat, deps);
        return { body: chats.setMode(chat, "fix", "the loop's supervisor is not running", project) };
      }),
    ...chain,
  };
}
