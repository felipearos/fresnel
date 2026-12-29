/**
 * The chat's button and its state, kept apart from the sheet that draws it. The
 * button stands on a halted or stopped loop's card, on a backlog ticket a loop
 * is stuck on, and on the Connectors page for a chat that writes a connector
 * (#167); a loop's page on a phone has it as the Ask row of its Controls sheet
 * instead (#1012). `chat-model.ts` decides where a chat is offered and with
 * which loop: for a stuck ticket, the one whose `<loop>-blocked` label it wears.
 *
 * `useTalk` and `useCreateChat` hold a chat for whoever shows the button: they
 * start it on the first open, follow its events while it exists, open or not,
 * and send its writes through the command module. `ChatSheet` here is
 * `chat-sheet.tsx`, loaded the first time a sheet opens.
 */
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";

import type { ChatCreate, ChatEventsPage, ChatMode, ChatView, HandbackResult, StartedChat, StopAndFixAnswer } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { apiPath } from "./project-model";
import { send } from "./command";
import { screenProject } from "./screen-project";
import { DialogLoading, lazyDialog } from "./lazy";
import { decodeAnswer, noticeText, type CommandError, type CommandPath, type Result } from "./command-model";
import { settleCommand } from "./form-draft-session";
import {
  beginConfirm,
  chatPaths,
  initialChat,
  modeBody,
  pageNeedsView,
  reduceChat,
  talkState,
  type ChatPending,
  type TalkState,
} from "./chat-model";

/** How long a failed poll waits before the next, so a down server is not hammered. */
const RETRY_MS = 3000;

/**
 * One GET of the chat's own state. Reads are not commands, so they stay a
 * plain fetch; the answer is decoded the way a command's is, so a refusal
 * carries the same `CommandError` (and its status, for the 404 → gone check).
 * Scoped to the chat's own project, not the one on screen (see `useChat`).
 */
async function readChat<T>(project: string | null, path: string, signal?: AbortSignal): Promise<Result<T | null, CommandError>> {
  const url = project === null ? path : apiPath(project, path);
  const response = await fetch(url, { cache: "no-store", ...(signal === undefined ? {} : { signal }) });
  return decodeAnswer<T>(response, signal);
}

/**
 * What a chat starts on: a loop's block (Talk), or a Create with agent chat
 * (#167), a fresh session in its own worktree that writes a Custom connector.
 */
export type ChatStart = { kind: "loop"; loop: string; ticket: number | null } | { kind: "create"; app: string; slot: ChatCreate["slot"] };

/** `POST /api/chat`'s body for a start: a loop's is unchanged since #251. */
function startBody(start: ChatStart): Record<string, unknown> {
  if (start.kind === "create") return { create: { app: start.app, slot: start.slot } };
  return start.ticket === null ? { loop: start.loop } : { loop: start.loop, ticket: start.ticket };
}

/**
 * The chat's state and the requests that move it. Held by whoever shows the
 * Talk button, not by the sheet, so the button can say a chat is answering or
 * has an answer waiting while the sheet is closed.
 */
