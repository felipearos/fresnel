/**
 * The unblocker chat panel's rules (spec #251, #256), pure so they are tested
 * without a browser: when Talk is offered, what the stream's events draw as,
 * and which of the panel's buttons may be pressed in which state.
 *
 * The server is the authority on every one of these. The panel only avoids
 * offering what the server would refuse anyway, and shows the server's own
 * reason when it refuses regardless: a Fix switch refused with 409 is a
 * message on the panel, not a button that silently did nothing.
 */
import type {
  ChatEvent,
  ChatEventsPage,
  ChatCreate,
  ChatMode,
  ChatStatus,
  ChatView,
  DashboardLoop,
  FrontierView,
  HandbackOutcome,
  HandbackResult,
  HandbackStep,
  StartedChat,
  StopAndFixAnswer,
} from "../contracts";
import { HANDBACK_STEPS } from "../contracts";
import type { CommandError } from "./command-model";

/* ----------------------------------------------------------- where Talk is */

/** The stop kinds a loop records when it parks itself on something a person has to settle. */
const HALTING_STATUSES: ReadonlySet<DashboardLoop["loopStatus"]> = new Set(["blocked", "failed", "interrupted"]);

/**
 * Whether a loop card offers Talk: the loop is halted or stopped, so there is
 * a finished iteration to fork and nobody is talking to it already.
 *
 * A live supervisor is never "halted", whatever its last stop reason says:
 * the chat forks a FINISHED session and never one in flight (spec #251's
 * non-goals). A stuck ticket of a running loop is still offered, from the
 * backlog's row (`blockingLoop`), where Stop & fix is the way into Fix.
 */
export function talkOnCard(entry: Pick<DashboardLoop, "present" | "worktree" | "supervisor" | "stopReason" | "stage" | "loopStatus">): boolean {
  if (!entry.present || entry.worktree === null) return false;
  if (entry.supervisor === "alive") return false;
  return entry.stopReason !== null || entry.stage === "stopped" || HALTING_STATUSES.has(entry.loopStatus);
}

/** `ralph-blocked` → `ralph`; anything that is not a block label → null. */
export function loopOfBlockLabel(label: string | null): string | null {
  if (label === null || !label.endsWith("-blocked")) return null;
  const loop = label.slice(0, -"-blocked".length);
  return loop === "" ? null : loop;
}

/**
 * The loop whose `<loop>-blocked` label a stuck ticket wears, when it is on
 * the roster: the loop a stuck row's Talk opens a chat with.
 *
 * A stuck reason carries no label of its own, so it is looked up wherever the
 * frontier names one — the stuck bucket, the blocked bucket, the ready groups
 * and the tree. A label naming a loop off the roster has no checkout to fork
 * a session in, so it offers no Talk rather than a chat the server refuses.
 */
export function blockingLoop(view: FrontierView, ticket: number, roster: readonly string[]): string | null {
  const labels: (string | null)[] = [
    ...view.stuck.filter((entry) => entry.number === ticket).map((entry) => entry.label),
    ...view.blocked.filter((entry) => entry.number === ticket).map((entry) => entry.stuck),
    ...view.ready.flatMap((group) => group.tickets.filter((entry) => entry.number === ticket).map((entry) => entry.stuck)),
    ...treeLabels(view, ticket),
  ];
  for (const label of labels) {
    const loop = loopOfBlockLabel(label);
    if (loop !== null && roster.includes(loop)) return loop;
  }
  return null;
}

function treeLabels(view: FrontierView, ticket: number): (string | null)[] {
  const found: (string | null)[] = [];
  const walk = (nodes: FrontierView["tree"][number]["roots"]): void => {
    for (const node of nodes) {
      if (node.number === ticket) found.push(node.stuck);
      walk(node.children);
    }
  };
  for (const group of view.tree) {
    if (group.spec?.number === ticket) found.push(group.spec.stuck);
    walk(group.roots);
  }
  return found;
}

/* --------------------------------------------------------------- the header */

const ITERATION_STAMP = /iter-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.log/;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The header's one line about where the chat's session came from, put as the
 * thing an operator judges the chat by: whether the agent remembers its run.
 *
 * `text` leads (does it remember?), `detail` says which run or why not, and
 * `title` keeps the whole record — the iteration's stamp and the session it
 * forks — for a hover, since it is what a bug report needs and nobody else.
 * The server names the iteration by its log (`iter-<stamp>.log → supervisor-<run>.log`);
 * its number is not on the wire, so the stamp it opened at identifies it.
 */
