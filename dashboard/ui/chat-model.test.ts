// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ChatEvent, DashboardLoop, FrontierView, HandbackResult, StopAndFixAnswer } from "../contracts";
import {
  agentPieces,
  beginConfirm,
  blockingLoop,
  chatControls,
  confirmFailed,
  createHeader,
  handbackProgress,
  initialChat,
  loopOfBlockLabel,
  modeBody,
  pageNeedsView,
  reduceChat,
  sourceLine,
  stopProgress,
  talkOnCard,
  talkState,
  transcript,
  answerBlocks,
  answerSegments,
  answerTook,
  draftAfterRefusal,
  elapsedLabel,
  expandedInput,
  toolError,
  toolKind,
  workSummary,
  TOOL_TEXT_MAX,
  type ChatAction,
  type ChatState,
} from "./chat-model";
import { readTickets, type Tickets } from "./ticket-read";

const apply = (state: ChatState, ...actions: ChatAction[]): ChatState => actions.reduce(reduceChat, state);

let seq = 0;
const event = (kind: ChatEvent["kind"], text = "", extra: Partial<ChatEvent> = {}): ChatEvent => ({
  seq: ++seq,
  at: "2026-10-07T10:00:00.000Z",
  kind,
  text,
  ...extra,
});

/** A chat that has started and been read once: idle, in Ask. */
const ready = (overrides: Partial<ChatState> = {}): ChatState => ({
  ...initialChat,
  connection: "open",
  chat: { id: "c1", session: "abcdef12-3456", source: "iter-20261007T105001.log → supervisor-run.log", why: null, outline: [], create: null },
  loop: "remo",
  ticket: 1040,
  status: "idle",
  ...overrides,
});

const card = (overrides: Partial<Parameters<typeof talkOnCard>[0]> = {}): Parameters<typeof talkOnCard>[0] => ({
  present: true,
  worktree: "/w/remo",
  supervisor: "dead",
  stopReason: { kind: "blocked", why: "the gate failed three times", at: "2026-10-07T09:00:00Z" } as DashboardLoop["stopReason"],
  stage: "stopped",
  loopStatus: "blocked",
  ...overrides,
});

describe("when Talk shows on a loop card", () => {
  it("shows on a halted loop: a stop reason and no supervisor", () => {
    expect(talkOnCard(card())).toBe(true);
    expect(talkOnCard(card({ stopReason: null, stage: "stopped", loopStatus: "completed" }))).toBe(true);
    expect(talkOnCard(card({ stopReason: null, stage: null, loopStatus: "failed" }))).toBe(true);
    expect(talkOnCard(card({ supervisor: "unknown" }))).toBe(true);
  });

  it("does not show on a running loop, whatever its last stop reason says", () => {
    expect(talkOnCard(card({ supervisor: "alive", loopStatus: "running", stage: "iteration" }))).toBe(false);
    expect(talkOnCard(card({ supervisor: "alive" }))).toBe(false);
  });

  it("does not show on an idle loop with nothing halted, nor on a loop with no checkout", () => {
    expect(talkOnCard(card({ stopReason: null, stage: null, loopStatus: "idle" }))).toBe(false);
    expect(talkOnCard(card({ present: false }))).toBe(false);
    expect(talkOnCard(card({ worktree: null }))).toBe(false);
  });
});

const frontier = (overrides: Partial<FrontierView> = {}): FrontierView => ({
  ready: [],
  occupied: [],
  specs: [],
  inFlight: [],
  blocked: [],
  gates: [],
  stuck: [],
  tree: [],
  stuckReasons: [],
  untriaged: [],
  triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
  human: [],
  dropped: [],
  ...overrides,
});

