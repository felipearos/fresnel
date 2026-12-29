/**
 * The chat sheet (spec #251): where the chat came from and Stop & fix at the
 * top, the transcript in the middle, and at the foot the composer with its
 * Ask/Fix toggle, then Unblock & resume, which drafts a decision for the
 * operator to edit before it is posted.
 *
 * An answer stands under the loop's own creature and name, with its tool calls
 * folded into a work log that says what they did, a live clock while it runs,
 * and its time, duration, cost and Copy once it ends. The message box stays
 * typeable while the agent answers: only sending waits, and it says why.
 *
 * It only draws. The rules are `chat-model.ts`'s, the state and the requests
 * `chat.tsx`'s, and the prompt card and message parts come from
 * `components/ai-elements/`. It is a chunk of its own because of its Markdown
 * renderer, so only `chat.tsx` may import it, and only on demand (#119).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  CircleX,
  FilePen,
  FileText,
  Globe,
  History,
  Info,
  LifeBuoy,
  ListTodo,
  LoaderCircle,
  MessageSquare,
  Paperclip,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { idle, thinking, unsure } from "blobatar/expression";

import type { ChatCreate, HandbackResult, SeedOutlineItem } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { CopyButton } from "@/components/copy-button";
import { Message, MessageActions, MessageContent, MessageMeta, MessageResponse } from "@/components/ai-elements/message";
import { PromptInput, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar, PromptInputTools } from "@/components/ai-elements/prompt-input";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { page } from "./api";
import { AnswerLine, CommandNotice } from "./command";
import { noticeText } from "./command-model";
import { InAppLink, isPlainClick } from "./in-app-link";
import { CutText } from "./label";
import { Loading } from "./loading";
import { useTimeFormat } from "./use-reads";
import type { Chat } from "./chat";
import {
  answerBlocks,
  answerSegments,
  answerTook,
  chatControls,
  createHeader,
  draftAfterRefusal,
  elapsedLabel,
  expandedInput,
  toolError,
  handbackProgress,
  HANDBACK_STEP_LABEL,
  sourceLine,
  stopProgress,
  toolKind,
  transcript,
  workSummary,
  type AnswerSegment,
  type ChatControls,
  type ChatState,
  type Control,
  type Entry,
  type StatusTone,
  type ToolBlock,
  type ToolKind,
} from "./chat-model";
import { PRESS } from "./phone-parts";
import { DisabledTip, Tip } from "./tip";
import { useSideSheetPlace } from "./use-keyboard";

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

/** The transcript's reading column: a wide sheet keeps lines short enough to read, as T3 Code's thread does. */
const COLUMN = "mx-auto w-full max-w-3xl";

/** A clock that ticks once a second while `on`, for the live "Working · 12s". */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/* ---------------------------------------------------------------- pieces */

const TOOL_ICON: Record<ToolKind, LucideIcon> = {
  command: SquareTerminal,
  read: FileText,
  edit: FilePen,
  search: Search,
  web: Globe,
  task: ListTodo,
  other: Wrench,
};

function ToolStateIcon({ state }: { state: ToolBlock["state"] }) {
  if (state === "running") return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="running" />;
  if (state === "error") return <CircleX className="size-3.5 shrink-0 text-status-bad" aria-label="failed" />;
  return <CircleCheck className="size-3.5 shrink-0 text-muted-foreground/60" aria-label="done" />;
}

/** A call's verb, by kind and state, as shadcn's trace lines put it: "Running …" while it runs, "Ran …" after. */
const TOOL_VERB: Record<ToolKind, [running: string, done: string]> = {
  command: ["Running", "Ran"],
  read: ["Reading", "Read"],
  edit: ["Editing", "Edited"],
  search: ["Searching", "Searched"],
  web: ["Fetching", "Fetched"],
  task: ["Running", "Ran"],
  other: ["Using", "Used"],
};