export function sourceLine(chat: Pick<StartedChat, "session" | "source" | "why">): { resumed: boolean; text: string; detail: string; title: string } {
  if (chat.session === null) {
    const why = chat.why ?? "the server gave no reason";
    return { resumed: false, text: "Starting fresh", detail: `no run to resume: ${why}`, title: `Fresh session — no resumable session: ${why}` };
  }
  const stamp = chat.source === null ? null : ITERATION_STAMP.exec(chat.source);
  const iteration = stamp === null ? "the halting iteration" : `iteration ${stamp[1]}-${stamp[2]}-${stamp[3]} ${stamp[4]}:${stamp[5]}:${stamp[6]} UTC`;
  const when = stamp === null ? "the halting iteration" : `${MONTHS[Number(stamp[2]) - 1] ?? stamp[2]} ${Number(stamp[3])}, ${stamp[4]}:${stamp[5]} UTC`;
  return {
    resumed: true,
    text: "Remembers its last run",
    detail: when,
    title: `Resumed from ${iteration} · forked from session ${chat.session.slice(0, 8)}`,
  };
}

/* ---------------------------------------------------------- the transcript */

/** One readable piece of an `agent` line: claude's stream-json, already redacted. */
export type AgentPiece =
  | { kind: "text"; text: string }
  /** `text` is the one-line summary; `input` the whole call, for the expanded card. */
  | { kind: "tool"; text: string; id: string | null; name: string; input: string }
  /** `text` is the first line; `full` the whole result, capped, for the expanded card. */
  | { kind: "tool-result"; text: string; error: boolean; id: string | null; full: string }
  /** `cost` (USD) and `ms` (the turn's wall time) when the CLI reported them, for the answer's footer. */
  | { kind: "result"; text: string; error: boolean; cost?: number; ms?: number }
  | { kind: "stderr"; text: string }
  | { kind: "raw"; text: string };

const firstLine = (text: string, max = 160): string => {
  const line = text.split("\n").find((part) => part.trim() !== "")?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** What a tool call was asked to do, in one short line: its command, path or pattern. */
function toolInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const fields = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "url", "query"]) {
    if (typeof fields[key] === "string") return firstLine(fields[key]);
  }
  return "";
}

/** The most of a tool's input or result an expanded card shows. */
export const TOOL_TEXT_MAX = 4000;

const capped = (text: string): string => (text.length > TOOL_TEXT_MAX ? `${text.slice(0, TOOL_TEXT_MAX - 1)}…` : text);

function resultBody(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { text: string } => typeof block === "object" && block !== null && typeof (block as { text?: unknown }).text === "string")
    .map((block) => block.text)
    .join("\n");
}

function resultText(content: unknown): string {
  return firstLine(resultBody(content));
}

function inputText(input: unknown): string {
  if (input === undefined) return "";
  try {
    return capped(JSON.stringify(input, null, 2));
  } catch {
    return "";
  }
}

const idOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * The pieces one `agent` event draws as. A line that is not stream-json — a
 * CLI that printed plain text, or a `[stderr]` line — is shown as it came,
 * because every byte of it has crossed the redactor. Bookkeeping (the
 * `system` init, thinking blocks) draws as nothing.
 */
export function agentPieces(line: string): AgentPiece[] {
  if (line.startsWith("[stderr] ")) return [{ kind: "stderr", text: line.slice("[stderr] ".length) }];
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return line.trim() === "" ? [] : [{ kind: "raw", text: line }];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [{ kind: "raw", text: line }];
  const fields = parsed as Record<string, unknown>;
  if (fields.type === "assistant" || fields.type === "user") {
    const content = (fields.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return [];
    const pieces: AgentPiece[] = [];
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue;
      const part = block as Record<string, unknown>;
      if (part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") {
        pieces.push({ kind: "text", text: part.text });
      } else if (part.type === "tool_use" && typeof part.name === "string") {
        const input = toolInput(part.input);
        pieces.push({ kind: "tool", text: input === "" ? part.name : `${part.name} · ${input}`, id: idOf(part.id), name: part.name, input: inputText(part.input) });
      } else if (part.type === "tool_result") {
        pieces.push({
          kind: "tool-result",
          text: resultText(part.content),
          error: part.is_error === true,
          id: idOf(part.tool_use_id),
          full: capped(resultBody(part.content)),
        });
      }
    }
    return pieces;
  }
  if (fields.type === "result") {
    const error = fields.is_error === true || (typeof fields.subtype === "string" && fields.subtype !== "success");
    const cost = typeof fields.total_cost_usd === "number" ? ` · $${fields.total_cost_usd.toFixed(2)}` : "";
    const piece: Extract<AgentPiece, { kind: "result" }> = { kind: "result", text: error ? `turn ended: ${String(fields.subtype ?? "error")}${cost}` : `turn finished${cost}`, error };
    if (typeof fields.total_cost_usd === "number") piece.cost = fields.total_cost_usd;
    if (typeof fields.duration_ms === "number" && fields.duration_ms >= 0) piece.ms = fields.duration_ms;
    return [piece];
  }
  return [];
}