describe("when Talk shows on a stuck-ticket row", () => {
  const ticketsOf = (view: FrontierView): Tickets => readTickets({ view, prs: null }, { tracker: "github", loops: [], nowMs: 0 });

  it("reads the loop off its block label", () => {
    expect(loopOfBlockLabel("ralph-blocked")).toBe("ralph");
    expect(loopOfBlockLabel("pr-medic-blocked")).toBe("pr-medic");
    expect(loopOfBlockLabel("-blocked")).toBeNull();
    expect(loopOfBlockLabel("ready-for-agent")).toBeNull();
    expect(loopOfBlockLabel(null)).toBeNull();
  });

  it("targets the blocking loop, wherever the frontier names the label", () => {
    const tickets = ticketsOf(frontier({
      stuck: [{ number: 1040, title: "Import CSV", label: "remo-blocked" }],
      blocked: [{ number: 1080, title: "Fade", blockers: [1073], stuck: "rafa-blocked" }],
      ready: [{ spec: null, staffingGroup: null, waiting: 0, tickets: [{ number: 1090, title: "x", frees: 0, stuck: "ralph-blocked" }] }],
      tree: [
        {
          spec: null,
          under: null,
          subSpecs: [],
          total: 1,
          complete: false,
          specStillOpen: false,
          roots: [
            {
              number: 1, title: "root", state: "open", stuck: null, detail: null, otherBlockers: [], heldBy: null, frees: 0, human: null,
              children: [{ number: 1219, title: "Region", state: "open", stuck: "rafa-blocked", detail: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [] }],
            },
          ],
        },
      ],
    }));
    const roster = ["ralph", "rafa", "remo"];
    expect(blockingLoop(tickets, 1040, roster)).toBe("remo");
    expect(blockingLoop(tickets, 1080, roster)).toBe("rafa");
    expect(blockingLoop(tickets, 1090, roster)).toBe("ralph");
    expect(blockingLoop(tickets, 1219, roster)).toBe("rafa");
  });

  it("targets the loop that blocked a spec heading a tree group", () => {
    const spec = { number: 1200, title: "Regions", state: "open" as const, detail: null, stuck: "rafa-blocked", blockers: [] };
    const tickets = ticketsOf(frontier({ tree: [{ spec, under: null, subSpecs: [], total: 0, complete: false, specStillOpen: true, roots: [] }] }));
    expect(blockingLoop(tickets, 1200, ["ralph", "rafa"])).toBe("rafa");
  });

  it("offers no Talk for a loop off the roster or a ticket with no block label", () => {
    const tickets = ticketsOf(frontier({ stuck: [{ number: 1040, title: "Import CSV", label: "gone-blocked" }] }));
    expect(blockingLoop(tickets, 1040, ["ralph"])).toBeNull();
    expect(blockingLoop(tickets, 9999, ["ralph"])).toBeNull();
  });
});

describe("the source header", () => {
  it("says which iteration a resumed chat forked", () => {
    expect(sourceLine({ session: "abcdef12-3456-7890", source: "iter-20261007T105001.log → supervisor-run.log", why: null })).toEqual({
      resumed: true,
      text: "Remembers its last run",
      detail: "Oct 7, 10:50 UTC",
      title: "Resumed from iteration 2026-10-07 10:50:01 UTC · forked from session abcdef12",
    });
  });

  it("says why a fresh session had nothing to resume", () => {
    expect(sourceLine({ session: null, source: null, why: "no stop reason recorded" })).toEqual({
      resumed: false,
      text: "Starting fresh",
      detail: "no run to resume: no stop reason recorded",
      title: "Fresh session — no resumable session: no stop reason recorded",
    });
  });
});

