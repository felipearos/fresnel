/**
 * The Claude accounts of a project's agents on a phone (#1043): a spent
 * account with its two ways out first, then who runs on what as rows, the ones
 * that need a hand on top, and one sheet that reads and changes whichever row
 * is open. `claude-accounts-model.ts` decides the order and the words.
 *
 * The sheet is drawn at every width, so a phone turned on its side keeps it;
 * only the rows are the phone's.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Clock, Loader2, Plus, RotateCcw, TriangleAlert, Undo2 } from "lucide-react";

import { CLAUDE_ACCOUNTS_PROJECT_TARGET, type ClaudeAccountsLoopView, type ClaudeAccountsRequest, type ClaudeAccountsTargetView, type ClaudeAccountsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  accountOptions,
  agentCounts,
  type AgentNeed,
  type AgentOrder,
  agentOrder,
  agentRow,
  ALL_AGENTS,
  allAgentsRow,
  choiceLine,
  firstWaiters,
  formAfterAccountPick,
  inheritedPolicyLine,
  isPicked,
  keptOrder,
  limitChoices,
  type Option,
  sourceTag,
  type SpentAlert,
  spentAlerts,
  switchedLine,
  timeLeft,
} from "./claude-accounts-model";
import { AccountsLink, PATH, type Said, SaidLine, useAccountsCommand, useAssignment } from "./claude-accounts-shared";
import { LocalOnlyNote } from "./command";
import { DetailSheet } from "./detail-sheet";
import { RecordList, RecordRow } from "./record-row";
import { RowsLoading } from "./setting-row";
import { Dot, TONE_TEXT } from "./shell-parts";
import { SummaryStrip } from "./summary-strip";
import { toast } from "./toast";
import { type DetailSheetControl, useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** The rows reach both edges of the screen; their own padding is the page's gutter. */
const ROWS = "-mx-4 divide-y border-y";

interface AgentAccountsPhoneProps {
  project: string;
  /** Whether the rows show. The sheet stays either way. */
  phone: boolean;
  /** Null until the accounts are read. */
  view: ClaudeAccountsView | null;
  /** Why the last read failed. */
  error: string | null;
  now: number;
  refresh: () => void;
  className?: string;
}

export function AgentAccountsPhone({ project, phone, view, error, now, refresh, className }: AgentAccountsPhoneProps) {
  const sheet = useDetailSheet("agent-account");
  /** With a problem of its own the view lists nobody, which says nothing about who there is. */
  const known = view !== null && view.problem === null ? view : null;
  const alerts = known === null ? [] : spentAlerts(known, now);
  const spent = useSpentAnswers(project, refresh, known, alerts);

  const [order, setOrder] = useState<AgentOrder | null>(null);
  if (known !== null) {
    // During render, not in an effect: a frame of the old order over a new crew would draw an agent that left.
    const next = order === null ? agentOrder(known.loops, null) : keptOrder(order, known.loops);
    if (next !== order) setOrder(next);
  }

  /** The targets with a change on its way, whichever sheet sent it: opened again, that sheet starts anew. */
  const [saving, setSaving] = useState<readonly string[]>([]);
  const track = async (target: string, answer: Promise<Said>): Promise<Said> => {
    setSaving((now) => [...now, target]);
    try {
      return await answer;
    } finally {
      setSaving((now) => now.filter((_, at) => at !== now.indexOf(target)));
    }
  };
  // A switch sends one change per agent, and a later one would write over a pick made meanwhile.
  const switching = [...spent.answers.values()].some((answer) => answer.sending === "switch");
  const waits = switching ? "The agents are being switched. Wait a moment." : sheet.record !== null && saving.includes(sheet.record) ? "Saving…" : null;

  return (
    <>
      {phone && (
        <section aria-label="Claude accounts" className={cn("space-y-3", className)}>
          <LocalOnlyNote route={PATH} />
          {view === null ? (
            error === null ? (
              <div className={ROWS}>
                <RowsLoading count={6} />
              </div>
            ) : (
              <p className={cn("text-sm [overflow-wrap:anywhere]", TONE_TEXT.bad)}>{error}</p>
            )
          ) : view.problem !== null ? (
            <p className={cn("text-sm [overflow-wrap:anywhere]", TONE_TEXT.bad)}>{view.problem}</p>
          ) : (
            <>
              <SpentCards alerts={alerts} spent={spent} now={now} />
              {view.problems.length > 0 && <Problems problems={view.problems} />}
              {view.accounts.length === 0 ? (
                <div className="space-y-3 text-sm text-muted-foreground">
                  <p>Every agent runs on the Factory's machine login. Register an account in Factory settings to run agents on another one.</p>
                  <AccountsLink className="h-11">
                    <Plus aria-hidden />
                    Add an account
                  </AccountsLink>
                </div>
              ) : (
                order !== null && <Agents view={view} order={order} onFilter={(filter) => setOrder(agentOrder(view.loops, filter))} sheet={sheet} />
              )}
            </>
          )}
        </section>
      )}
      {/* By record: what was picked and answered for one agent must not stay under the next. */}
      <AssignmentSheet key={sheet.record} project={project} sheet={sheet} view={known} now={now} refresh={refresh} waits={waits} track={track} />
    </>
  );
}

