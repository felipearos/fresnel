import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  History,
  LifeBuoy,
  LoaderCircle,
  MessageSquare,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
} from "lucide-react";

import type { ChatCreate, ChatMode, HandbackResult, SeedOutlineItem } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput, type ToolState } from "@/components/ai-elements/tool";
import { cn } from "@/lib/utils";
import { page } from "./api";
import { CommandNotice } from "./command";
import { InAppLink } from "./in-app-link";
import type { Chat } from "./chat";
import {
  chatControls,
  createHeader,
  handbackProgress,
  HANDBACK_STEP_LABEL,
  sourceLine,
  stopProgress,
  transcript,
  answerBlocks,
  type AnswerBlock,
  type ChatControls,
  type Control,
  type ChatState,
  type Entry,
  type StatusTone,
} from "./chat-model";

const TONE_TEXT: Record<StatusTone, string> = {
  neutral: "text-muted-foreground",
  good: "text-status-good",
  warn: "text-status-warn",
  bad: "text-status-bad",
  info: "text-status-info",
};

const TONE_BORDER: Record<StatusTone, string> = {
  neutral: "border-border",
  good: "border-status-good/40",
  warn: "border-status-warn/40",
  bad: "border-status-bad/40",
  info: "border-status-info/40",
};

/** What an empty chat offers to send with one press: the questions an operator asks first. */
const STARTERS = ["Why did it stop?", "What would fix it?", "Safe to retry?"];

/* ---------------------------------------------------------------- pieces */

const TOOL_STATE: Record<Extract<AnswerBlock, { kind: "tool" }>["state"], ToolState> = {
  running: "input-available",
  done: "output-available",
  error: "output-error",
};

function Block({ block, streaming }: { block: AnswerBlock; streaming: boolean }) {
  switch (block.kind) {
    case "text":
      return (
        <MessageResponse className="text-sm leading-relaxed break-words" isAnimating={streaming}>
          {block.text}
        </MessageResponse>
      );
    case "tool":
      return (
        <Tool className="mb-0">
          <ToolHeader title={block.summary} state={TOOL_STATE[block.state]} className="gap-2 p-2 text-left [&_span]:truncate [&>div]:min-w-0" />
          <ToolContent className="space-y-3 p-3">
            {block.input !== "" && <ToolInput input={block.input} />}
            <ToolOutput output={block.state === "error" ? null : block.output} errorText={block.state === "error" ? block.output || "refused" : null} />
          </ToolContent>
        </Tool>
      );
    case "result":
      return <p className={cn("font-mono text-[11px]", block.error ? "text-status-bad" : "text-muted-foreground")}>{block.text}</p>;
    case "stderr":
      return <p className="font-mono text-xs break-all text-status-warn">stderr · {block.text}</p>;
    case "raw":
      return <p className="font-mono text-xs break-all text-muted-foreground">{block.text}</p>;
  }
}

function FixBadge() {
  return (
    <Badge variant="outline" className="border-status-warn/40 text-status-warn">
      <Wrench /> Fix
    </Badge>
  );
}

/** A mode switch, drawn across the transcript so the turns after it read as under the new rails. */
function ModeDivider({ entry, loop }: { entry: Extract<Entry, { kind: "status" }>; loop: string }) {
  const fix = entry.label === "Fix";
  return (
    <div data-chat="mode" className={cn("flex items-center gap-2 text-xs", fix ? "text-status-warn" : "text-status-info")} title={entry.text}>
      <span className={cn("h-px flex-1", fix ? "bg-status-warn/40" : "bg-status-info/40")} />
      <span className="flex shrink-0 items-center gap-1 font-medium">
        {fix ? <Wrench className="size-3" /> : <MessageSquare className="size-3" />}
        {fix ? `Fix on · ${loop} can edit its worktree` : "Back to Ask · read-only"}
      </span>
      <span className={cn("h-px flex-1", fix ? "bg-status-warn/40" : "bg-status-info/40")} />
    </div>
  );
}