describe("the transcript", () => {
  it("draws each event kind distinctly, and badges the turn after a fix-turn", () => {
    const events = [
      event("seed", "```operator-chat\nevidence\n```"),
      event("operator", "why are you blocked?"),
      event("agent", JSON.stringify({ type: "system", subtype: "init", session_id: "fork-1" })),
      event("agent", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "The gate failed." }] } })),
      event("turn-end"),
      event("mode", "Fix mode: the loop's executor rails — the supervisor is not running", { mode: "fix" }),
      event("fix-turn", "runs under the executor's rails in /w/remo", { mode: "fix" }),
      event("operator", "fix the test"),
      event("agent", JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "a.ts" } }] } })),
      event("turn-end"),
      event("stop", "stopping — waiting for the iteration boundary", { mode: "ask" }),
      event("handback", "summary drafted", { step: "draft", outcome: "done" }),
      event("handback", "summary confirmed", { step: "decision", outcome: "confirmed" }),
      event("handback", "comment posted", { step: "comment", outcome: "done" }),
      event("withheld", "output withheld: the redactor exited"),
    ];
    const entries = transcript(events);
    expect(entries.map((entry) => entry.kind)).toEqual(["seed", "operator", "agent", "status", "operator", "agent", "status", "status", "status"]);
    expect(entries[1]).toMatchObject({ kind: "operator", fix: false });
    expect(entries[2]).toMatchObject({ kind: "agent", pieces: [{ kind: "text", text: "The gate failed." }], open: false, fix: false });
    expect(entries[3]).toMatchObject({ kind: "status", source: "mode", label: "Fix", tone: "warn" });
    expect(entries[4]).toMatchObject({ kind: "operator", text: "fix the test", fix: true });
    expect(entries[5]).toMatchObject({ kind: "agent", fix: true, pieces: [{ kind: "tool", text: "Edit · a.ts" }] });
    expect(entries[6]).toMatchObject({ source: "stop", label: "Stop & fix" });
    expect(entries[7]).toMatchObject({ source: "handback", label: "Comment · done", tone: "good" });
    expect(entries[8]).toMatchObject({ source: "withheld", tone: "bad" });
    // A drafted or confirmed summary is shown where it is edited, not as a line; a failed draft is.
    expect(transcript([event("handback", "draft failed", { step: "draft", outcome: "failed" })])).toMatchObject([{ label: "Draft · failed", tone: "bad" }]);
  });

  it("folds each tool call and its result into one card", () => {
    const call = (id: string, name: string, input: unknown) =>
      agentPieces(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } }));
    const result = (id: string, content: unknown, isError = false) =>
      agentPieces(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] } }));
    const pieces = [
      ...agentPieces(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Looking." }] } })),
      ...call("t1", "Bash", { command: "git status" }),
      ...call("t2", "Read", { file_path: "a.ts" }),
      ...result("t1", [{ type: "text", text: "clean\nnothing to commit" }]),
      ...result("t2", "denied", true),
      ...call("t3", "Grep", { pattern: "x" }),
      ...result("orphan", "fine"),
      ...result("orphan-error", "boom", true),
    ];
    expect(answerBlocks(pieces, true)).toEqual([
      { kind: "text", text: "Looking." },
      { kind: "tool", summary: "Bash · git status", name: "Bash", input: '{\n  "command": "git status"\n}', output: "clean\nnothing to commit", state: "done" },
      { kind: "tool", summary: "Read · a.ts", name: "Read", input: '{\n  "file_path": "a.ts"\n}', output: "denied", state: "error" },
      { kind: "tool", summary: "Grep · x", name: "Grep", input: '{\n  "pattern": "x"\n}', output: null, state: "running" },
      { kind: "tool", summary: "boom", name: "tool", input: "", output: "boom", state: "error" },
    ]);
    // Once the turn has ended, a call that never answered is no longer running.
    expect(answerBlocks(pieces).find((block) => block.kind === "tool" && block.name === "Grep")).toMatchObject({ state: "done", output: null });
  });

  it("caps a tool's input and result for the expanded card", () => {
    const [piece] = agentPieces(
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "y".repeat(TOOL_TEXT_MAX + 50) }] } }),
    );
    expect(piece).toMatchObject({ kind: "tool-result" });
    expect((piece as { full: string }).full).toHaveLength(TOOL_TEXT_MAX);
  });

  it("keeps an answer open until its turn ends", () => {
    const entries = transcript([event("operator", "hi"), event("agent", "plain text from the CLI")]);
    expect(entries[1]).toMatchObject({ kind: "agent", open: true, pieces: [{ kind: "raw", text: "plain text from the CLI" }], ended: null });
  });

  it("clocks an answer from the operator's line to its turn's end", () => {
    const at = (iso: string) => ({ at: iso });
    const entries = transcript([
      event("operator", "hi", at("2026-10-07T10:00:00.000Z")),
      event("agent", "thinking", at("2026-10-07T10:00:03.000Z")),
      event("turn-end", "", at("2026-10-07T10:01:15.000Z")),
    ]);
    expect(entries[1]).toMatchObject({ kind: "agent", started: "2026-10-07T10:00:00.000Z", ended: "2026-10-07T10:01:15.000Z" });
    const answer = entries[1] as Extract<(typeof entries)[number], { kind: "agent" }>;
    expect(answerTook(answer, null)).toBe("1m 15s");
    // The CLI's own figure wins when its result carried one.
    expect(answerTook(answer, { ms: 4200 })).toBe("4s");
    expect(answerTook({ ...answer, open: true }, null)).toBeNull();
    expect(answerTook({ ...answer, started: null }, null)).toBeNull();
  });

  it("gathers the tool calls between prose into one work log, and takes the result out as the footer", () => {
    const tool = (name: string, state: "running" | "done" | "error" = "done") => ({ kind: "tool" as const, summary: name, name, input: "", output: null, state });
    const { segments, footer } = answerSegments([
      { kind: "text", text: "Looking." },
      tool("Bash"),
      tool("Read"),
      { kind: "text", text: "Found it." },
      tool("Edit", "error"),
      { kind: "result", text: "turn finished · $0.04", error: false, cost: 0.04 },
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["text", "work", "text", "work"]);
    expect(segments[1]).toMatchObject({ tools: [{ name: "Bash" }, { name: "Read" }] });
    expect(footer).toMatchObject({ cost: 0.04 });
    expect(answerSegments([{ kind: "text", text: "hi" }]).footer).toBeNull();
  });

  it("says what a work log did, by kind, in the order each kind first appears", () => {
    const calls = (...names: string[]) => names.map((name) => ({ name, state: "done" as const }));
    expect(workSummary(calls("Bash"))).toBe("Ran a command");
    expect(workSummary(calls("Bash", "Read", "Bash", "Read", "Read"))).toBe("Ran 2 commands, read 3 files");
    expect(workSummary(calls("Grep", "Edit", "WebFetch", "Task", "mcp__x"))).toBe("Searched once, edited a file, looked something up, and 2 more");
    expect(workSummary([{ name: "Edit", state: "error" }, { name: "Edit", state: "done" }])).toBe("Edited 2 files · 1 failed");
    expect(toolKind("MultiEdit")).toBe("edit");
    expect(toolKind("mcp__github__create_issue")).toBe("other");
  });

  it("hides a tool's input only when its row already shows all of it", () => {
    const one = (value: string) => JSON.stringify({ command: value }, null, 2);
    expect(expandedInput(one("git status"), "git status")).toBe("");
    // A multi-line command and a value cut to fit the row keep their input.
    expect(expandedInput(one("echo a\necho b"), "echo a")).toBe(one("echo a\necho b"));
    expect(expandedInput(one(`ls ${"x".repeat(200)}`), "ls xxx…")).toBe(one(`ls ${"x".repeat(200)}`));
    const two = JSON.stringify({ file_path: "a.ts", old_string: "x" }, null, 2);
    expect(expandedInput(two, "a.ts")).toBe(two);
    expect(expandedInput('{"command": "cut', "cut")).toBe('{"command": "cut');
    expect(expandedInput(one("git status"), null)).toBe(one("git status"));
  });

  it("gives a failed call with no output a reason", () => {
    expect(toolError(null)).toBe("refused");
    expect(toolError("  ")).toBe("refused");
    expect(toolError("Permission denied")).toBe("Permission denied");
  });

  it("brings a refused question back, unless a newer draft was started meanwhile", () => {
    expect(draftAfterRefusal("", "why did it stop?")).toBe("why did it stop?");
    expect(draftAfterRefusal("and what next?", "why did it stop?")).toBe("and what next?");
  });

  it("says a duration the way a chat does", () => {
    expect(elapsedLabel(0)).toBe("0s");
    expect(elapsedLabel(59_999)).toBe("59s");
    expect(elapsedLabel(72_000)).toBe("1m 12s");
    expect(elapsedLabel(2 * 3_600_000 + 5 * 60_000)).toBe("2h 5m");
    expect(elapsedLabel(-1)).toBeNull();
    expect(elapsedLabel(Number.NaN)).toBeNull();
  });

  it("reads stream-json into pieces, and anything else as it came", () => {
    expect(agentPieces("[stderr] boom")).toEqual([{ kind: "stderr", text: "boom" }]);
    expect(agentPieces("not json")).toEqual([{ kind: "raw", text: "not json" }]);
    expect(agentPieces(JSON.stringify({ type: "system", subtype: "init" }))).toEqual([]);
    expect(
      agentPieces(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", is_error: true, content: "Permission to use Edit has been denied" }] } })),
    ).toEqual([
      { kind: "tool-result", text: "Permission to use Edit has been denied", error: true, id: null, full: "Permission to use Edit has been denied" },
    ]);
    expect(agentPieces(JSON.stringify({ type: "result", subtype: "success", total_cost_usd: 0.123, duration_ms: 4200 }))).toEqual([
      { kind: "result", text: "turn finished · $0.12", error: false, cost: 0.123, ms: 4200 },
    ]);
    expect(agentPieces(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }))).toEqual([
      { kind: "result", text: "turn ended: error_max_turns", error: true },
    ]);
  });

  it("reports the latest handback's steps in order, after its decision", () => {
    const events = [
      event("handback", "first try", { step: "decision", outcome: "confirmed" }),
      event("handback", "dirty: a.ts", { step: "worktree", outcome: "refused" }),
      event("handback", "second try", { step: "decision", outcome: "confirmed" }),
      event("handback", "clean", { step: "worktree", outcome: "done" }),
      event("handback", "posted", { step: "comment", outcome: "done" }),
      event("handback", "no label", { step: "label", outcome: "already" }),
    ];
    expect(handbackProgress(events)).toEqual([
      { step: "worktree", outcome: "done", why: "clean" },
      { step: "comment", outcome: "done", why: "posted" },
      { step: "label", outcome: "already", why: "no label" },
    ]);
    expect(handbackProgress([])).toEqual([]);
  });
});