/**
 * What an answer draws as: its pieces, with each tool call and the result
 * that answers it folded into one card. A result is matched to its call by
 * `tool_use_id`. A result with no call in this answer is dropped unless it
 * failed, which draws as a card of its own. A call with no result is running
 * while the answer is open, and done once its turn has ended.
 */
export type AnswerBlock =
  | Exclude<AgentPiece, { kind: "tool" } | { kind: "tool-result" }>
  | { kind: "tool"; summary: string; name: string; input: string; output: string | null; state: "running" | "done" | "error" };

export function answerBlocks(pieces: readonly AgentPiece[], open = false): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  const calls = new Map<string, Extract<AnswerBlock, { kind: "tool" }>>();
  for (const piece of pieces) {
    if (piece.kind === "tool") {
      const block: Extract<AnswerBlock, { kind: "tool" }> = { kind: "tool", summary: piece.text, name: piece.name, input: piece.input, output: null, state: "running" };
      if (piece.id !== null) calls.set(piece.id, block);
      blocks.push(block);
    } else if (piece.kind === "tool-result") {
      const call = piece.id === null ? undefined : calls.get(piece.id);
      if (call === undefined) {
        if (piece.error) blocks.push({ kind: "tool", summary: piece.text || "refused", name: "tool", input: "", output: piece.full, state: "error" });
        continue;
      }
      call.output = piece.full;
      call.state = piece.error ? "error" : "done";
    } else {
      blocks.push(piece);
    }
  }
  if (!open) for (const block of blocks) if (block.kind === "tool" && block.state === "running") block.state = "done";
  return blocks;
}

/** One tool call, as `answerBlocks` folds it. */
export type ToolBlock = Extract<AnswerBlock, { kind: "tool" }>;

/**
 * An answer as the transcript lays it out: prose, and the tool calls between
 * it gathered into one work log each, the way an agent's run reads in a
 * coding tool — what it did folded under what it said. The turn's `result`
 * line is taken out into `footer`: it is bookkeeping about the turn
 * (finished, what it cost), not part of the answer.
 */
export type AnswerSegment = Exclude<AnswerBlock, { kind: "tool" } | { kind: "result" }> | { kind: "work"; tools: ToolBlock[] };

export function answerSegments(blocks: readonly AnswerBlock[]): { segments: AnswerSegment[]; footer: Extract<AnswerBlock, { kind: "result" }> | null } {
  const segments: AnswerSegment[] = [];
  let footer: Extract<AnswerBlock, { kind: "result" }> | null = null;
  for (const block of blocks) {
    if (block.kind === "result") {
      footer = block;
      continue;
    }
    if (block.kind !== "tool") {
      segments.push(block);
      continue;
    }
    const last = segments.at(-1);
    if (last?.kind === "work") last.tools.push(block);
    else segments.push({ kind: "work", tools: [block] });
  }
  return { segments, footer };
}

/** What a tool call does, by its name: the verb a work log counts it under. */
export type ToolKind = "command" | "read" | "edit" | "search" | "web" | "task" | "other";

const TOOL_KINDS: Record<string, ToolKind> = {
  Bash: "command",
  BashOutput: "command",
  KillShell: "command",
  Read: "read",
  NotebookRead: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Grep: "search",
  Glob: "search",
  LS: "search",
  WebFetch: "web",
  WebSearch: "web",
  Task: "task",
  Agent: "task",
  TodoWrite: "task",
};

export const toolKind = (name: string): ToolKind => TOOL_KINDS[name] ?? "other";

const KIND_PHRASE: Record<ToolKind, [one: string, many: string]> = {
  command: ["Ran a command", "Ran # commands"],
  read: ["Read a file", "Read # files"],
  edit: ["Edited a file", "Edited # files"],
  search: ["Searched once", "Searched # times"],
  web: ["Looked something up", "Looked # things up"],
  task: ["Ran a task", "Ran # tasks"],
  other: ["Used a tool", "Used # tools"],
};

/**
 * A work log's one-line header: what the calls did, by kind, in the order
 * each kind first appears ("Ran 2 commands, read a file"), and how many
 * failed. Three kinds at most; the rest fold into "and N more".
 */
export function workSummary(tools: readonly Pick<ToolBlock, "name" | "state">[]): string {
  const counts = new Map<ToolKind, number>();
  for (const tool of tools) counts.set(toolKind(tool.name), (counts.get(toolKind(tool.name)) ?? 0) + 1);
  const phrases = [...counts].map(([kind, count]) => {
    const [one, many] = KIND_PHRASE[kind];
    return count === 1 ? one : many.replace("#", String(count));
  });
  const shown = phrases.slice(0, 3).map((phrase, index) => (index === 0 ? phrase : phrase.charAt(0).toLowerCase() + phrase.slice(1)));
  const rest = phrases.length - shown.length;
  const failed = tools.filter((tool) => tool.state === "error").length;
  return `${shown.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}${failed > 0 ? ` · ${failed} failed` : ""}`;
}