function EntryView({ entry, loop }: { entry: Entry; loop: string }) {
  switch (entry.kind) {
    case "operator":
      return (
        <Message from="user" data-chat="operator" className="max-w-[85%]">
          <MessageContent>
            {entry.fix && <FixBadge />}
            <p className="whitespace-pre-wrap break-words">{entry.text}</p>
          </MessageContent>
        </Message>
      );
    case "seed":
      return (
        <Collapsible data-chat="seed" className="group rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1 text-left select-none">
            <ChevronDown className="size-3 -rotate-90 transition-transform group-data-[state=open]:rotate-0" />
            Evidence sent with the first message
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="mt-2 max-h-60 overflow-auto font-mono whitespace-pre-wrap break-words">{entry.text}</pre>
          </CollapsibleContent>
        </Collapsible>
      );
    case "agent":
      return (
        <Message from="assistant" data-chat="agent">
          <MessageContent className="w-full gap-2">
            {entry.fix && <FixBadge />}
            {answerBlocks(entry.pieces, entry.open).map((block, index) => (
              <Block key={index} block={block} streaming={entry.open} />
            ))}
            {entry.open && <p className="animate-pulse text-xs text-muted-foreground">answering…</p>}
          </MessageContent>
        </Message>
      );
    case "status":
      if (entry.source === "mode") return <ModeDivider entry={entry} loop={loop} />;
      return (
        <div data-chat={entry.source} className={cn("rounded-md border-l-2 py-1 pl-3 text-xs", TONE_BORDER[entry.tone])}>
          <span className={cn("font-medium", TONE_TEXT[entry.tone])}>{entry.label}</span>
          {entry.text !== "" && <span className="break-words text-muted-foreground"> — {entry.text}</span>}
        </div>
      );
  }
}

/**
 * The empty chat: what the first message will carry, and the questions an
 * operator asks first, one press each.
 */