describe("reduceChat", () => {
  it("merges pages without doubling a re-delivered event, and follows the mode on the stream", () => {
    const one = event("operator", "hi");
    const two = event("mode", "Fix", { mode: "fix" });
    const state = apply(
      ready(),
      { type: "page", page: { events: [one], next: one.seq, status: "running" } },
      { type: "page", page: { events: [one, two], next: two.seq, status: "idle" } },
    );
    expect(state.events.map((entry) => entry.seq)).toEqual([one.seq, two.seq]);
    expect(state).toMatchObject({ mode: "fix", status: "idle", next: two.seq });
  });

  it("keeps a refusal in the server's words until the next request", () => {
    const error = { kind: "SupervisorAlive", message: "ralph's supervisor is running", status: 409 };
    const refused = apply(ready(), { type: "pending", pending: "mode" }, { type: "refused", error });
    expect(refused).toMatchObject({ pending: null, refusal: error });
    expect(reduceChat(refused, { type: "pending", pending: "turn" }).refusal).toBeNull();
  });

  it("walks a handback from draft to answer, and back to the editor on a refused step", () => {
    const drafting = reduceChat(ready(), { type: "handback-open" });
    expect(drafting).toMatchObject({ pending: "draft", handback: { stage: "drafting" } });
    const editing = reduceChat(drafting, { type: "drafted", text: "What was wrong: …", note: null });
    expect(editing.handback).toEqual({ stage: "editing", text: "What was wrong: …", note: null });
    const edited = reduceChat(editing, { type: "handback-edit", text: "Decided: rebaseline." });
    // One press sends it: the panel's list of what sending does is the confirm.
    const confirm = beginConfirm(edited)!;
    expect(confirm.summary).toBe("Decided: rebaseline.");
    expect(confirm.state).toMatchObject({ pending: "confirm", handback: { stage: "sending" } });
    const result: HandbackResult = {
      loop: "remo", outcome: "refused", step: "worktree", why: "dirty", ticket: 1040,
      steps: [{ step: "worktree", outcome: "refused", why: "dirty" }], dirty: ["src/a.ts"], checkout: null, restart: null,
    };
    const answered = reduceChat(confirm.state, { type: "handback-answer", result });
    expect(answered.handback).toMatchObject({ stage: "answered", text: "Decided: rebaseline.", result: { dirty: ["src/a.ts"] } });
    // Retry sends the same text again from a refused answer, never from a resumed one.
    expect(beginConfirm(answered)?.summary).toBe("Decided: rebaseline.");
    const resumed = reduceChat(confirm.state, { type: "handback-answer", result: { ...result, outcome: "resumed", step: null, dirty: [] } });
    expect(beginConfirm(resumed)).toBeNull();
    const failed = confirmFailed(confirm.state, { kind: "HandbackInFlight", message: "", status: 409 });
    expect(failed.handback).toEqual({ stage: "editing", text: "Decided: rebaseline.", note: null });
    expect(failed).toMatchObject({ pending: null, refusal: { kind: "HandbackInFlight", status: 409 } });
  });

  it("does not send an empty summary", () => {
    const editing = reduceChat(ready(), { type: "drafted", text: "  ", note: "DraftFailed: error_max_turns" });
    expect(editing.handback).toEqual({ stage: "editing", text: "  ", note: "DraftFailed: error_max_turns" });
    expect(beginConfirm(editing)).toBeNull();
  });
});