function useChat(start: ChatStart, open: boolean, endOnUnmount = false) {
  const [state, dispatch] = useReducer(reduceChat, initialChat);
  const id = state.chat?.id ?? null;

  // A Create chat is ended when its holder unmounts (a new press replaces it,
  // or the operator leaves the page), so its agent never runs on unwatched.
  // A loop's chat is not: the server sweeps it, as before. Only an id the
  // server actually started is ended, so StrictMode's dev remount, which
  // unmounts before any start has answered, ends nothing; a start that
  // answers after the real unmount is ended as it lands.
  const held = useRef<string | null>(null);
  const mounted = useRef(true);
  // The project the chat was started in, fixed at mount. Every request the
  // chat makes (start, reads, turns, close) goes there: a project switch
  // re-points `screenProject()` while this chat can stay mounted (or before
  // its cleanup runs), and a request sent to the new project 404s and leaves
  // the agent running.
  const project = useRef(screenProject());
  useEffect(() => {
    held.current = id;
  }, [id]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!endOnUnmount || held.current === null) return;
      const chat = held.current;
      held.current = null;
      // Its failure is not shown: nobody is left to see it, and the server sweeps an orphan.
      void send<null>("/api/chat/<id>", undefined, { params: { id: chat }, project: project.current });
    };
  }, [endOnUnmount]);

  const refresh = useCallback(async (chat: string) => {
    try {
      const answer = await readChat<ChatView>(project.current, chatPaths.view(chat));
      if (answer.ok) {
        if (answer.value !== null) dispatch({ type: "view", view: answer.value });
      } else if (answer.error.status === 404) dispatch({ type: "connection", connection: "gone" });
    } catch {
      // The next poll says whether the server is there.
    }
  }, []);

  // Opened the first time: start the chat. Closing the sheet keeps it.
  // A refused start is not retried by itself: "Start a new chat" clears the
  // refusal, which is what runs this again.
  const starting = useRef(false);
  const refused = state.refusal !== null;
  // The body as a string, so a caller that builds `start` each render does
  // not re-run the effect.
  const body = JSON.stringify(startBody(start));
  useEffect(() => {
    if (!open || id !== null || starting.current || refused) return;
    starting.current = true;
    dispatch({ type: "pending", pending: "start" });
    (async () => {
      const answer = settleCommand(await send<StartedChat>("/api/chat", JSON.parse(body), { project: project.current }));
      starting.current = false;
      if (endOnUnmount && !mounted.current && answer.kind === "answered") {
        void send<null>("/api/chat/<id>", undefined, { params: { id: answer.value.id }, project: project.current });
        return;
      }
      // The start sends no abort signal, so a cancel here is the browser's own
      // abort: shown as a refusal, which offers a new start, since clearing the
      // wait alone would leave the sheet with no chat and nothing to retry.
      if (answer.kind !== "answered") dispatch({ type: "refused", error: answer.error });
      else dispatch({ type: "started", chat: answer.value });
    })();
  }, [open, id, body, refused, endOnUnmount]);

  // The stream, long-polled while the chat exists — open or not, so a turn
  // that finishes while the sheet is closed is there when it reopens.
  useEffect(() => {
    if (id === null) return;
    const controller = new AbortController();
    let after = 0;
    void refresh(id);
    (async () => {
      while (!controller.signal.aborted) {
        try {
          const answer = settleCommand(await readChat<ChatEventsPage>(project.current, chatPaths.events(id, after), controller.signal));
          // A cancelled read ends the stream only when this effect aborted it;
          // one the browser aborted by itself reconnects, as any failed read does.
          if (answer.kind === "cancelled") {
            if (controller.signal.aborted) return;
            throw new Error(noticeText(answer.error));
          }
          if (answer.kind === "refused") {
            if (answer.error.status === 404) {
              dispatch({ type: "connection", connection: "gone" });
              return;
            }
            throw new Error(noticeText(answer.error));
          }
          dispatch({ type: "page", page: answer.value });
          after = answer.value.next;
          if (pageNeedsView(answer.value)) void refresh(id);
          if (answer.value.status === "withheld" || answer.value.status === "closed") return;
        } catch {
          if (controller.signal.aborted) return;
          dispatch({ type: "connection", connection: "reconnecting" });
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
    return () => controller.abort();
  }, [id, refresh]);

  // Which Stop & fix wait is the live one. Each press takes a new
  // generation; "Stop waiting" and unmounting (leaving the page) bump it, so
  // an older loop parked in its pause cannot re-ask, write the state, or end
  // the newer wait. A ref, not state: it must land before the next re-ask,
  // not a render later.
  const stopGen = useRef(0);
  useEffect(
    () => () => {
      stopGen.current += 1;
    },
    [],
  );
  // One handback POST at a time: two quick presses both read the same
  // render's state, and the reducer alone cannot stop the second request.
  const confirming = useRef(false);

  /**
   * One write to the chat, with its refusal shown in the server's words; null
   * when it was refused or cancelled (a cancel only clears the wait). A write
   * whose route answers nothing (a turn's 202) asks with `empty`, so its empty
   * answer is the write landing rather than a refusal.
   */
  const request = useCallback(async <T,>(pending: ChatPending, path: CommandPath, chat: string, body: unknown, empty = false): Promise<{ data: T | null } | null> => {
    dispatch({ type: "pending", pending });
    const result = await send<T>(path, body, { params: { id: chat }, project: project.current });
    if (empty && result.ok && result.value === null) return { data: null };
    const answer = settleCommand(result);
    if (answer.kind === "answered") return { data: answer.value };
    dispatch(answer.kind === "cancelled" ? { type: "settled" } : { type: "refused", error: answer.error });
    return null;
  }, []);

  const actions = {
    send: async (text: string): Promise<boolean> => {
      if (id === null) return false;
      // The answer arrives on the stream, which is what holds the composer
      // while the agent is answering.
      const sent = await request<null>("turn", "/api/chat/<id>/turn", id, { text }, true);
      if (sent !== null) dispatch({ type: "sent" });
      return sent !== null;
    },
    mode: async (mode: ChatMode) => {
      if (id === null) return;
      const answer = await request<ChatView>("mode", "/api/chat/<id>/mode", id, modeBody(mode), true);
      if (answer === null) return;
      if (answer.data !== null) dispatch({ type: "view", view: answer.data });
      dispatch({ type: "settled" });
    },
    /**
     * Stop the loop and switch to Fix, waiting as long as it takes. Each
     * request waits out the server's window; a `pending` answer is asked
     * again (the server waits on the same stop, never sends a second) until
     * it switches, refuses, or the operator stops waiting.
     */
    stopAndFix: async () => {
      if (id === null) return;
      const gen = ++stopGen.current;
      const live = (): boolean => stopGen.current === gen;
      dispatch({ type: "stop-wait", on: true });
      while (live()) {
        const answer = await request<StopAndFixAnswer>("stop", "/api/chat/<id>/stop-and-fix", id, { confirm: true });
        // Refused, cancelled or empty: `request` has already said so.
        if (answer === null || answer.data === null) break;
        dispatch({ type: "stop-answer", answer: answer.data });
        if (answer.data.outcome !== "pending") break;
        // Each request already waited out the server's window; a pause keeps
        // a server that answers `pending` at once from being asked in a spin.
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
      // A newer wait owns the flag now; only the live one may clear it.
      if (live()) dispatch({ type: "stop-wait", on: false });
      void refresh(id);
    },
    stopWaiting: () => {
      stopGen.current += 1;
      dispatch({ type: "stop-wait", on: false });
    },
    /** End this chat and start another: what a withheld or swept chat leaves the operator. */
    restart: async () => {
      // Its failure is not shown: the chat is dropped either way, and the server sweeps an orphan.
      if (id !== null) await send<null>("/api/chat/<id>", undefined, { params: { id }, project: project.current });
      dispatch({ type: "reset" });
    },
    draft: async () => {
      if (id === null) return;
      dispatch({ type: "handback-open" });
      const answer = settleCommand(await send<{ draft: string }>("/api/chat/<id>/handback", { draft: true }, { params: { id }, project: project.current }));
      if (answer.kind === "answered") dispatch({ type: "drafted", text: answer.value.draft, note: null });
      // A cancelled draft opens the editor empty with no note: there is no failure to tell.
      else if (answer.kind === "cancelled") dispatch({ type: "drafted", text: "", note: null });
      else dispatch({ type: "drafted", text: "", note: `${noticeText(answer.error)} — write the decision yourself` });
    },
    /** Post the summary and resume: from the editor, or again (Retry) after a refused step. */
    confirm: async () => {
      const begun = id === null ? null : beginConfirm(state);
      if (id === null || begun === null || confirming.current) return;
      confirming.current = true;
      dispatch({ type: "confirm-begin" });
      const answer = settleCommand(await send<HandbackResult>("/api/chat/<id>/handback", { summary: begun.summary, confirm: true }, { params: { id }, project: project.current }));
      if (answer.kind === "answered") dispatch({ type: "handback-answer", result: answer.value });
      else if (answer.kind === "refused") dispatch({ type: "confirm-failed", error: answer.error });
      // A cancelled post goes back to the editor with the summary and no refusal.
      else dispatch({ type: "drafted", text: begun.summary, note: null });
      confirming.current = false;
      void refresh(id);
    },
  };

  return { state, dispatch, actions };
}

export type Chat = ReturnType<typeof useChat>;

/**
 * A Talk button and its chat: whether the sheet is open, the chat itself,
 * and what the button says about it. `seen` is the newest event the operator
 * had in front of them, so an answer that lands while the sheet is closed
 * shows on the button as unread.
 */
export function useTalk(loop: string, ticket: number | null) {
  return useChatButton({ kind: "loop", loop, ticket });
}

/**
 * The Add connector modal's Create with agent chat (#167), started when it is
 * first opened. The modal remounts it with a new `key` on each press, so every
 * press is a fresh session; a null `start` never starts one. Unlike a loop's
 * chat, it is ended (`DELETE /api/chat/<id>`) when it unmounts: the press
 * that replaces it, or leaving the page, would otherwise leave its agent
 * running with nobody to reopen it.
 */
export function useCreateChat(start: { app: string; slot: ChatCreate["slot"] } | null) {
  return useChatButton(start === null ? null : { kind: "create", app: start.app, slot: start.slot }, true);
}

/** A chat and its open flag; a null `start` is never started, even when opened. */
function useChatButton(start: ChatStart | null, endOnUnmount = false) {
  const [open, setOpen] = useState(false);
  const chat = useChat(start ?? { kind: "loop", loop: "", ticket: null }, open && start !== null, endOnUnmount);
  const newest = chat.state.events.at(-1)?.seq ?? 0;
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (open) setSeen(newest);
  }, [open, newest]);
  return { open, setOpen, chat, status: talkState(chat.state, open ? newest : seen) };
}

/*
 * The sheet renders Markdown (streamdown, micromark, parse5…), a few hundred
 * KB the page has no use for until a chat is opened, so it is its own chunk
 * (#119). Import it only through here: a static import of `./chat-sheet`
 * would pull it back into the entry. It is fetched the first time a sheet
 * opens: a page full of Talk buttons loads none of it, and once opened it
 * stays mounted, so closing it still animates out.
 */
export const ChatSheet = lazyDialog(() => import("./chat-sheet"), "ChatSheet", <DialogLoading label="Opening the chat…" />);

/** What the Talk button says, given its chat's state: short, since it sits in a narrow card. */
export function talkLabel(status: TalkState, idle: string): ReactNode {
  switch (status) {
    case "none":
      return idle;
    case "answering":
      return "Answering…";
    case "unread":
      return (
        <>
          <span className="size-1.5 shrink-0 rounded-full bg-status-info" aria-hidden="true" />
          New answer
        </>
      );
    case "open":
      return "Continue chat";
  }
}

/**
 * The Talk button. `label` is what it says before a chat exists; after, it
 * says how the chat stands. It never goes inside a link: a card that opens a
 * page is a `LinkCard`, which keeps its controls beside its link (#617).
 */
export function TalkButton({ onClick, label, status = "none", className }: { onClick: () => void; label: string; status?: TalkState; className?: string }) {
  return (
    <Button
      size="xs"
      variant="outline"
      className={cn("h-auto max-w-full whitespace-normal", status === "unread" && "border-status-info/60 text-status-info", className)}
      data-talk=""
      data-talk-state={status}
      onClick={onClick}
    >
      <MessageSquare /> {talkLabel(status, label)}
    </Button>
  );
}

/** Talk and its sheet together, for a place that is not itself a link (a stuck backlog row). */
export function Talk({ loop, ticket = null, live, className }: { loop: string; ticket?: number | null; live: boolean; className?: string }) {
  const talk = useTalk(loop, ticket);
  return (
    <>
      <TalkButton className={className} label={`Ask ${loop}`} status={talk.status} onClick={() => talk.setOpen(true)} />
      <ChatSheet chat={talk.chat} loop={loop} ticket={ticket} live={live} open={talk.open} onOpenChange={talk.setOpen} />
    </>
  );
}