function EmptyChat({ outline, disabled, create, onAsk }: { outline: SeedOutlineItem[]; disabled: boolean; create: boolean; onAsk: (text: string) => void }) {
  return (
    <div data-chat-empty="" className="space-y-3">
      {!create && <p className="text-sm text-muted-foreground">Read-only: nothing you say here reaches the loop until you unblock it.</p>}
      {outline.length > 0 && (
        <div className="space-y-1.5 rounded-lg border p-3 text-xs" data-chat-outline="">
          <p className="font-medium text-muted-foreground">Sent with your first message</p>
          <ul className="space-y-1">
            {outline.map((item) => (
              <li key={item.section} className="flex items-start gap-1.5">
                {item.found ? (
                  <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-status-good" />
                ) : (
                  <CircleSlash className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className={cn("min-w-0 break-words", !item.found && "text-muted-foreground")}>
                  {item.label}
                  {item.note !== null && <span className="text-muted-foreground"> · {item.note}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* The starters ask about a block; a create chat has none. */}
      {!create && (
        <div className="flex flex-wrap gap-2">
          {STARTERS.map((text) => (
            <Button key={text} size="xs" variant="outline" className="rounded-full" disabled={disabled} onClick={() => onAsk(text)}>
              {text}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Ask or Fix, as a pill: each says what it allows, Fix is confirmed before it is asked for, and the server may still refuse it. */
function ModePill({ state, controls, loop, onMode }: { state: ChatState; controls: ChatControls; loop: string; onMode: (mode: ChatMode) => void }) {
  const [arming, setArming] = useState(false);
  useEffect(() => {
    if (state.mode === "fix") setArming(false);
  }, [state.mode]);
  return (
    <div className="min-w-0 space-y-2">
      <ToggleGroup
        type="single"
        size="sm"
        className="inline-flex border p-0.5"
        aria-label="Chat mode"
        value={state.mode}
        // Radix reports "" when the active item is clicked again: the mode stays. Fix is armed, not set, until confirmed.
        onValueChange={(mode) => {
          if (mode === "ask") onMode("ask");
          else if (mode === "fix") setArming(true);
        }}
      >
        <ToggleGroupItem
          value="ask"
          disabled={state.mode !== "ask" && !controls.ask.enabled}
          title={controls.ask.why ?? "Read-only tools"}
          className="h-auto gap-1 py-1 text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-status-info/15 data-[state=on]:text-status-info"
        >
          Ask <span className="text-[11px] opacity-70">· read-only</span>
        </ToggleGroupItem>
        <ToggleGroupItem
          value="fix"
          disabled={state.mode !== "fix" && !controls.fix.enabled}
          title={controls.fix.why ?? "Edits the loop's worktree, under its executor's limits"}
          className="h-auto gap-1 py-1 text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-status-warn/15 data-[state=on]:text-status-warn"
        >
          Fix <span className="text-[11px] opacity-70">· edits worktree</span>
        </ToggleGroupItem>
      </ToggleGroup>
      {controls.fixHint !== null && (
        <p data-chat-fix-hint="" className="text-xs text-muted-foreground">
          {controls.fixHint}
        </p>
      )}
      {arming && state.mode === "ask" && (
        <div className="space-y-2 rounded-md border border-status-warn/40 p-3 text-xs">
          <p className="font-medium">Let {loop} edit its worktree?</p>
          <p className="text-muted-foreground">
            It can change files and run commands in its checkout, with the same limits as the loop (no commits, pushes or
            secrets). Switch back to Ask any time.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              variant="outline"
              className="border-status-warn/60 text-status-warn hover:text-status-warn"
              disabled={!controls.fix.enabled}
              onClick={() => {
                setArming(false);
                onMode("fix");
              }}
            >
              <Wrench /> Switch to Fix
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setArming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Stop & fix: confirmed, then a card that waits for the iteration to end and switches by itself. */
function StopAndFix({
  state,
  controls,
  loop,
  onStop,
  onStopWaiting,
}: {
  state: ChatState;
  controls: ChatControls;
  loop: string;
  onStop: () => void;
  onStopWaiting: () => void;
}) {
  const [arming, setArming] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const progress = stopProgress(state, now);
  const ticking = progress !== null;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  if (progress !== null) {
    return (
      <div data-chat-stop="" className="space-y-2 rounded-md border border-status-info/40 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 font-medium text-status-info">
            {progress.waiting ? <LoaderCircle className="size-3.5 animate-spin" /> : <Square className="size-3.5" />} Stopping {loop}
          </p>
          {progress.waiting ? (
            <Button size="xs" variant="ghost" onClick={onStopWaiting}>
              Stop waiting
            </Button>
          ) : (
            <Button size="xs" variant="outline" disabled={!controls.stopAndFix.enabled} onClick={onStop}>
              Keep waiting
            </Button>
          )}
        </div>
        <p className="text-muted-foreground">
          Waiting for its current iteration to finish{progress.elapsed === null ? "" : ` · stop sent ${progress.elapsed} ago`}.
        </p>
        <div className="h-1 overflow-hidden rounded-full bg-muted">
          <div className={cn("h-full w-1/3 rounded-full bg-status-info", progress.waiting && "animate-pulse")} />
        </div>
        <p>
          {progress.waiting ? (
            <>
              Switches to <span className="font-medium text-status-warn">Fix</span> by itself once it stops.
            </>
          ) : (
            "Not waiting: the stop is still out, so Keep waiting picks it up where it was."
          )}
        </p>
      </div>
    );
  }
  if (!controls.stopAndFix.shown) return null;
  if (arming) {
    return (
      <div className="space-y-2 rounded-md border border-status-warn/40 p-3 text-xs">
        <p className="font-medium">Stop {loop} and switch to Fix?</p>
        <p className="text-muted-foreground">{loop} finishes its current iteration first; this chat switches to Fix once it has stopped.</p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="xs"
            variant="outline"
            data-chat-stop-confirm=""
            className="border-status-warn/60 text-status-warn hover:text-status-warn"
            disabled={!controls.stopAndFix.enabled}
            onClick={() => {
              setArming(false);
              onStop();
            }}
          >
            <Square /> Stop &amp; fix
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setArming(false)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!controls.stopAndFix.enabled}
      title={controls.stopAndFix.why ?? "Stop the loop after its current iteration, then switch to Fix"}
      onClick={() => setArming(true)}
      className="max-w-full whitespace-normal"
    >
      <Square /> Stop &amp; fix
    </Button>
  );
}

/** How the latest handback went, with the next thing to do from there. */
function HandbackAnswer({
  result,
  post,
  loopHref,
  onRetry,
  onAskAbout,
  onClose,
}: {
  result: HandbackResult;
  post: Control;
  loopHref: string;
  onRetry: () => void;
  onAskAbout: (text: string) => void;
  onClose: () => void;
}) {
  if (result.outcome === "resumed") {
    return (
      <div data-chat-outcome="resumed" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-status-good/40 p-2 text-xs">
        <p className="flex min-w-0 items-center gap-1.5 font-medium text-status-good">
          <CircleCheck className="size-3.5 shrink-0" /> {result.loop} resumed
        </p>
        <div className="flex gap-2">
          <Button size="xs" variant="outline" asChild>
            <InAppLink href={loopHref}>
              View loop <ArrowUpRight />
            </InAppLink>
          </Button>
          <Button size="xs" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  }
  const tone = result.outcome === "failed" ? "bad" : "warn";
  return (
    <div data-chat-outcome={result.outcome} className={cn("space-y-2 rounded-md border p-2 text-xs", TONE_BORDER[tone])}>
      <p className={cn("font-medium", TONE_TEXT[tone])}>
        {result.dirty.length > 0 ? "Can't resume yet" : `${result.outcome} at ${result.step ?? "?"}`}
      </p>
      <p className="break-words text-muted-foreground">
        {result.dirty.length > 0
          ? `${result.dirty.length} uncommitted ${result.dirty.length === 1 ? "file" : "files"} in ${result.loop}'s worktree. Commit, stash or discard ${result.dirty.length === 1 ? "it" : "them"}, then retry.`
          : result.why}
      </p>
      {result.dirty.length > 0 && (
        <ul className="font-mono break-all">
          {result.dirty.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {result.dirty.length > 0 && (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              onAskAbout(
                `Unblock & resume was refused: these files are uncommitted in the worktree:\n${result.dirty.map((path) => `- ${path}`).join("\n")}\nWhich of these changes should be kept, and which can be discarded?`,
              )
            }
          >
            <MessageSquare /> Ask {result.loop} about them
          </Button>
        )}
        <Button size="xs" variant="outline" disabled={!post.enabled} title={post.why ?? undefined} onClick={onRetry}>
          <RotateCcw /> Retry
        </Button>
      </div>
    </div>
  );
}

/**
 * Unblock & resume, in the footer so it is always in view: the draft, the
 * operator's edit, what posting it does, one button, and each step's outcome.
 */
function Handback({
  state,
  post,
  loop,
  loopHref,
  onEdit,
  onConfirm,
  onAskAbout,
  onDismiss,
  onClose,
}: {
  state: ChatState;
  post: Control;
  loop: string;
  loopHref: string;
  onEdit: (text: string) => void;
  onConfirm: () => void;
  onAskAbout: (text: string) => void;
  onDismiss: () => void;
  onClose: () => void;
}) {
  const stage = state.handback;
  const steps = handbackProgress(state.events);
  if (stage.stage === "closed") return null;
  const target = state.ticket === null ? null : `#${state.ticket}`;
  return (
    <div data-chat-handback="" className="space-y-2 rounded-lg border border-status-good/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <LifeBuoy className="size-4" /> Unblock &amp; resume
        </p>
        {(stage.stage === "editing" || stage.stage === "answered") && (
          <Button size="xs" variant="ghost" onClick={onDismiss}>
            Not now
          </Button>
        )}
      </div>
      {stage.stage === "drafting" ? (
        <p className="animate-pulse text-xs text-muted-foreground">Asking the agent for a decision summary…</p>
      ) : (
        <>
          {stage.stage === "editing" && stage.note !== null && <p className="text-xs text-status-warn">{stage.note}</p>}
          {stage.stage !== "answered" || stage.result.outcome !== "resumed" ? (
            <Textarea
              aria-label="Decision summary"
              rows={4}
              className="max-h-48"
              readOnly={stage.stage === "sending"}
              value={stage.text}
              placeholder="What was wrong, what was decided, what the loop should do next"
              onChange={(event) => onEdit(event.target.value)}
            />
          ) : null}
          {stage.stage === "editing" && (
            <>
              <div className="space-y-0.5 text-xs text-muted-foreground">
                <p>Then it will:</p>
                <ul className="list-inside list-disc">
                  {target !== null && <li>post it as an "Operator decision" on {target}</li>}
                  {target !== null && (
                    <li>
                      remove <code>{loop}-blocked</code>
                    </li>
                  )}
                  <li>write a journal entry and restart {loop}</li>
                </ul>
              </div>
              <Button className="w-full" size="sm" disabled={stage.text.trim() === "" || !post.enabled} title={post.why ?? undefined} onClick={onConfirm}>
                Post &amp; resume {loop}
              </Button>
            </>
          )}
          {stage.stage === "sending" && <p className="animate-pulse text-xs text-muted-foreground">Posting and resuming {loop}…</p>}
        </>
      )}
      {steps.length > 0 && (
        <ol className="space-y-1 text-xs">
          {steps.map((step) => (
            <li key={step.step} data-step={step.step} className="flex gap-2">
              <span className="w-16 shrink-0 text-muted-foreground">{HANDBACK_STEP_LABEL[step.step]}</span>
              <span
                className={cn(
                  "font-medium",
                  step.outcome === "done" ? "text-status-good" : step.outcome === "refused" ? "text-status-warn" : step.outcome === "failed" ? "text-status-bad" : "text-muted-foreground",
                )}
              >
                {step.outcome}
              </span>
              <span className="min-w-0 break-words text-muted-foreground">{step.why}</span>
            </li>
          ))}
        </ol>
      )}
      {stage.stage === "answered" && <HandbackAnswer result={stage.result} post={post} loopHref={loopHref} onRetry={onConfirm} onAskAbout={onAskAbout} onClose={onClose} />}
    </div>
  );
}

/** Where a chat that cannot go on says so, in place of a composer that would only be disabled. */
function EndedChat({ state, onRestart }: { state: ChatState; onRestart: () => void }) {
  // Not a composer, disabled: a chat that cannot go on says so and offers the one thing left.
  const withheld = state.status === "withheld";
  const why = withheld
    ? "The chat's output could not be redacted, so it was withheld."
    : state.chat === null
      ? "The chat could not start."
      : "This chat has ended.";
  return (
    <div data-chat-ended="" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-status-bad/40 p-3 text-xs">
      <p className="flex min-w-0 items-start gap-1.5 text-status-bad">
        {withheld ? <ShieldAlert className="mt-0.5 size-3.5 shrink-0" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0" />}
        <span className="break-words">{why} A new chat starts over from the evidence; this transcript is not kept.</span>
      </p>
      <Button size="sm" onClick={onRestart}>
        Start a new chat
      </Button>
    </div>
  );
}

/* ----------------------------------------------------------------- panel */

/** What the sheet is for: a loop's chat (Talk), or a Create with agent chat (#167), which has no loop. */
type ChatSheetTarget =
  | { loop: string; ticket?: number | null; create?: null }
  | { loop?: undefined; ticket?: undefined; create: Pick<ChatCreate, "app" | "slot" | "title"> };

/**
 * The chat with the agent that hit a block: the loop's own session, forked,
 * talked to over the server's redacted stream (spec #251). Or, with `create`,
 * a fresh session writing a Custom connector in its own worktree (#167).
 * Thin: every rule about what may be pressed is `chat-model.ts`'s.
 */
export function ChatSheet({
  chat,
  live,
  open,
  onOpenChange,
  ...target
}: ChatSheetTarget & {
  /** From `useTalk` or `useCreateChat`: the chat lives with its button, so the button can show its state. */
  chat: Chat;
  /** The loop's supervisor is alive, from the dashboard's own poll. */
  live: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { state, dispatch, actions } = chat;
  const loop = target.loop ?? "";
  const ticket = target.ticket ?? null;
  const [draft, setDraft] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const started = state.chat?.create ?? null;
  // A create chat is one by the prop, or by the server's answer once started.
  const creating = started ?? target.create ?? null;
  const header = creating === null ? null : createHeader(creating, started);
  const controls = chatControls(state, live, header !== null);
  const entries = transcript(state.events);
  const source = state.chat === null || header !== null ? null : sourceLine(state.chat);
  const ended = controls.ended;
  const loopHref = page(`/loops/${encodeURIComponent(loop)}`);
  const ask = async (text: string) => {
    if (text === "" || !controls.composer.enabled) return;
    setDraft("");
    if (!(await actions.send(text))) setDraft(text);
  };
  const submit = () => ask(draft.trim());

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-4xl" data-chat-panel="">
        <SheetHeader className="gap-2 border-b pr-10">
          <SheetTitle className="flex flex-wrap items-baseline gap-x-2">
            {header !== null ? (
              <span>{header.title}</span>
            ) : (
              <>
                <span>Talk to {loop}</span>
                {(state.ticket ?? ticket) !== null && <span className="font-mono text-sm text-muted-foreground">#{state.ticket ?? ticket}</span>}
              </>
            )}
          </SheetTitle>
          {/* A div, not Radix's default p: a refusal's problems are a list. */}
          <SheetDescription asChild className="flex items-start gap-1.5 text-xs" data-chat-source="">
            <div>
              {state.refusal !== null && state.chat === null ? (
                <div className="text-status-bad">
                  Could not start: <CommandNotice error={state.refusal} />
                </div>
              ) : header !== null ? (
                header.detail === null ? (
                  <span>Making the connector's worktree…</span>
                ) : (
                  <>
                    <Sparkles className="mt-0.5 size-3.5 shrink-0 text-status-info" />
                    <span className="min-w-0 space-y-0.5 break-words">
                      <span className="block">{header.detail}</span>
                      <span className="block font-medium">{header.note}</span>
                    </span>
                  </>
                )
              ) : source === null ? (
                <span>Finding the session behind the block…</span>
              ) : (
                <>
                  {source.resumed ? (
                    <History className="mt-0.5 size-3.5 shrink-0 text-status-good" />
                  ) : (
                    <Sparkles className="mt-0.5 size-3.5 shrink-0 text-status-warn" />
                  )}
                  <span className="min-w-0 break-words" title={source.title}>
                    <span className={cn("font-medium", source.resumed ? "text-status-good" : "text-status-warn")}>{source.text}</span> · {source.detail}
                  </span>
                </>
              )}
            </div>
          </SheetDescription>
          {controls.modeShown && (
            <div className="flex flex-wrap items-start justify-between gap-2">
              <ModePill state={state} controls={controls} loop={loop} onMode={(mode) => void actions.mode(mode)} />
              <StopAndFix state={state} controls={controls} loop={loop} onStop={() => void actions.stopAndFix()} onStopWaiting={actions.stopWaiting} />
            </div>
          )}
        </SheetHeader>

        <Conversation className="min-h-0" data-chat-transcript="">
          <ConversationContent className="gap-4 p-4">
            {entries.length === 0 && state.chat !== null && !ended && (
              <EmptyChat outline={state.chat.outline} disabled={!controls.composer.enabled} create={header !== null} onAsk={(text) => void ask(text)} />
            )}
            {entries.map((entry) => (
              <EntryView key={entry.seq} entry={entry} loop={loop} />
            ))}
          </ConversationContent>
          <ConversationScrollButton className="bottom-2" />
        </Conversation>

        <div className="space-y-2 border-t p-4">
          {controls.banner !== null && (
            <p data-chat-banner="" className={cn("text-xs", TONE_TEXT[controls.banner.tone])}>
              {controls.banner.text}
            </p>
          )}
          {state.refusal !== null && state.chat !== null && (
            <div data-chat-refusal="" className="flex items-start gap-1.5 text-xs text-status-bad">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <div className="min-w-0 break-words">
                <CommandNotice error={state.refusal} />
              </div>
            </div>
          )}
          {ended ? (
            <EndedChat state={state} onRestart={() => void actions.restart()} />
          ) : (
            <>
              <form
                className="flex items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <Textarea
                  ref={composerRef}
                  aria-label="Message"
                  rows={2}
                  value={draft}
                  disabled={!controls.composer.enabled}
                  placeholder={controls.composer.why ?? (header !== null ? "Describe the connector…" : state.mode === "fix" ? "Tell it what to fix…" : "Ask why it is blocked…")}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                  className="flex-1 resize-none"
                />
                <Button type="submit" size="icon" aria-label="Send" disabled={!controls.composer.enabled || draft.trim() === ""}>
                  <Send />
                </Button>
              </form>
              <p className="text-right text-[11px] text-muted-foreground">Ctrl/⌘ + Enter to send · Enter for a new line</p>
              {!controls.handbackShown ? null : state.handback.stage === "closed" ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  disabled={!controls.unblock.enabled}
                  title={controls.unblock.why ?? "Draft a decision summary, edit it, then post it and restart the loop"}
                  onClick={() => void actions.draft()}
                >
                  <LifeBuoy /> Unblock &amp; resume
                </Button>
              ) : (
                <Handback
                  state={state}
                  post={controls.post}
                  loop={loop}
                  loopHref={loopHref}
                  onEdit={(text) => dispatch({ type: "handback-edit", text })}
                  onConfirm={() => void actions.confirm()}
                  // The refused answer stays open with its summary, so Retry
                  // sends the same text once the files are dealt with.
                  onAskAbout={(text) => {
                    setDraft(text);
                    composerRef.current?.focus();
                  }}
                  onDismiss={() => dispatch({ type: "handback-close" })}
                  onClose={() => onOpenChange(false)}
                />
              )}
              {controls.handbackShown && controls.unblockNeedsChat && state.handback.stage === "closed" && (
                <p className="text-center text-[11px] text-muted-foreground">Ask the agent something first: the summary is drafted from the conversation.</p>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