const stopAnswer = (outcome: StopAndFixAnswer["outcome"], stopping: boolean): StopAndFixAnswer => ({
  outcome,
  why: outcome === "pending" ? "the supervisor is still running after 2 minutes" : "done",
  mode: outcome === "fix" ? "fix" : "ask",
  stopping,
});

describe("the buttons", () => {
  const created = {
    app: "Acme CRM",
    slot: "error-monitoring" as const,
    title: "Create Acme CRM (Error monitoring)",
    branch: "connector/acme-crm",
    worktree: "/tmp/acme-crm",
    model: null,
    effort: null,
  };
  const createChat = (overrides: Partial<ChatState> = {}): ChatState =>
    ready({ chat: { id: "c2", session: null, source: null, why: null, outline: [], create: created }, loop: null, ticket: null, ...overrides });

  it("offers a Create with agent chat no mode switch, no Stop & fix and no handback, and lets it be talked to when idle", () => {
    for (const live of [false, true]) {
      const controls = chatControls(createChat(), live);
      expect(controls.modeShown).toBe(false);
      expect(controls.handbackShown).toBe(false);
      expect(controls.fix.enabled).toBe(false);
      expect(controls.stopAndFix.shown).toBe(false);
      expect(controls.unblock.enabled).toBe(false);
      expect(controls.fixHint).toBeNull();
      expect(controls.unblockNeedsChat).toBe(false);
      expect(controls.composer.enabled).toBe(true);
      expect(controls.banner).toBeNull();
    }
    expect(chatControls(createChat({ status: "running" }), false).composer.enabled).toBe(false);
    expect(chatControls(createChat({ status: "withheld" }), false).ended).toBe(true);
  });

  it("knows a create chat by the sheet's word before the server answers", () => {
    const starting = chatControls({ ...initialChat, pending: "start" }, false, true);
    expect(starting).toMatchObject({ modeShown: false, handbackShown: false, stopAndFix: { shown: false } });
    expect(starting.composer.enabled).toBe(false);
  });

  it("leaves a loop chat's mode switch and handback shown", () => {
    expect(chatControls(ready(), true)).toMatchObject({ modeShown: true, handbackShown: true });
  });

  it("titles a create chat and says where it runs once started", () => {
    expect(createHeader({ title: "Create Acme CRM (Error monitoring)" }, null)).toEqual({
      title: "Create Acme CRM (Error monitoring)",
      detail: null,
      note: "Nothing it writes is active until its PR is merged.",
    });
    expect(createHeader(created, created).detail).toBe("Fresh session on the host's default model in its clone /tmp/acme-crm on branch connector/acme-crm.");
    expect(createHeader(created, { ...created, model: "claude-opus-5-5" }).detail).toBe(
      "Fresh session on claude-opus-5-5 in its clone /tmp/acme-crm on branch connector/acme-crm.",
    );
  });

  it("offers Fix on a stopped loop and Stop & fix, not Fix, on a running one", () => {
    const stopped = chatControls(ready(), false);
    expect(stopped.fix.enabled).toBe(true);
    expect(stopped.stopAndFix.shown).toBe(false);
    expect(stopped.composer.enabled).toBe(true);

    expect(stopped.fixHint).toBeNull();

    const running = chatControls(ready(), true);
    expect(running.fix).toEqual({ enabled: false, why: "the loop is running: Fix needs a stopped loop — use Stop & fix" });
    expect(running.stopAndFix).toMatchObject({ shown: true, enabled: true });
    expect(running.fixHint).toBe("Fix needs a stopped loop, and remo is running. Stop & fix stops it after its current iteration.");
    expect(running.composer.enabled).toBe(true);
  });

  it("goes back to Ask at any time, and hides Stop & fix once in Fix", () => {
    const fix = chatControls(ready({ mode: "fix" }), false);
    expect(fix.ask.enabled).toBe(true);
    expect(fix.fix.enabled).toBe(false);
    expect(fix.stopAndFix.shown).toBe(false);
  });

  it("refuses a Fix turn once the loop is running again, and says so", () => {
    const controls = chatControls(ready({ mode: "fix" }), true);
    expect(controls.composer.enabled).toBe(false);
    expect(controls.banner?.tone).toBe("warn");
    expect(controls.ask.enabled).toBe(true);
  });

  it("swaps Stop & fix for a progress card while the stop is out, and keeps waiting by itself", () => {
    const stopEvent = event("stop", "stopping remo at the iteration boundary", { at: "2026-10-07T10:00:00.000Z" });
    const waiting = { ...ready({ pending: "stop", stopping: true, stopWait: true }), events: [stopEvent] };
    const controls = chatControls(waiting, true);
    expect(controls.stopAndFix.shown).toBe(false);
    expect(controls.fixHint).toBeNull();
    expect(controls.banner).toBeNull();
    expect(controls.composer.enabled).toBe(false);
    expect(stopProgress(waiting, Date.parse("2026-10-07T10:04:30.000Z"))).toEqual({ since: stopEvent.at, elapsed: "4m", waiting: true });
    expect(stopProgress(waiting, Date.parse("2026-10-07T10:00:12.000Z"))?.elapsed).toBe("12s");
    // A second Stop & fix counts from its own stop, not the one before it.
    const again = reduceChat({ ...ready(), events: [stopEvent] }, { type: "pending", pending: "stop" });
    expect(stopProgress({ ...again, stopping: true }, Date.parse("2026-10-07T10:04:30.000Z"))).toMatchObject({ since: null, elapsed: null });

    // The window ran out: still stopping, and the panel asks again by itself.
    const pending = reduceChat(waiting, { type: "stop-answer", answer: stopAnswer("pending", true) });
    expect(pending).toMatchObject({ stopping: true, stopWait: true });
    expect(chatControls(pending, true).banner).toBeNull();
    expect(chatControls(pending, true).fix.enabled).toBe(false);

    // Stop waiting: the card stays (the stop is still out) but says it is not waiting.
    const idle = reduceChat(pending, { type: "stop-wait", on: false });
    expect(stopProgress(idle, Date.parse("2026-10-07T10:05:00.000Z"))).toMatchObject({ waiting: false });

    const switched = reduceChat(pending, { type: "stop-answer", answer: stopAnswer("fix", false) });
    expect(switched).toMatchObject({ mode: "fix", stopping: false, stop: null, stopWait: false });
    expect(stopProgress(switched, 0)).toBeNull();
    expect(chatControls(switched, false).composer.enabled).toBe(true);
  });

  it("says how a stop ended when it did not switch", () => {
    const refused = reduceChat(ready({ pending: "stop", stopWait: true }), { type: "stop-answer", answer: { ...stopAnswer("refused", false), why: "the stop was rejected" } });
    expect(refused.stopWait).toBe(false);
    expect(chatControls(refused, true).banner).toEqual({ tone: "warn", text: "Stop & fix refused: the stop was rejected. Still in Ask." });
    expect(chatControls(refused, true).stopAndFix.shown).toBe(true);
  });

  it("holds every button while a turn runs or a handback is in flight", () => {
    for (const state of [ready({ status: "running" }), ready({ handingBack: true }), ready({ pending: "confirm" })]) {
      const controls = chatControls(state, false);
      expect(controls.composer.enabled).toBe(false);
      expect(controls.fix.enabled).toBe(false);
      expect(controls.unblock.enabled).toBe(false);
    }
    expect(chatControls(ready({ handingBack: true }), false).unblock.why).toBe("handing back to the loop");
    // Retry after asking about dirty files waits for that answer: the server refuses a handback mid-turn.
    expect(chatControls(ready({ status: "running" }), false).post).toEqual({ enabled: false, why: "the agent is answering" });
    expect(chatControls(ready(), false).post.enabled).toBe(true);
  });

  it("ends everything on a withheld or closed chat", () => {
    expect(chatControls(ready({ status: "withheld" }), false).composer.why).toBe("the chat's output was withheld; start a new one");
    expect(chatControls(ready({ connection: "gone" }), false).unblock.enabled).toBe(false);
    expect(chatControls(initialChat, false).composer.why).toBe("the chat is starting");
    expect(chatControls(ready({ status: "closed" }), false).ended).toBe(true);
    expect(chatControls({ ...initialChat, refusal: { kind: "Network", message: "down", status: null } }, false)).toMatchObject({ ended: true });
    expect(chatControls(ready(), false).ended).toBe(false);
  });

  it("offers Unblock & resume once the agent has answered, while the summary is not already being written", () => {
    expect(chatControls(ready(), false).unblock).toEqual({ enabled: false, why: "chat first: the decision summary is drafted from the conversation" });
    expect(chatControls(ready(), false).unblockNeedsChat).toBe(true);
    const answered = ready({ events: [event("operator", "why?"), event("agent", "{}"), event("turn-end")] });
    expect(chatControls(answered, false).unblock.enabled).toBe(true);
    expect(chatControls({ ...answered, handback: { stage: "editing", text: "x", note: null } }, false).unblock.enabled).toBe(false);
  });
});