/**
 * The input an expanded tool row shows, or "" when its one line already says
 * all of it: a call with one field whose whole value is that line ("Ran git
 * status"). A multi-line command, a value cut to fit the line, or a call with
 * several fields keeps its input, so nothing a call was asked is hidden.
 */
export function expandedInput(input: string, line: string | null): string {
  if (line === null) return input;
  try {
    const parsed: unknown = JSON.parse(input);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return input;
    const values = Object.values(parsed);
    return values.length === 1 && values[0] === line ? "" : input;
  } catch {
    // Capped past its end: not whole JSON, so it is shown as it came.
    return input;
  }
}

/** What a failed call's expanded row says went wrong: its own words, or "refused" when it gave none. */
export const toolError = (output: string | null): string => (output === null || output.trim() === "" ? "refused" : output);

/**
 * The composer's text after a send the server refused: the question comes
 * back so it is not lost, unless the operator has started another one while
 * the send was out — that newer draft is theirs and stays.
 */
export const draftAfterRefusal = (current: string, sent: string): string => (current === "" ? sent : current);

/**
 * A duration the way a chat says it: "4s", "1m 12s", "2h 5m". Null for
 * anything that is not a duration (a missing or reversed clock).
 */
export function elapsedLabel(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * How long an answer took: the CLI's own figure when its result carried one,
 * else the stream's clock from the operator's line to the turn's end. Null
 * while it is still open, or when neither clock is there.
 */
export function answerTook(entry: Pick<Extract<Entry, { kind: "agent" }>, "started" | "ended" | "open">, footer: { ms?: number } | null): string | null {
  if (entry.open) return null;
  if (footer?.ms !== undefined) return elapsedLabel(footer.ms);
  if (entry.started === null || entry.ended === null) return null;
  return elapsedLabel(Date.parse(entry.ended) - Date.parse(entry.started));
}

export type StatusTone = "neutral" | "good" | "warn" | "bad" | "info";

/**
 * What the panel draws, in stream order.
 *
 * - `operator`: what the operator typed; `fix` when a `fix-turn` marker came
 *   ahead of it, so the badge says under which rails the turn ran.
 * - `seed`: the evidence the first turn sent, collapsed by default.
 * - `agent`: one turn's answer, every `agent` line up to the `turn-end`.
 * - `status`: `mode`, `stop`, `handback` and `withheld`, each a line of its own,
 *   but for a handback's draft or decision that went well, which draws nothing.
 */
export type Entry =
  | { kind: "operator"; seq: number; at: string; text: string; fix: boolean }
  | { kind: "seed"; seq: number; at: string; text: string }
  | { kind: "agent"; seq: number; at: string; pieces: AgentPiece[]; fix: boolean; open: boolean; started: string | null; ended: string | null }
  | { kind: "status"; seq: number; at: string; source: "mode" | "stop" | "handback" | "withheld"; tone: StatusTone; label: string; text: string };

const HANDBACK_TONE: Record<HandbackOutcome, StatusTone> = {
  asked: "info",
  confirmed: "info",
  done: "good",
  already: "neutral",
  skipped: "neutral",
  refused: "warn",
  failed: "bad",
};

export const HANDBACK_STEP_LABEL: Record<HandbackStep, string> = {
  draft: "Draft",
  decision: "Decision",
  worktree: "Worktree",
  comment: "Comment",
  label: "Label",
  journal: "Journal",
  restart: "Restart",
};

/** Fold the stream into what the panel draws. */
export function transcript(events: readonly ChatEvent[]): Entry[] {
  const entries: Entry[] = [];
  let fix = false;
  let answer: Extract<Entry, { kind: "agent" }> | null = null;
  // When the operator's newest line was sent: an answer's clock runs from
  // there, so its footer says how long the agent took, thinking included.
  let asked: string | null = null;
  const close = (at: string | null = null): void => {
    if (answer !== null) {
      answer.open = false;
      answer.ended = at;
    }
    answer = null;
  };
  for (const event of events) {
    switch (event.kind) {
      case "fix-turn":
        fix = true;
        break;
      case "operator":
        close();
        asked = event.at;
        entries.push({ kind: "operator", seq: event.seq, at: event.at, text: event.text, fix });
        break;
      case "seed":
        entries.push({ kind: "seed", seq: event.seq, at: event.at, text: event.text });
        break;
      case "agent": {
        if (answer === null) {
          answer = { kind: "agent", seq: event.seq, at: event.at, pieces: [], fix, open: true, started: asked, ended: null };
          entries.push(answer);
        }
        answer.pieces.push(...agentPieces(event.text));
        break;
      }
      case "turn-end":
        close(event.at);
        fix = false;
        break;
      case "withheld":
        close(event.at);
        fix = false;
        entries.push({ kind: "status", seq: event.seq, at: event.at, source: "withheld", tone: "bad", label: "Withheld", text: event.text });
        break;
      case "mode":
        entries.push({
          kind: "status",
          seq: event.seq,
          at: event.at,
          source: "mode",
          tone: event.mode === "fix" ? "warn" : "info",
          label: event.mode === "fix" ? "Fix" : "Ask",
          text: event.text,
        });
        break;
      case "stop":
        entries.push({ kind: "status", seq: event.seq, at: event.at, source: "stop", tone: "info", label: "Stop & fix", text: event.text });
        break;
      case "handback": {
        // The draft and the decision are summaries, and a summary is shown
        // whole where it is edited: a line saying only that one was drafted
        // or confirmed repeats the panel, so it is not drawn. One that failed
        // still is — that is news.
        const outcome = event.outcome ?? "done";
        const step = event.step ?? "draft";
        if ((step === "draft" || step === "decision") && (outcome === "asked" || outcome === "confirmed" || outcome === "done")) break;
        entries.push({
          kind: "status",
          seq: event.seq,
          at: event.at,
          source: "handback",
          tone: HANDBACK_TONE[outcome],
          label: `${HANDBACK_STEP_LABEL[step]} · ${outcome}`,
          text: event.text,
        });
        break;
      }
    }
  }
  return entries;
}

/**
 * Each step of the latest Unblock & resume, as the stream reports it: the
 * steps after the newest `decision`, the last word on each, in the order the
 * sequence runs them. Empty before any confirm.
 */
export function handbackProgress(events: readonly ChatEvent[]): { step: HandbackStep; outcome: HandbackOutcome; why: string }[] {
  let from = -1;
  events.forEach((event, at) => {
    if (event.kind === "handback" && event.step === "decision") from = at;
  });
  if (from === -1) return [];
  const last = new Map<HandbackStep, { outcome: HandbackOutcome; why: string }>();
  for (const event of events.slice(from + 1)) {
    if (event.kind !== "handback" || event.step === undefined || event.outcome === undefined) continue;
    last.set(event.step, { outcome: event.outcome, why: event.text });
  }
  return HANDBACK_STEPS.filter((step) => last.has(step)).map((step) => ({ step, ...last.get(step)! }));
}

/* --------------------------------------------------------------- the state */

export type ChatConnection = "connecting" | "open" | "reconnecting" | "gone";

/** What the operator is waiting on from the server, one request at a time. */
export type ChatPending = "start" | "turn" | "mode" | "stop" | "draft" | "confirm" | "close";

/**
 * Unblock & resume's own steps, on the page: ask for a draft, edit it, send
 * it. The panel lists what sending does beside the one button, so the list is
 * the confirm and there is no separate armed step. `refused`/`failed` keep
 * the text, so a dirty worktree cleaned up can be handed back again (Retry)
 * without retyping.
 */
export type HandbackStage =
  | { stage: "closed" }
  | { stage: "drafting" }
  | { stage: "editing"; text: string; note: string | null }
  | { stage: "sending"; text: string }
  | { stage: "answered"; text: string; result: HandbackResult };

export interface ChatState {
  connection: ChatConnection;
  chat: StartedChat | null;
  loop: string | null;
  ticket: number | null;
  mode: ChatMode;
  stopping: boolean;
  handingBack: boolean;
  status: ChatStatus | null;
  events: ChatEvent[];
  /** The sequence the next poll asks after. */
  next: number;
  /** The newest event held when the last turn was sent. */
  turnFrom: number;
  pending: ChatPending | null;
  /** The last write that failed: the server's refusal in its own words, or the page's own (`Network`, `LocalOnly`, `Malformed`). */
  refusal: CommandError | null;
  /** The last Stop & fix answer that did not switch: `pending`, `refused`, `unknown`. */
  stop: StopAndFixAnswer | null;
  /**
   * The panel re-asks Stop & fix by itself while the stop is pending, so the
   * operator is not the one pressing "keep waiting". Off when they stop
   * waiting, and once the wait settles either way.
   */
  stopWait: boolean;
  /** The newest event held when this Stop & fix began: its progress counts from the first `stop` after it, not an older one's. */
  stopFrom: number;
  handback: HandbackStage;
}

export const initialChat: ChatState = {
  connection: "connecting",
  chat: null,
  loop: null,
  ticket: null,
  mode: "ask",
  stopping: false,
  handingBack: false,
  status: null,
  events: [],
  next: 0,
  turnFrom: 0,
  pending: null,
  refusal: null,
  stop: null,
  stopWait: false,
  stopFrom: 0,
  handback: { stage: "closed" },
};

export type ChatAction =
  | { type: "started"; chat: StartedChat }
  | { type: "view"; view: ChatView }
  | { type: "page"; page: ChatEventsPage }
  | { type: "connection"; connection: ChatConnection }
  | { type: "pending"; pending: ChatPending }
  | { type: "refused"; error: CommandError }
  | { type: "settled" }
  /** A turn was taken (202): the agent is answering until the stream says otherwise. */
  | { type: "sent" }
  | { type: "reset" }
  | { type: "stop-answer"; answer: StopAndFixAnswer }
  | { type: "stop-wait"; on: boolean }
  | { type: "confirm-begin" }
  | { type: "confirm-failed"; error: CommandError }
  | { type: "handback-open" }
  | { type: "drafted"; text: string; note: string | null }
  | { type: "handback-edit"; text: string }
  | { type: "handback-answer"; result: HandbackResult }
  | { type: "handback-close" };

/** Events after the newest held, in order: a re-delivered page or a view never doubles a line. */
function merge(held: ChatEvent[], incoming: readonly ChatEvent[]): ChatEvent[] {
  const last = held.at(-1)?.seq ?? 0;
  const fresh = incoming.filter((event) => event.seq > last);
  return fresh.length === 0 ? held : held.concat(fresh);
}

export function reduceChat(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "started":
      return { ...state, chat: action.chat, pending: null, refusal: null };
    case "view": {
      const { view } = action;
      const events = merge(state.events, view.events);
      return {
        ...state,
        chat: { id: view.id, session: view.session, source: view.source, why: view.why, outline: view.outline, create: view.create },
        loop: view.loop,
        ticket: view.ticket,
        mode: view.mode,
        stopping: view.stopping,
        handingBack: view.handingBack,
        status: view.status,
        events,
        next: Math.max(state.next, events.at(-1)?.seq ?? 0),
      };
    }
    case "page": {
      const events = merge(state.events, action.page.events);
      // A `mode` event is the mode now in force, so the pill follows the
      // stream without waiting on the next view.
      const moded = [...action.page.events].reverse().find((event) => event.mode !== undefined);
      return {
        ...state,
        connection: "open",
        events,
        next: Math.max(state.next, action.page.next),
        status: action.page.status,
        mode: moded?.mode ?? state.mode,
      };
    }
    case "connection":
      return { ...state, connection: action.connection };
    case "pending": {
      const newest = state.events.at(-1)?.seq ?? 0;
      return {
        ...state,
        pending: action.pending,
        refusal: null,
        turnFrom: action.pending === "turn" ? newest : state.turnFrom,
        // A re-ask of the same stop keeps counting from where it began.
        stopFrom: action.pending === "stop" && !state.stopping ? newest : state.stopFrom,
      };
    }
    case "refused":
      return { ...state, pending: null, refusal: action.error };
    case "settled":
      return { ...state, pending: null };
    case "sent": {
      // Unless the stream already carried the turn's end: a quick answer's
      // page can land before the 202 does, and must not be overwritten.
      const ended = state.events.some((event) => event.seq > state.turnFrom && (event.kind === "turn-end" || event.kind === "withheld"));
      return { ...state, pending: null, status: state.status === "idle" && !ended ? "running" : state.status };
    }
    case "reset":
      return initialChat;
    case "confirm-begin":
      return beginConfirm(state)?.state ?? state;
    case "confirm-failed":
      return confirmFailed(state, action.error);
    case "stop-answer":
      return {
        ...state,
        pending: null,
        mode: action.answer.mode,
        stopping: action.answer.stopping,
        stop: action.answer.outcome === "fix" ? null : action.answer,
        stopWait: action.answer.outcome === "pending" && state.stopWait,
      };
    case "stop-wait":
      return { ...state, stopWait: action.on };
    case "handback-open":
      return { ...state, handback: { stage: "drafting" }, pending: "draft", refusal: null };
    case "drafted":
      return { ...state, pending: null, handback: { stage: "editing", text: action.text, note: action.note } };
    case "handback-edit":
      return state.handback.stage === "editing" || state.handback.stage === "answered"
        ? { ...state, handback: { stage: "editing", text: action.text, note: null } }
        : state;
    case "handback-answer":
      return {
        ...state,
        pending: null,
        handback: { stage: "answered", text: "text" in state.handback ? state.handback.text : "", result: action.result },
      };
    case "handback-close":
      return { ...state, handback: { stage: "closed" } };
  }
}