/** One call in a work log: its icon and one verb-first line; opened, what it was asked and what came back. */
function ToolRow({ tool }: { tool: ToolBlock }) {
  const kind = toolKind(tool.name);
  const Icon = TOOL_ICON[kind];
  // Claude's tools say "Bash · git log": the icon already says Bash, so the line says what it ran.
  const [, ...rest] = tool.summary.split(" · ");
  const what = rest.length > 0 ? rest.join(" · ") : null;
  const verb = tool.state === "error" ? "Failed:" : TOOL_VERB[kind][tool.state === "running" ? 0 : 1];
  const input = expandedInput(tool.input, what);
  // A failed call always has something to open: its error, or "refused" when it gave none.
  const output = tool.state === "error" ? toolError(tool.output) : (tool.output ?? "");
  const detail = input !== "" || output !== "";
  return (
    <Collapsible data-chat="tool" data-tool-state={tool.state} className="group/tool">
      <CollapsibleTrigger
        disabled={!detail}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-left text-xs max-md:min-h-8 hover:bg-muted/50 disabled:cursor-default disabled:hover:bg-transparent"
      >
        <Icon className={cn("size-3.5 shrink-0", tool.state === "error" ? "text-status-bad" : "text-muted-foreground")} />
        <span className={cn("min-w-0 truncate", tool.state === "running" ? "shimmer" : tool.state === "error" ? "text-status-bad" : "text-muted-foreground")}>
          {verb} {what === null ? <span>{tool.name}</span> : <span className="font-mono text-[11px] text-foreground/80">{what}</span>}
          {what !== null && kind === "other" && <span> · {tool.name}</span>}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <ToolStateIcon state={tool.state} />
          {detail && <ChevronRight className="size-3 text-muted-foreground transition-transform group-data-[state=open]/tool:rotate-90" />}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 mb-2 ml-[calc(--spacing(2.5)-1px)] space-y-2 border-l pl-4">
        {input !== "" && <ToolPre label="Input">{input}</ToolPre>}
        {output !== "" && (
          <ToolPre label={tool.state === "error" ? "Error" : "Output"} error={tool.state === "error"}>
            {output}
          </ToolPre>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ToolPre({ label, error = false, children }: { label: string; error?: boolean; children: string }) {
  return (
    <div className="space-y-1">
      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <pre
        className={cn(
          "max-h-60 overflow-auto rounded-md border px-2.5 py-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap",
          error ? "border-status-bad/30 bg-status-bad/5 text-status-bad" : "bg-muted/40 text-foreground/90",
        )}
      >
        {children}
      </pre>
    </div>
  );
}

/**
 * The tool calls between two stretches of prose, as one quiet block (T3
 * Code's work log): a header that says what they did, and a row per call.
 * Open while the answer is still running so the operator watches it work;
 * a finished one folds to its header, unless something in it failed.
 */
function WorkLog({ tools, live }: { tools: ToolBlock[]; live: boolean }) {
  const failed = tools.some((tool) => tool.state === "error");
  const running = tools.some((tool) => tool.state === "running");
  const [open, setOpen] = useState(live || failed);
  // Opens while the answer runs; once it ends, a log watched live folds like
  // one loaded finished, unless a call in it failed.
  const wasLive = useRef(live);
  useEffect(() => {
    if (live || failed) setOpen(true);
    else if (wasLive.current) setOpen(false);
    wasLive.current = live;
  }, [live, failed]);
  // One call needs no summary over it: its own line says it all.
  if (tools.length === 1) return <div data-chat="work">{tools.map((tool, index) => <ToolRow key={index} tool={tool} />)}</div>;
  return (
    <Collapsible open={open} onOpenChange={setOpen} data-chat="work" className="group/work">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-left text-xs hover:bg-muted/50 max-md:min-h-8">
        {running ? (
          <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : failed ? (
          <CircleX className="size-3.5 shrink-0 text-status-bad" />
        ) : (
          <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className={cn("min-w-0 truncate", running ? "shimmer" : "text-muted-foreground")}>{workSummary(tools)}</span>
        <ChevronRight className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/work:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 ml-[calc(--spacing(2.5)-1px)] space-y-0.5 border-l pl-3">
        {tools.map((tool, index) => (
          <ToolRow key={index} tool={tool} />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Segment({ segment, streaming }: { segment: AnswerSegment; streaming: boolean }) {
  switch (segment.kind) {
    case "text":
      return (
        <MessageResponse className="text-sm leading-relaxed break-words" isAnimating={streaming}>
          {segment.text}
        </MessageResponse>
      );
    case "work":
      return <WorkLog tools={segment.tools} live={streaming} />;
    case "stderr":
      return <p className="font-mono text-xs break-all text-status-warn">stderr · {segment.text}</p>;
    case "raw":
      return <p className="font-mono text-xs break-all text-muted-foreground">{segment.text}</p>;
  }
}

function FixBadge() {
  return (
    <Badge variant="outline" className="h-5 border-status-warn/40 px-1.5 text-[10px] text-status-warn">
      <Wrench /> Fix
    </Badge>
  );
}

/** "Working for 12s", shimmering, at the foot of an answer while it is open (T3 Code's working row). */
function Working({ since }: { since: string | null }) {
  const now = useNow(true);
  const elapsed = since === null ? null : elapsedLabel(now - Date.parse(since));
  return (
    <p data-chat-working="" className="flex h-6 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
      <span className="shimmer font-medium">Working</span>
      {elapsed !== null && <span>for {elapsed}</span>}
    </p>
  );
}

/** Who is speaking: the loop's own creature and name, as on its card. */
function AgentName({ loop, busy, fix }: { loop: string; busy: boolean; fix: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <Blobatar name={loop} className="size-6" blobatar={{ expression: busy ? thinking : idle, animate: busy ? "always" : undefined }} />
      <span className="text-sm font-medium">{loop}</span>
      {fix && <FixBadge />}
    </div>
  );
}

/** A mode switch, drawn across the transcript so the turns after it read as under the new rails. */
function ModeDivider({ entry, loop }: { entry: Extract<Entry, { kind: "status" }>; loop: string }) {
  const fix = entry.label === "Fix";
  return (
    <Tip content={entry.text}>
      <div data-chat="mode" className={cn("flex items-center gap-2 text-xs", fix ? "text-status-warn" : "text-status-info")}>
        <span className={cn("h-px flex-1", fix ? "bg-status-warn/30" : "bg-status-info/30")} />
        <span className="flex shrink-0 items-center gap-1 rounded-full border border-current/30 px-2 py-0.5 font-medium">
          {fix ? <Wrench className="size-3" /> : <MessageSquare className="size-3" />}
          {fix ? `Fix on · ${loop} can edit its worktree` : "Back to Ask · read-only"}
        </span>
        <span className={cn("h-px flex-1", fix ? "bg-status-warn/30" : "bg-status-info/30")} />
      </div>
    </Tip>
  );
}

function OperatorMessage({ entry, time }: { entry: Extract<Entry, { kind: "operator" }>; time: string }) {
  return (
    <Message from="user" data-chat="operator">
      <MessageContent>
        {entry.fix && (
          <span className="-mb-0.5">
            <FixBadge />
          </span>
        )}
        <p className="break-words whitespace-pre-wrap">{entry.text}</p>
      </MessageContent>
      <MessageMeta>
        <MessageActions>
          {/* Not "Copy message": the composer is the panel's one control labelled Message. */}
          <CopyButton text={entry.text} label="Copy question" />
        </MessageActions>
        <span>{time}</span>
      </MessageMeta>
    </Message>
  );
}

function AgentMessage({ entry, loop, time }: { entry: Extract<Entry, { kind: "agent" }>; loop: string; time: string }) {
  const { segments, footer } = answerSegments(answerBlocks(entry.pieces, entry.open));
  const took = answerTook(entry, footer);
  const prose = segments.flatMap((segment) => (segment.kind === "text" ? [segment.text] : [])).join("\n\n");
  return (
    <Message from="assistant" data-chat="agent">
      <AgentName loop={loop} busy={entry.open} fix={entry.fix} />
      <MessageContent className="gap-3 pl-8">
        {segments.map((segment, index) => (
          <Segment key={index} segment={segment} streaming={entry.open} />
        ))}
        {entry.open && <Working since={entry.started ?? entry.at} />}
      </MessageContent>
      {!entry.open && (
        <MessageMeta className="pl-8">
          <span>{time}</span>
          {took !== null && <span>· took {took}</span>}
          {footer?.cost !== undefined && footer.cost > 0 && <span>· ${footer.cost.toFixed(2)}</span>}
          {footer?.error === true && <span className="text-status-bad">· {footer.text}</span>}
          {prose !== "" && (
            <MessageActions className="ml-1">
              <CopyButton text={prose} label="Copy answer" />
            </MessageActions>
          )}
        </MessageMeta>
      )}
    </Message>
  );
}

/** The evidence the first turn carried, as an attachment chip on the operator's first message. */
function SeedChip({ entry }: { entry: Extract<Entry, { kind: "seed" }> }) {
  return (
    <Collapsible data-chat="seed" className="group/seed flex flex-col items-end gap-2 self-end">
      <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground select-none hover:text-foreground max-md:min-h-8">
        <Paperclip className="size-3" />
        Evidence sent with the first message
        <ChevronRight className="size-3 transition-transform group-data-[state=open]/seed:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="w-full">
        <pre className="max-h-60 overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
          {entry.text}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}

function EntryView({ entry, loop }: { entry: Entry; loop: string }) {
  const tf = useTimeFormat();
  switch (entry.kind) {
    case "operator":
      return <OperatorMessage entry={entry} time={tf.time(entry.at)} />;
    case "seed":
      return <SeedChip entry={entry} />;
    case "agent":
      return <AgentMessage entry={entry} loop={loop} time={tf.time(entry.at)} />;
    case "status":
      if (entry.source === "mode") return <ModeDivider entry={entry} loop={loop} />;
      // A marker between hairlines (shadcn's Marker separator, T3 Code's system divider): the
      // stream's bookkeeping reads as something that happened to the chat, not something said in it.
      return (
        <div data-chat={entry.source} className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border/70" />
          <span className="min-w-0 max-w-[85%] text-center break-words">
            <span className={cn("font-medium", TONE_TEXT[entry.tone])}>{entry.label}</span>
            {entry.text !== "" && <span className="opacity-80"> · {entry.text}</span>}
          </span>
          <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border/70" />
        </div>
      );
  }
}

/**
 * The empty chat: who is on the other end, what the first message will
 * carry, and the questions an operator asks first, one press each. `outline`
 * is null while the session is still being found: the chat draws its own
 * shape at once, with the outline's rows as placeholders and the questions
 * disabled until it starts.
 */
function EmptyChat({
  loop,
  outline,
  disabled,
  create,
  onAsk,
}: {
  loop: string;
  outline: SeedOutlineItem[] | null;
  disabled: boolean;
  /** A Create with agent chat (#167): its title; it has no loop to ask about. */
  create: string | null;
  onAsk: (text: string) => void;
}) {
  return (
    <div data-chat-empty={outline === null ? undefined : ""} className="flex flex-col items-center gap-5 pt-6 text-center sm:pt-12">
      <Blobatar name={create ?? loop} className="size-16" blobatar={{ expression: unsure, animate: "always" }} />
      <div className="space-y-1.5">
        <h3 className="text-lg font-semibold tracking-tight">{create === null ? `Ask ${loop} what happened` : "Describe the connector"}</h3>
        {create === null && <p className="mx-auto max-w-md text-sm text-muted-foreground">Read-only: nothing you say here reaches the loop until you unblock it.</p>}
      </div>
      {/* The width sits outside the status element: in this centred column it would otherwise shrink to the placeholder lines. */}
      {outline === null && (
        <div className="w-full max-w-md">
          <Loading label={create === null ? "Finding the session behind the block…" : "Making the connector's worktree…"}>
            <div className="space-y-2 rounded-xl border bg-card/50 p-4 text-left text-xs">
              <p className="flex items-center gap-1.5 font-medium text-muted-foreground">
                <Paperclip className="size-3.5" /> Sent with your first message
              </p>
              <ul className="space-y-1.5">
                {/* A create chat's outline is its one connector row; a loop's lists the evidence it found. */}
                {(create === null ? ["w-40", "w-56", "w-32"] : ["w-56"]).map((width) => (
                  <li key={width} className="flex items-center gap-2">
                    <Skeleton className="size-3.5 shrink-0 rounded-full" />
                    <Skeleton className={`h-3 ${width}`} />
                  </li>
                ))}
              </ul>
            </div>
          </Loading>
        </div>
      )}
      {outline !== null && outline.length > 0 && (
        <div className="w-full max-w-md space-y-2 rounded-xl border bg-card/50 p-4 text-left text-xs" data-chat-outline="">
          <p className="flex items-center gap-1.5 font-medium text-muted-foreground">
            <Paperclip className="size-3.5" /> Sent with your first message
          </p>
          <ul className="space-y-1.5">
            {outline.map((item) => (
              <li key={item.section} className="flex items-start gap-2">
                {item.found ? (
                  <CircleCheck className="mt-px size-3.5 shrink-0 text-status-good" />
                ) : (
                  <CircleSlash className="mt-px size-3.5 shrink-0 text-muted-foreground/60" />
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
      {create === null && (
        <div className="flex flex-wrap justify-center gap-2">
          {STARTERS.map((text) => (
            <Button key={text} size="sm" variant="outline" className="rounded-full bg-card/50 font-normal" disabled={disabled} onClick={() => onAsk(text)}>
              {text}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The agent has the turn but has said nothing yet: its name, thinking, and the clock since the question. */
function PendingAnswer({ loop, since, fix }: { loop: string; since: string; fix: boolean }) {
  return (
    <Message from="assistant" data-chat="pending">
      <AgentName loop={loop} busy fix={fix} />
      <MessageContent className="pl-8">
        <Working since={since} />
      </MessageContent>
    </Message>
  );
}

/**
 * Ask or Fix, as a segmented chip in the composer's toolbar (T3 Code puts a
 * turn's settings there, beside the send button): each says what it allows
 * on hover, and Fix is armed here and confirmed above the composer.
 */
function ModeToggle({ state, controls, onAsk, onArmFix }: { state: ChatState; controls: ChatControls; onAsk: () => void; onArmFix: () => void }) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      className="inline-flex rounded-lg bg-muted/60 p-0.5"
      aria-label="Chat mode"
      value={state.mode}
      // Radix reports "" when the active item is clicked again: the mode stays. Fix is armed, not set, until confirmed.
      onValueChange={(mode) => {
        if (mode === "ask") onAsk();
        else if (mode === "fix") onArmFix();
      }}
    >
      {/* Each hint sits inside its item: a tooltip trigger's own data-state would replace the item's on/off. */}
      <DisabledTip why={controls.ask.why} disabled={state.mode !== "ask" && !controls.ask.enabled}>
        <ToggleGroupItem
          value="ask"
          disabled={state.mode !== "ask" && !controls.ask.enabled}
          className="h-6 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-status-info data-[state=on]:shadow-xs"
        >
          <Tip content={controls.ask.why ?? "Ask · read-only tools"}>
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="size-3" /> Ask
              <span className="sr-only"> · read-only</span>
            </span>
          </Tip>
        </ToggleGroupItem>
      </DisabledTip>
      <DisabledTip why={controls.fix.why} disabled={state.mode !== "fix" && !controls.fix.enabled}>
        <ToggleGroupItem
          value="fix"
          disabled={state.mode !== "fix" && !controls.fix.enabled}
          className="h-6 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-status-warn data-[state=on]:shadow-xs"
        >
          <Tip content={controls.fix.why ?? "Fix · edits the loop's worktree, under its executor's limits"}>
            <span className="inline-flex items-center gap-1">
              <Wrench className="size-3" /> Fix
              <span className="sr-only"> · edits worktree</span>
            </span>
          </Tip>
        </ToggleGroupItem>
      </DisabledTip>
    </ToggleGroup>
  );
}

/** The confirm Fix needs before it is asked for: what it lets the agent do, and the way back. */
function FixConfirm({ loop, enabled, onConfirm, onCancel }: { loop: string; enabled: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="space-y-2 rounded-xl border border-status-warn/40 bg-status-warn/5 p-3 text-xs">
      <p className="flex items-center gap-1.5 font-medium">
        <Wrench className="size-3.5 text-status-warn" /> Let {loop} edit its worktree?
      </p>
      <p className="text-muted-foreground">
        It can change files and run commands in its checkout, with the same limits as the loop (no commits, pushes or secrets). Switch back to Ask any
        time.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" variant="outline" className="border-status-warn/60 text-status-warn hover:text-status-warn" disabled={!enabled} onClick={onConfirm}>
          <Wrench /> Switch to Fix
        </Button>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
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
    <DisabledTip why={controls.stopAndFix.why} disabled={!controls.stopAndFix.enabled} className="max-w-full">
      <Tip content={controls.stopAndFix.why ?? "Stop the loop after its current iteration, then switch to Fix"}>
        <Button
          size="sm"
          variant="outline"
          disabled={!controls.stopAndFix.enabled}
          onClick={() => setArming(true)}
          className="max-w-full whitespace-normal"
        >
          <Square /> Stop &amp; fix
        </Button>
      </Tip>
    </DisabledTip>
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
            {/* It closes the chat too: on the loop's own page the link goes nowhere, and the chat would stay over it. */}
            <InAppLink href={loopHref} onClick={(event) => isPlainClick(event) && onClose()}>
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
        <DisabledTip why={post.why} disabled={!post.enabled}>
          <Button size="xs" variant="outline" disabled={!post.enabled} onClick={onRetry}>
            <RotateCcw /> Retry
          </Button>
        </DisabledTip>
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
              <DisabledTip why={post.why} disabled={stage.text.trim() === "" || !post.enabled} className="flex w-full">
                <Button className="w-full" size="sm" disabled={stage.text.trim() === "" || !post.enabled} onClick={onConfirm}>
                  Post &amp; resume {loop}
                </Button>
              </DisabledTip>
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

/** The keyboard hint beside the send button. */
function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border bg-muted/60 px-1 font-sans text-[10px] text-muted-foreground">{children}</kbd>;
}

/** Where a phone's chat started from: a line, and the rest behind a tap on it. */
type PhoneSource = { waiting: string } | { tone: "good" | "warn" | "bad" | "info"; text: string; detail: string; rest: ReactNode; /** The refusal it tells of: a new one per answer. */ refusal?: object };

/**
 * The header on a phone: a line for the name and one for the source, at most
 * 64 px, since the keyboard leaves the chat little more than half the screen.
 * A chat that could not start opens the rest by itself: it is all there is to read.
 */
function PhoneHeader({ name, title, answering, source }: { name: string; title: string; answering: boolean; source: PhoneSource }) {
  // Which refusal the tap was on, or none: a later one opens by itself again.
  const [turned, setTurned] = useState<{ on: object | undefined; open: boolean } | null>(null);
  const waiting = "waiting" in source;
  const refusal = waiting ? undefined : source.refusal;
  const more = !waiting && (turned !== null && turned.on === refusal ? turned.open : refusal !== undefined);
  return (
    <>
      <SheetHeader className="shrink-0 flex-row items-center gap-3 border-b py-1 pr-14 pl-4">
        <Blobatar name={name} className="size-9" blobatar={{ expression: answering ? thinking : idle, animate: "always" }} />
        <div className="min-w-0 flex-1">
          <SheetTitle className="text-base leading-5">
            <CutText cut="max-md:line-clamp-1" className="[overflow-wrap:anywhere]">{title}</CutText>
          </SheetTitle>
          <SheetDescription asChild className="text-xs" data-chat-source="">
            <div>
              {waiting ? (
                <span className="flex h-8 items-center">
                  <span className="shimmer truncate">{source.waiting}</span>
                </span>
              ) : (
                <button type="button" aria-expanded={more} aria-label={`${source.text}${source.detail === "" ? "" : ` · ${source.detail}`}`} className={cn("flex h-8 max-w-full items-center gap-1 rounded-sm text-left", PRESS)} onClick={() => setTurned({ on: refusal, open: !more })}>
                  <span className="min-w-0 truncate">
                    <span className={cn("font-medium", TONE_TEXT[source.tone])}>{source.text}</span>
                    {source.detail !== "" && ` · ${source.detail}`}
                  </span>
                  <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform", more && "rotate-90")} />
                </button>
              )}
            </div>
          </SheetDescription>
        </div>
      </SheetHeader>
      {more && (
        <div data-chat-source-more="" className="min-h-0 max-h-40 overflow-y-auto border-b px-4 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {source.rest}
        </div>
      )}
    </>
  );
}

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
  onClosed,
  ...target
}: ChatSheetTarget & {
  /** From `useTalk` or `useCreateChat`: the chat lives with its button, so the button can show its state. */
  chat: Chat;
  /** The loop's supervisor is alive, from the dashboard's own poll. */
  live: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Puts focus back, for a chat whose button went with the sheet it was in. */
  onClosed?: () => void;
}) {
  const { state, dispatch, actions } = chat;
  const loop = target.loop ?? "";
  const ticket = target.ticket ?? null;
  const [draft, setDraft] = useState("");
  const [armingFix, setArmingFix] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const phone = usePhone();
  const place = useSideSheetPlace(open && phone);
  const started = state.chat?.create ?? null;
  // A create chat is one by the prop, or by the server's answer once started.
  const creating = started ?? target.create ?? null;
  const header = creating === null ? null : createHeader(creating, started);
  const controls = chatControls(state, live, header !== null);
  const entries = transcript(state.events);
  const source = state.chat === null || header !== null ? null : sourceLine(state.chat);
  const ended = controls.ended;
  const loopHref = page(`/loops/${encodeURIComponent(loop)}`);
  const answering = state.pending === "turn" || state.status === "running";
  // The turn is taken but nothing of the answer has come back yet: the panel
  // shows the agent thinking, so a sent question never sits there unanswered.
  const last = entries.at(-1);
  const waiting = answering && last?.kind === "operator" ? last : null;
  const shownTicket = state.ticket ?? ticket;
  useEffect(() => {
    if (state.mode === "fix") setArmingFix(false);
  }, [state.mode]);
  const ask = async (text: string) => {
    if (text === "" || !controls.composer.enabled) return;
    setDraft("");
    // The box stays typeable while the send is out: a refusal brings the
    // question back only if no newer draft was started meanwhile.
    if (!(await actions.send(text))) setDraft((current) => draftAfterRefusal(current, text));
  };
  const submit = () => ask(draft.trim());
  const fix = state.mode === "fix";
  // Drawn only when it has something: an empty strip on a phone would still be a line across the chat.
  const stopAndFix = controls.modeShown && (
    <StopAndFix state={state} controls={controls} loop={loop} onStop={() => void actions.stopAndFix()} onStopWaiting={actions.stopWaiting} />
  );
  const phoneSource: PhoneSource =
    state.refusal !== null && state.chat === null
      ? { tone: "bad", text: "Could not start", detail: noticeText(state.refusal), rest: <AnswerLine answer={state.refusal}><CommandNotice error={state.refusal} /></AnswerLine>, refusal: state.refusal }
      : header !== null
        ? header.detail === null
          ? { waiting: "Making the connector's worktree…" }
          : { tone: "info", text: header.note, detail: "", rest: header.detail }
        : source === null
          ? { waiting: "Finding the session behind the block…" }
          : { tone: source.resumed ? "good" : "warn", text: source.text, detail: source.detail, rest: <>{source.text} · {source.detail}<br />{source.title}</> };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-0 sm:max-w-4xl"
        style={place}
        data-chat-panel=""
        onCloseAutoFocus={onClosed && ((event) => {
          event.preventDefault();
          onClosed();
        })}
      >
        {phone ? (
          <>
            <PhoneHeader
              name={header?.title ?? loop}
              title={header?.title ?? `Talk to ${loop}${shownTicket === null ? "" : ` #${shownTicket}`}`}
              answering={answering}
              source={phoneSource}
            />
            {/* Apart from the header, which stays two lines; it scrolls where the keyboard leaves no room for all of it. */}
            <div className="min-h-0 overflow-y-auto border-b px-4 py-2 empty:hidden">{stopAndFix}</div>
          </>
        ) : (
          <SheetHeader className="gap-3 border-b px-4 py-3 pr-12 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <Blobatar name={header?.title ?? loop} className="size-10" blobatar={{ expression: answering ? thinking : idle, animate: "always" }} />
              <div className="min-w-0 flex-1 space-y-0.5">
                <SheetTitle className="flex flex-wrap items-baseline gap-x-2 text-base">
                  {header !== null ? (
                    <span>{header.title}</span>
                  ) : (
                    <>
                      <span>Talk to {loop}</span>
                      {shownTicket !== null && <span className="font-mono text-sm font-normal text-muted-foreground">#{shownTicket}</span>}
                    </>
                  )}
                </SheetTitle>
                {/* A div, not Radix's default p: a refusal's problems are a list. */}
                <SheetDescription asChild className="flex items-start gap-1.5 text-xs" data-chat-source="">
                  <div>
                    {state.refusal !== null && state.chat === null ? (
                      <AnswerLine className="text-status-bad">
                        Could not start: <CommandNotice error={state.refusal} />
                      </AnswerLine>
                    ) : header !== null ? (
                      header.detail === null ? (
                        <span className="shimmer">Making the connector's worktree…</span>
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
                      <span className="shimmer">Finding the session behind the block…</span>
                    ) : (
                      <>
                        {source.resumed ? (
                          <History className="mt-0.5 size-3.5 shrink-0 text-status-good" />
                        ) : (
                          <Sparkles className="mt-0.5 size-3.5 shrink-0 text-status-warn" />
                        )}
                        <Tip content={source.title}>
                          <span className="min-w-0 break-words">
                            <span className={cn("font-medium", source.resumed ? "text-status-good" : "text-status-warn")}>{source.text}</span> · {source.detail}
                          </span>
                        </Tip>
                      </>
                    )}
                  </div>
                </SheetDescription>
              </div>
            </div>
            {stopAndFix}
          </SheetHeader>
        )}

        <Conversation className="min-h-0" data-chat-transcript="">
          <ConversationContent className={cn(COLUMN, "gap-6 px-4 py-6 sm:px-6")} scrollClassName="scroll-fade-y">
            {/* While the start is out too: a refused start has ended, and says so in the header instead. */}
            {entries.length === 0 && !ended && (
              <EmptyChat
                loop={loop}
                outline={state.chat?.outline ?? null}
                disabled={!controls.composer.enabled}
                create={header?.title ?? null}
                onAsk={(text) => void ask(text)}
              />
            )}
            {entries.map((entry) => (
              <EntryView key={entry.seq} entry={entry} loop={loop} />
            ))}
            {waiting !== null && <PendingAnswer loop={loop} since={waiting.at} fix={fix} />}
          </ConversationContent>
          <ConversationScrollButton className="bottom-3" />
        </Conversation>

        {/* On a phone it keeps its height before the chat does, and scrolls past most of the screen: the message is its first part. */}
        <div className="border-t px-4 pt-3 pb-4 max-md:max-h-[70%] max-md:shrink-0 max-md:overflow-y-auto max-md:pt-2 max-md:pb-2 sm:px-6">
          <div className={cn(COLUMN, "space-y-2")}>
            {controls.banner !== null && (
              <p data-chat-banner="" className={cn("flex items-start gap-1.5 text-xs", TONE_TEXT[controls.banner.tone])}>
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words">{controls.banner.text}</span>
              </p>
            )}
            {state.refusal !== null && state.chat !== null && (
              // Not an AnswerLine: the row carries its data attribute.
              <div data-chat-refusal="" role="status" className="flex items-start gap-1.5 text-xs text-status-bad">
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
                {armingFix && state.mode === "ask" && (
                  <FixConfirm
                    loop={loop}
                    enabled={controls.fix.enabled}
                    onConfirm={() => {
                      setArmingFix(false);
                      void actions.mode("fix");
                    }}
                    onCancel={() => setArmingFix(false)}
                  />
                )}
                {controls.fixHint !== null && (
                  <p data-chat-fix-hint="" className="flex items-start gap-1.5 px-1 text-xs text-muted-foreground">
                    <Info className="mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0">{controls.fixHint}</span>
                  </p>
                )}
                <PromptInput
                  className={cn(fix && "border-status-warn/50 focus-within:border-status-warn/70 focus-within:ring-status-warn/20")}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                  }}
                >
                  <PromptInputTextarea
                    ref={composerRef}
                    aria-label="Message"
                    value={draft}
                    // Typeable while the agent answers (T3 Code's composer is): the next
                    // question can be written meanwhile, and the focus is not dropped
                    // onto the sheet. Only sending waits on the composer control.
                    disabled={state.chat === null}
                    placeholder={controls.composer.why ?? (header !== null ? "Describe the connector…" : fix ? "Tell it what to fix…" : "Ask why it is blocked…")}
                    onChange={(event) => setDraft(event.target.value)}
                    onSubmitKey={() => void submit()}
                  />
                  <PromptInputToolbar>
                    <PromptInputTools>
                      {controls.modeShown && (
                        <ModeToggle state={state} controls={controls} onAsk={() => void actions.mode("ask")} onArmFix={() => setArmingFix(true)} />
                      )}
                    </PromptInputTools>
                    <div className="flex min-w-0 items-center gap-2">
                      {/* The box stays typeable while sending is held, so a held send says why in
                          place of the key hint: Enter on it is otherwise a silent no-op. */}
                      {!controls.composer.enabled && draft.trim() !== "" ? (
                        <span data-chat-send-held="" className="min-w-0 truncate text-[11px] text-muted-foreground" title={controls.composer.why ?? undefined}>
                          Can't send yet: {controls.composer.why}
                        </span>
                      ) : (
                        // No key hint on a touch screen, where Enter is a new line and the button sends.
                        <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:flex [@media(pointer:coarse)]:hidden">
                          <Kbd>Enter</Kbd> send · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line
                        </span>
                      )}
                      <DisabledTip why={controls.composer.why} disabled={!controls.composer.enabled || draft.trim() === ""}>
                        <PromptInputSubmit
                          aria-label="Send"
                          busy={answering}
                          disabled={!controls.composer.enabled || draft.trim() === ""}
                        />
                      </DisabledTip>
                    </div>
                  </PromptInputToolbar>
                </PromptInput>
                {!controls.handbackShown ? null : state.handback.stage === "closed" ? (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-1">
                    <p className="min-w-0 text-[11px] text-muted-foreground">
                      {controls.unblockNeedsChat
                        ? "Ask the agent something first: the summary is drafted from the conversation."
                        : `Settled? Post the decision and restart ${loop}.`}
                    </p>
                    <DisabledTip why={controls.unblock.why} disabled={!controls.unblock.enabled}>
                      <Tip content={controls.unblock.why ?? "Draft a decision summary, edit it, then post it and restart the loop"}>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!controls.unblock.enabled}
                          onClick={() => void actions.draft()}
                        >
                          <LifeBuoy /> Unblock &amp; resume
                        </Button>
                      </Tip>
                    </DisabledTip>
                  </div>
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
              </>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