describe("the Talk button's state", () => {
  it("says whether a chat is answering, has an answer not yet seen, or is read", () => {
    expect(talkState(initialChat, 0)).toBe("none");
    expect(talkState(ready({ status: "running" }), 0)).toBe("answering");
    const answer = event("agent", "{}");
    const end = event("turn-end");
    const state = ready({ events: [event("operator", "why?"), answer, end] });
    expect(talkState(state, answer.seq)).toBe("unread");
    expect(talkState(state, end.seq)).toBe("open");
    expect(talkState(ready(), 0)).toBe("open");
    // A chat that cannot go on is not offered as one to continue.
    expect(talkState({ ...state, status: "withheld" }, 0)).toBe("none");
    expect(talkState({ ...state, connection: "gone" }, 0)).toBe("none");
  });
});

describe("the requests", () => {
  it("confirms Fix and nothing else", () => {
    expect(modeBody("fix")).toEqual({ mode: "fix", confirm: true });
    expect(modeBody("ask")).toEqual({ mode: "ask" });
  });

  it("re-reads the view after events the stream cannot carry the state of", () => {
    expect(pageNeedsView({ events: [event("agent", "{}")], next: 1, status: "running" })).toBe(false);
    expect(pageNeedsView({ events: [event("stop", "stopping")], next: 1, status: "idle" })).toBe(true);
  });
});