/**
 * The send a confirmed handback carries, with the stage moved to `sending`:
 * from the editor, or again from a refused or failed answer (Retry), with
 * the same text. Never an empty summary, and never twice at once.
 */
export function beginConfirm(state: ChatState): { state: ChatState; summary: string } | null {
  const stage = state.handback;
  if (stage.stage !== "editing" && !(stage.stage === "answered" && stage.result.outcome !== "resumed")) return null;
  const summary = stage.text.trim();
  if (summary === "") return null;
  return { state: { ...state, pending: "confirm", refusal: null, handback: { stage: "sending", text: stage.text } }, summary };
}

/** Restore the editor after a confirm the server refused outright (a 4xx/5xx, not a step). */
export function confirmFailed(state: ChatState, error: CommandError): ChatState {
  const text = "text" in state.handback ? state.handback.text : "";
  return { ...state, pending: null, refusal: error, handback: { stage: "editing", text, note: null } };
}

/* ------------------------------------------------------------- the buttons */

export interface Control {
  enabled: boolean;
  /** Why it is not, in the operator's terms; null when it is. */
  why: string | null;
}

export interface ChatControls {
  composer: Control;
  /** Switch to Fix: confirmed first, refused by the server with its reason while the loop runs. */
  fix: Control;
  /** Back to Ask: always allowed, unconfirmed. */
  ask: Control;
  /** Shown only while the loop's supervisor is alive, the chat is in Ask and no stop is out yet. */
  stopAndFix: Control & { shown: boolean };
  /** Why Fix is locked on a running loop, said under the mode switch rather than only on hover; null otherwise. */
  fixHint: string | null;
  unblock: Control;
  /**
   * Post & resume and Retry, once the summary is written: held while a turn
   * or another request is in flight, which the server refuses a handback
   * during (409) — the operator may have asked the agent about dirty files.
   */
  post: Control;
  /**
   * The Ask / Fix switch and the Unblock & resume controls are drawn at all:
   * false on a Create with agent chat (#167), which runs under the
   * orchestrator's rails throughout and has no loop to stop or hand back to —
   * the server refuses `/mode`, `/stop-and-fix` and `/handback` on it.
   */
  modeShown: boolean;
  handbackShown: boolean;
  /** Unblock & resume is waiting for the agent's first answer, which the panel says in words under it. */
  unblockNeedsChat: boolean;
  /** The chat cannot go on (withheld, closed, swept, or never started): the panel offers a new one instead of a composer. */
  ended: boolean;
  /** A one-line status the panel shows above the composer, or null. */
  banner: { tone: StatusTone; text: string } | null;
}