/* ------------------------------------------------------- the spent accounts */

type SpentAction = "switch" | "retry";

/** Whether what calls it is still there, for an answer that comes later. */
function useMounted(): { readonly current: boolean } {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

interface SpentAnswer {
  /** The alert as it was when its button was tapped: the refresh after a change takes it away. */
  alert: SpentAlert;
  /** On its way; null once it is answered. */
  sending: SpentAction | null;
  said: Said;
  /** A read has come without the alert, so one that comes later is a new alert. */
  left: boolean;
  /** The read on the page when it was answered: an alert that is still in a later one needs its buttons again. */
  over: ClaudeAccountsView | null;
}

type SpentAnswers = ReadonlyMap<string, SpentAnswer>;

/** The answers after a read: the same object when none changes, since this runs during render. */
function readOver(answers: SpentAnswers, alerts: readonly SpentAlert[]): SpentAnswers {
  const alerting = new Set(alerts.map((alert) => alert.account));
  const next = new Map(answers);
  let changed = false;
  for (const [account, answer] of answers) {
    // Several requests refresh the page between them, so an alert can go before its answer comes.
    if (answer.sending !== null || answer.left !== alerting.has(account)) continue;
    changed = true;
    if (answer.left) next.delete(account);
    else next.set(account, { ...answer, left: true });
  }
  return changed ? next : answers;
}

interface Spent {
  answers: SpentAnswers;
  view: ClaudeAccountsView | null;
  disabled: boolean;
  why: string | null;
  send: (alert: SpentAlert, action: SpentAction) => void;
}

/**
 * What the operator did about each spent account. The section holds it, not
 * the card: the refresh that follows a change takes the alert away, and its
 * answer would go with it unread.
 */
function useSpentAnswers(project: string, refresh: () => void, view: ClaudeAccountsView | null, alerts: readonly SpentAlert[]): Spent {
  const command = useAccountsCommand(project, refresh);
  const [answers, setAnswers] = useState<SpentAnswers>(new Map());
  /** False once the section is left. */
  const mounted = useMounted();
  const latest = useRef(view);
  useEffect(() => {
    latest.current = view;
  });
  if (view !== null) {
    const next = readOver(answers, alerts);
    if (next !== answers) setAnswers(next);
  }
  const put = (account: string, answer: SpentAnswer | null): void =>
    setAnswers((before) => {
      const next = new Map(before);
      if (answer === null) next.delete(account);
      else next.set(account, answer);
      return next;
    });
  const send = (alert: SpentAlert, action: SpentAction): void => {
    const requests: readonly ClaudeAccountsRequest[] = action === "switch" ? alert.requests : [{ action: "clear-limit", name: alert.account }];
    put(alert.account, { alert, sending: action, said: null, left: false, over: null });
    void command.runAll(requests).then((said) => {
      // The card is gone, and some of the agents were not moved.
      if (!mounted.current && said?.ok === false) toast({ tone: "error", title: `${alert.account} is still out of usage`, description: said.text, key: `spent-account-${alert.account}` });
      const text = action === "switch" && said?.ok === true ? switchedLine(alert) : said?.text;
      put(alert.account, said === null || text === undefined ? null : { alert, sending: null, said: { ok: said.ok, text }, left: false, over: latest.current });
    });
  };
  return { answers, view, disabled: command.disabled, why: command.why, send };
}

function SpentCards({ alerts, spent, now }: { alerts: readonly SpentAlert[]; spent: Spent; now: number }) {
  const alerting = new Set(alerts.map((alert) => alert.account));
  const gone = [...spent.answers.values()].filter((answer) => !alerting.has(answer.alert.account)).map((answer) => answer.alert);
  // By name, so a card does not move when its alert goes.
  const cards = [...alerts, ...gone].sort((a, b) => a.account.localeCompare(b.account));
  return cards.map((alert) => <SpentCard key={alert.account} alert={alert} current={alerting.has(alert.account)} spent={spent} now={now} />);
}

function SpentCard({ alert: read, current, spent, now }: { alert: SpentAlert; current: boolean; spent: Spent; now: number }) {
  const card = useRef<HTMLDivElement>(null);
  const [everyone, setEveryone] = useState(false);
  const answer = spent.answers.get(read.account);
  const sending = answer?.sending ?? null;
  const said = answer?.said ?? null;
  // While it is on its way the card stays as it was tapped: a read between two requests has half of it.
  const alert = sending !== null && answer !== undefined ? answer.alert : read;
  const open = sending !== null || (current && (said?.ok !== true || answer?.over !== spent.view));

  // The tapped button goes with the alert, and the focus would go to the top of the page.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body) card.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);

  const { shown, more } = firstWaiters(alert.loops);
  const names = (everyone ? alert.loops : shown).join(", ");
  const verb = alert.loops.length === 1 ? " is waiting." : " are waiting.";
  const act = (action: SpentAction) => () => {
    if (sending === null) spent.send(alert, action);
  };
  const button = "h-auto w-full whitespace-normal aria-disabled:opacity-50";
  return (
    <div
      ref={card}
      tabIndex={-1}
      data-spent-account={alert.account}
      className={cn("space-y-2 rounded-md border p-3 text-sm outline-none", open && "border-status-warn/50 bg-status-warn/10")}
    >
      {open ? (
        // The alert is this text only: the answer below is a status region of its own, and one inside the other is announced twice.
        <div role="alert" className="[overflow-wrap:anywhere]">
          <p className={cn("flex items-start gap-1.5 font-medium", TONE_TEXT.warn)}>
            <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {alert.account} is out of usage, resets in {timeLeft(alert.until, now)}
            </span>
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {names}
            {(more === 0 || everyone) && verb}
            {more > 0 && (
              <>
                {" "}
                {/* It reaches a thumb's height above and below the line, short of the buttons under it. */}
                <button
                  type="button"
                  aria-expanded={everyone}
                  onClick={() => setEveryone(!everyone)}
                  className="relative cursor-pointer rounded-sm text-foreground underline underline-offset-2 outline-none after:absolute after:-inset-x-1 after:-top-4 after:-bottom-2 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {everyone ? "Show fewer" : `and ${more} more`}
                </button>
              </>
            )}
            {more > 0 && !everyone && verb}
          </p>
          {alert.switchTo === null && <p className="text-xs leading-5 text-muted-foreground">No other account is free.</p>}
        </div>
      ) : (
        <p className="font-medium [overflow-wrap:anywhere]">{alert.account}</p>
      )}
      {open && (
        // The height is the row's: a page may set a lower least height on its buttons.
        <div className="grid auto-rows-[minmax(2.75rem,auto)] grid-cols-2 gap-2">
          {alert.switchTo === null ? (
            <AccountsLink className={button}>
              <Plus aria-hidden />
              Add an account
            </AccountsLink>
          ) : (
            // Not `disabled` while one is on its way: that takes the focus off the button.
            <Button type="button" className={cn(button, "[overflow-wrap:anywhere]")} disabled={spent.disabled} aria-disabled={sending !== null || undefined} onClick={act("switch")}>
              {sending === "switch" ? "Switching…" : `Switch ${alert.loops.length === 1 ? "it" : "them"} to ${alert.switchTo}`}
            </Button>
          )}
          <Button type="button" variant="outline" className={button} disabled={spent.disabled} aria-disabled={sending !== null || undefined} onClick={act("retry")}>
            {sending === "retry" ? <Loader2 aria-hidden className="animate-spin" /> : <RotateCcw aria-hidden />}
            Try again now
          </Button>
        </div>
      )}
      {open && spent.disabled && spent.why !== null && <p className="text-xs text-muted-foreground">{spent.why}</p>}
      {said !== null && (
        <div className="leading-5 [overflow-wrap:anywhere]">
          <SaidLine said={said} />
        </div>
      )}
    </div>
  );
}

/** How many problems show, cut to a line each, before a tap opens them all. */
const FIRST_PROBLEMS = 2;

/** One button over all the lines: any of them may be cut, and nothing else would show the rest. */
function Problems({ problems }: { problems: readonly string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? problems : problems.slice(0, FIRST_PROBLEMS);
  return (
    <div className="-mx-4 border-y">
      <button
        type="button"
        aria-expanded={all}
        onClick={() => setAll(!all)}
        className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 px-4 py-2 text-left text-xs leading-5 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
      >
        <TriangleAlert aria-hidden className={cn("size-4 shrink-0", TONE_TEXT.warn)} />
        <span className="min-w-0 flex-1">
          {shown.map((problem) => (
            <span key={problem} className={cn("block", TONE_TEXT.warn, all ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate")}>
              {problem}{" "}
            </span>
          ))}
          {problems.length > FIRST_PROBLEMS && <span className="block font-medium">{all ? "Show fewer" : `Show all ${problems.length}`}</span>}
        </span>
        <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", all && "rotate-180")} />
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- the rows */

function Agents({ view, order, onFilter, sheet }: { view: ClaudeAccountsView; order: AgentOrder; onFilter: (filter: AgentNeed | null) => void; sheet: DetailSheetControl }) {
  const tf = useTimeFormat();
  const everyone = allAgentsRow(view.project, view.accounts);
  const counts = agentCounts(view.loops);
  const byName = new Map(view.loops.map((loop) => [loop.loop, loop]));
  const loops = order.names.flatMap((name) => byName.get(name) ?? []);
  return (
    <>
      <div className={ROWS}>
        <RecordRow
          className="min-h-14 px-4"
          strong
          title={ALL_AGENTS}
          value={<span className="block max-w-[55vw] truncate">{everyone.account}</span>}
          facts={[everyone.onLimit]}
          {...sheet.row(CLAUDE_ACCOUNTS_PROJECT_TARGET)}
        />
      </div>
      <SummaryStrip
        label="Agents by state"
        chosen={order.filter}
        onChoose={(id) => onFilter(id as AgentNeed | null)}
        counters={[
          { id: "stopped", count: counts.stopped, label: "stopped", tone: "bad", filter: true },
          { id: "waiting", count: counts.waiting, label: "waiting", tone: "warn", filter: true },
          { id: "running", count: counts.running, label: "running", filter: true },
        ]}
      />
      {loops.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">{order.filter === null ? "No agents yet." : `No agent is ${order.filter} now.`}</p>
      ) : (
        <div className="-mx-4 border-y">
          {/* By filter: "Show all" was asked of the list before it. */}
          <RecordList key={order.filter ?? "all"} groups={[{ items: loops }]} first={order.first} itemKey={(loop) => loop.loop} render={(loop) => <AgentLine loop={loop} format={(iso) => tf.time(iso)} sheet={sheet} />} />
        </div>
      )}
    </>
  );
}

function AgentLine({ loop, format, sheet }: { loop: ClaudeAccountsLoopView; format: (iso: string) => string; sheet: DetailSheetControl }) {
  const { text, tone, source } = agentRow(loop, format);
  const needsHand = tone === "warn" || tone === "bad";
  return (
    <RecordRow
      className="min-h-14 px-4"
      leading={<Dot tone={tone} />}
      title={<span className="font-mono">{loop.loop}</span>}
      facts={[needsHand ? <span className={TONE_TEXT[tone]}>{text}</span> : text, source]}
      firstGives
      {...sheet.row(loop.loop)}
    />
  );
}

/* --------------------------------------------------------------- the sheet */

interface Assigned {
  label: string;
  loop: boolean;
  own: boolean;
  state: ClaudeAccountsTargetView | null;
  /** The view it was read in, whose accounts are the choices. */
  view: ClaudeAccountsView;
}

function assignedOf(record: string | null, view: ClaudeAccountsView): Assigned | null {
  if (record === CLAUDE_ACCOUNTS_PROJECT_TARGET) return { label: ALL_AGENTS, loop: false, own: false, state: view.project, view };
  const loop = view.loops.find((entry) => entry.loop === record);
  return loop === undefined ? null : { label: loop.loop, loop: true, own: loop.own, state: loop, view };
}

/**
 * One record's sheet and what is being done to it. The state is held here and
 * not in the sheet, whose content goes when it closes: a save answered after
 * that would be lost.
 */
function AssignmentSheet({ project, sheet, view, now, refresh, waits, track }: {
  project: string;
  sheet: DetailSheetControl;
  view: ClaudeAccountsView | null;
  now: number;
  refresh: () => void;
  /** Why nothing can be picked for a moment, or null. */
  waits: string | null;
  track: (target: string, answer: Promise<Said>) => Promise<Said>;
}) {
  const at = view === null ? null : assignedOf(sheet.record, view);
  // A read that lists nobody could not read the crew, so nobody is gone by it.
  const found = at === null && (view === null || view.loops.length === 0) ? undefined : at;
  /** The last read that had it: an agent that leaves is still drawn, and must not turn into one with nothing set. */
  const [seen, setSeen] = useState<ClaudeAccountsView | null>(null);
  if (found != null && seen !== view) setSeen(view);
  const row = found ?? (seen === null ? null : assignedOf(sheet.record, seen));

  const target = sheet.record ?? CLAUDE_ACCOUNTS_PROJECT_TARGET;
  const assignment = useAssignment({ project, target, loop: row?.loop ?? false, own: row?.own ?? false, state: row?.state ?? null, view: row?.view ?? null, refresh, stays: true });

  // An answer is read once: opened again, the sheet starts without it.
  const [wasOpen, setWasOpen] = useState(sheet.isOpen);
  if (wasOpen !== sheet.isOpen) {
    setWasOpen(sheet.isOpen);
    if (sheet.isOpen) assignment.forget();
  }

  /** Another agent's sheet in between starts this one anew: the record is on show again then, but this answer is not. */
  const mounted = useMounted();
  const settle = async (answer: Promise<Said>): Promise<void> => {
    const said = await track(target, answer);
    if (said === null || (mounted.current && sheet.isOn(target))) return;
    toast({ tone: said.ok ? "success" : "error", title: said.ok ? (row?.label ?? target) : `${row?.label ?? target} was not changed`, description: said.text, key: `agent-account-${target}` });
  };

  return (
    <DetailSheet sheet={sheet} find={() => found}>
      {(shown) => ({
        title: shown.loop ? <span className="font-mono">{shown.label}</span> : shown.label,
        body: <AssignmentBody assigned={shown} assignment={assignment} gone={found === null} now={now} waits={waits} settle={settle} />,
        foot: <AssignmentFoot assignment={assignment} waits={waits} settle={settle} />,
      })}
    </DetailSheet>
  );
}

type Assignment = ReturnType<typeof useAssignment>;

function AssignmentBody({ assigned, assignment, gone, now, waits, settle }: { assigned: Assigned; assignment: Assignment; gone: boolean; now: number; waits: string | null; settle: Settle }) {
  const tf = useTimeFormat();
  const { loop, state, view } = assigned;
  const { command, form, save } = assignment;
  const current = state === null ? null : choiceLine(state.choice, (iso) => tf.time(iso));
  const off = command.disabled || gone;
  const pick = (next: typeof form): void => void settle(save(next));
  const pending = command.pending || waits !== null;
  return (
    <div className="space-y-5">
      {state !== null && current !== null && (
        <div className="space-y-1 [overflow-wrap:anywhere]">
          <p className={cn("flex items-center gap-2 text-sm font-medium", TONE_TEXT[current.tone])}>
            <Dot tone={current.tone} />
            <span className="min-w-0">{current.text}</span>
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">{state.choice.detail}</p>
          <p className="text-xs">{sourceTag(state.source, loop).label}</p>
        </div>
      )}
      <Choices
        label="Account"
        options={accountOptions(view.accounts, loop, { project: view.project, self: state, detected: view.detected, now })}
        value={form.account}
        off={off}
        pending={pending}
        onPick={(account) => pick(formAfterAccountPick(form, account, view.accounts))}
      />
      {isPicked(form) ? (
        <Choices label="If out of usage" options={limitChoices(view.accounts, form.account)} value={form.onLimit} off={off} pending={pending} onPick={(onLimit) => pick({ ...form, onLimit })} />
      ) : (
        <div className="space-y-1 text-sm">
          <p className="font-medium">If out of usage</p>
          <p className="text-muted-foreground [overflow-wrap:anywhere]">{inheritedPolicyLine(loop, view.project, view.accounts, form, state)}</p>
        </div>
      )}
    </div>
  );
}

function Choices({ label, options, value, off, pending, onPick }: {
  label: string;
  options: readonly Option[];
  value: string;
  /** Nothing can be changed here. */
  off: boolean;
  /** A pick is being saved. */
  pending: boolean;
  onPick: (value: string) => void;
}) {
  const heading = useId();
  return (
    <div>
      <p id={heading} className="pb-1 text-sm font-medium">
        {label}
      </p>
      <div role="radiogroup" aria-labelledby={heading} className="-mx-4 divide-y border-y">
        {options.map((option) => {
          const chosen = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={chosen}
              disabled={off || option.disabled === true}
              // Not `disabled` while a pick is saved: that takes the focus off the one just tapped.
              aria-disabled={pending || undefined}
              onClick={() => {
                if (!pending && !chosen) onPick(option.value);
              }}
              className={cn(
                "flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-2 text-left text-sm leading-5 transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted disabled:pointer-events-none aria-disabled:cursor-default",
                // The chosen one stays readable where nothing can be changed.
                chosen ? "font-medium" : "disabled:opacity-50 aria-disabled:opacity-50",
              )}
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{option.label}</span>
              <Check aria-hidden className={cn("size-4 shrink-0", !chosen && "invisible")} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

type Settle = (answer: Promise<Said>) => Promise<void>;

/** Always there, so the choices above do not move when an answer comes. */
function AssignmentFoot({ assignment, waits, settle }: { assignment: Assignment; waits: string | null; settle: Settle }) {
  const { command, said, undo, undoLast } = assignment;
  return (
    <div className="flex min-h-11 w-full min-w-0 items-center gap-2">
      <div className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
        {command.pending ? (
          <p role="status">Saving…</p>
        ) : waits !== null ? (
          <p role="status">{waits}</p>
        ) : said !== null ? (
          <SaidLine said={said} />
        ) : (
          <p>{command.disabled && command.why !== null ? command.why : "A change is saved at once and applies at the next iteration."}</p>
        )}
      </div>
      {undo !== null && said?.ok === true && !command.pending && waits === null && (
        <Button type="button" variant="outline" className="h-11" disabled={command.disabled} onClick={() => void settle(undoLast(undo))}>
          <Undo2 aria-hidden />
          Undo
        </Button>
      )}
    </div>
  );
}