const on: Control = { enabled: true, why: null };
const off = (why: string): Control => ({ enabled: false, why });

/**
 * Which buttons may be pressed, given the chat and whether the loop's
 * supervisor is alive (`live`, from the dashboard's own poll). `create` says
 * the chat is a Create with agent one before the server's answer does
 * (`state.chat.create`), so its sheet never draws a loop's controls.
 *
 * One request at a time: a turn, a mode switch, a stop or a handback in
 * flight disables the rest, as the server would refuse them (409) anyway.
 */
export function chatControls(state: ChatState, live: boolean, create = false): ChatControls {
  // A create chat never switches mode or stops a loop: what is left (the
  // composer, a busy or ended chat) is a stopped loop's chat in Ask.
  if (create || (state.chat?.create ?? null) !== null) return createControls(loopControls({ ...state, mode: "ask", stopping: false }, false));
  return loopControls(state, live);
}

function loopControls(state: ChatState, live: boolean): ChatControls {
  const endedWhy =
    state.status === "withheld"
      ? "the chat's output was withheld; start a new one"
      : state.status === "closed" || state.connection === "gone"
        ? "this chat has ended; start a new one"
        : state.chat === null
          ? state.refusal !== null
            ? "the chat could not start; start a new one"
            : "the chat is starting"
          : null;
  const busy =
    state.pending === "turn" || state.status === "running"
      ? "the agent is answering"
      : state.pending === "stop"
        ? "stopping — waiting for the iteration boundary"
        : state.handingBack || state.pending === "confirm"
          ? "handing back to the loop"
          : state.pending === "draft"
            ? "drafting the decision summary"
            : state.pending !== null
              ? "waiting on the server"
              : null;
  const blocked = endedWhy ?? busy;
  const ended = state.status === "withheld" || state.status === "closed" || state.connection === "gone" || (state.chat === null && state.refusal !== null);
  const loop = state.loop ?? "the loop";

  const fixWhileLive = state.mode === "fix" && live ? "the loop is running again: Fix needs a stopped loop — go back to Ask, or Stop & fix" : null;
  const composer = blocked !== null ? off(blocked) : fixWhileLive !== null ? off(fixWhileLive) : on;

  const fix =
    state.mode === "fix"
      ? off("the chat is in Fix")
      : blocked !== null
        ? off(blocked)
        : state.stopping
          ? off("a Stop & fix is waiting on the iteration boundary")
          : live
            ? off("the loop is running: Fix needs a stopped loop — use Stop & fix")
            : on;
  const ask = state.mode === "ask" ? off("the chat is in Ask") : blocked !== null ? off(blocked) : on;

  // Once a stop is out, the progress card (`stopProgress`) stands in for the button.
  const stopOut = state.pending === "stop" || state.stopping;
  const stopAndFix = {
    shown: state.mode === "ask" && live && !stopOut,
    ...(blocked !== null ? off(blocked) : on),
  };
  const fixHint =
    state.mode === "ask" && live && !stopOut && endedWhy === null
      ? `Fix needs a stopped loop, and ${loop} is running. Stop & fix stops it after its current iteration.`
      : null;

  // Unblock & resume drafts its summary from the conversation, so there has
  // to be one: an agent turn that ended. Before that the draft would be the
  // agent guessing from the seed alone.
  const answered = state.events.some((event) => event.kind === "turn-end");
  const unblockNeedsChat = blocked === null && !answered;
  const unblock =
    blocked !== null
      ? off(blocked)
      : unblockNeedsChat
        ? off("chat first: the decision summary is drafted from the conversation")
        : state.handback.stage !== "closed" && state.handback.stage !== "answered"
          ? off("the decision is being written")
          : on;

  // A pending stop is the progress card's to show; the banner says only how
  // a stop ended when it did not switch.
  const banner: ChatControls["banner"] =
    state.stop !== null && state.stop.outcome !== "pending" && !stopOut
      ? { tone: "warn", text: `Stop & fix ${state.stop.outcome}: ${state.stop.why}. Still in Ask.` }
      : fixWhileLive !== null
        ? { tone: "warn", text: fixWhileLive }
        : null;

  const post = blocked !== null ? off(blocked) : on;

  return { composer, fix, ask, stopAndFix, fixHint, unblock, post, unblockNeedsChat, ended, banner, modeShown: true, handbackShown: true };
}

/** What a Create with agent chat refuses: everything that needs a loop. */
const CREATE_WHY = "a Create with agent chat has no loop to stop or hand back to";

/** A loop chat's controls with the loop's own taken away: only the composer and a new chat remain. */
function createControls(controls: ChatControls): ChatControls {
  return {
    ...controls,
    fix: off(CREATE_WHY),
    ask: off(CREATE_WHY),
    stopAndFix: { shown: false, ...off(CREATE_WHY) },
    fixHint: null,
    unblock: off(CREATE_WHY),
    post: off(CREATE_WHY),
    unblockNeedsChat: false,
    modeShown: false,
    handbackShown: false,
  };
}

/**
 * A Create with agent chat's header (#167): the title the modal gave it (or
 * the server's), and once started, where it runs. Null `detail` until the
 * server has made the worktree.
 */
export function createHeader(create: { title: string }, started: ChatCreate | null): { title: string; detail: string | null; note: string } {
  return {
    title: started?.title ?? create.title,
    detail:
      started === null
        ? null
        : `Fresh session on ${started.model ?? "the host's default model"} in its clone ${started.worktree} on branch ${started.branch}.`,
    note: "Nothing it writes is active until its PR is merged.",
  };
}

/**
 * The card a Stop & fix shows while the loop finishes its iteration: since
 * when (the stream's `stop` event), and whether the panel is still waiting by
 * itself. Null when no stop is out.
 */
export function stopProgress(state: ChatState, nowMs: number): { since: string | null; elapsed: string | null; waiting: boolean } | null {
  if (state.pending !== "stop" && !state.stopping) return null;
  const since = state.events.find((event) => event.kind === "stop" && event.seq > state.stopFrom)?.at ?? null;
  const ms = since === null ? Number.NaN : nowMs - Date.parse(since);
  const elapsed = Number.isNaN(ms) || ms < 0 ? null : ms < 60_000 ? `${Math.floor(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m`;
  return { since, elapsed, waiting: state.pending === "stop" || state.stopWait };
}

/**
 * What the Talk button says about a chat while its sheet is closed: none
 * yet, the agent answering, an answer the operator has not seen (anything
 * newer than `seen`, the newest event they had in view), or open and read.
 */
export type TalkState = "none" | "answering" | "unread" | "open";

export function talkState(state: ChatState, seen: number): TalkState {
  // An ended chat cannot be continued: the button offers what it did before
  // one existed, and the sheet then offers a new chat.
  if (state.chat === null || chatControls(state, false).ended) return "none";
  if (state.pending === "turn" || state.status === "running") return "answering";
  const newest = [...state.events].reverse().find((event) => event.kind === "agent" || event.kind === "turn-end" || event.kind === "withheld");
  return newest !== undefined && newest.seq > seen ? "unread" : "open";
}

/* ------------------------------------------------------------ the requests */

/**
 * The paths the panel reads, relative to the project; `api()` scopes them.
 * Its writes are `command-model.ts` routes, sent through `send`.
 */
export const chatPaths = {
  view: (id: string) => `/api/chat/${encodeURIComponent(id)}`,
  events: (id: string, after: number) => `/api/chat/${encodeURIComponent(id)}/events?after=${after}`,
};

/** The body each mode switch sends: Fix carries the server's `confirm`. */
export const modeBody = (mode: ChatMode): Record<string, unknown> => (mode === "fix" ? { mode, confirm: true } : { mode });

/** Whether a page carries something the view has and the stream does not: `stopping`, `handingBack`. */
export const pageNeedsView = (page: ChatEventsPage): boolean =>
  page.events.some((event) => event.kind === "stop" || event.kind === "handback" || event.kind === "mode" || event.kind === "withheld");
