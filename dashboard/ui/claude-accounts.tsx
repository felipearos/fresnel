/**
 * Claude accounts, in the two Settings scopes they belong to. **Agents**, on
 * a project's Agents page: which account the project and each agent runs on
 * and what happens when that account is out of usage, with an alert for a
 * spent account agents wait on; each row says whether it follows the Factory
 * (the machine login), the project, or sets its own. **Accounts**, in the
 * Factory's Settings: the accounts this machine has, registered and found,
 * adding, logging in, retrying and removing them.
 *
 * Every change goes through `POST /api/claude-accounts`, which runs the
 * harness's `runners/claude-account.ts`; the agents pick a change up before their
 * next iteration, with no commit and no restart.
 *
 * Local only, like the route: the accounts live on this machine.
 */
import { useEffect, useRef, useState } from "react";
import { Link as RouterLink } from "@tanstack/react-router";
import { Bot, Clock, Copy, KeyRound, Layers, LoaderCircle, Pencil, Plus, RotateCcw, SquareTerminal, Undo2 } from "lucide-react";

import {
  CLAUDE_ACCOUNT_NAME_PATTERN,
  CLAUDE_ACCOUNTS_PROJECT_TARGET,
  type ClaudeAccountDetectedView,
  type ClaudeAccountsAnswer,
  type ClaudeAccountsRequest,
  type ClaudeAccountsTargetView,
  type ClaudeAccountsView,
  type ClaudeAccountView,
} from "../contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { Confirming } from "./agents";
import { FormSection } from "./form-section";
import { AnswerLine, LocalOnlyNote, useCommand, useCommandAvailability } from "./command";
import { noticeText } from "./command-model";
import { copyText } from "./copy-text";
import { settleWrite } from "./form-draft-session";
import {
  ALL_AGENTS,
  accountOptions,
  attentionCount,
  choiceLine,
  defaultDir,
  formAfterAccountPick,
  formChanged,
  formFromTarget,
  foundWho,
  inheritedPolicyLine,
  isLimited,
  isPicked,
  limitOptions,
  loginCommand,
  normalizeName,
  removalImpact,
  requestFromForm,
  restoreRequest,
  savedLine,
  sourceTag,
  spentAlerts,
  timeLeft,
  unregistered,
  waitingOn,
  type RowForm,
  type SourceTag,
  type SpentAlert,
} from "./claude-accounts-model";
import { SkeletonTable } from "./loading";
import { useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { LOCAL_ONLY } from "./remote-model";
import { Dot, TONE_TEXT } from "./shell-parts";
import { useClaudeAccounts, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const PATH = "/api/claude-accounts";
/** How long a "Saved" line and its Undo stay on a row. */
const SAVED_MS = 8_000;

/** The route's answer when it carries what a line needs; else null, an unreadable answer. */
function readAccountsAnswer(value: unknown): ClaudeAccountsAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const { ok, message } = value as { ok?: unknown; message?: unknown };
  return typeof ok === "boolean" && typeof message === "string" ? (value as ClaudeAccountsAnswer) : null;
}

type Said = { ok: boolean; text: string } | null;
/** Which half a page shows: a project's agents, or the machine's accounts. */
type Show = "agents" | "accounts";

/** Send one change and settle it to a line to show; the read is refreshed whatever the answer. */
function useAccountsCommand(project: string, refresh: () => void) {
  const command = useCommand(PATH);
  const run = async (request: ClaudeAccountsRequest): Promise<Said> => {
    const result = await command.send<ClaudeAccountsAnswer>(request, { project });
    // The shared settle step (#336): a cancel shows nothing, an empty answer says so in the command module's words.
    const settled = settleWrite(result, readAccountsAnswer, refresh);
    if (settled === null) return null;
    if (!settled.ok) return { ok: false, text: noticeText(settled.error) };
    return { ok: settled.answer.ok, text: settled.answer.message };
  };
  /** Several changes in order, stopping at the first refusal: "Register all", "Switch them". */
  const runAll = async (requests: readonly ClaudeAccountsRequest[]): Promise<Said> => {
    let last: Said = null;
    for (const [index, request] of requests.entries()) {
      last = await run(request);
      if (last === null || !last.ok) {
        // Say what already took effect: the ones before the refusal are not rolled back.
        if (last === null || index === 0) return last;
        return { ok: false, text: `${index} of ${requests.length} done, then stopped: ${last.text}` };
      }
    }
    return last;
  };
  return { ...command, run, runAll };
}

function SaidLine({ said }: { said: Said }) {
  if (said === null) return null;
  // `inline`, so a line that sits in a plain div or a table cell keeps that box's line height.
  return <AnswerLine answer={said} className={cn("inline text-xs whitespace-pre-line", said.ok ? "text-muted-foreground" : TONE_TEXT.bad)}>{said.text}</AnswerLine>;
}

/** The Factory's Accounts page, where an account is registered: what "add one" leads to from a project. */
function AccountsLink({ children }: { children: React.ReactNode }) {
  return (
    <Button size="sm" variant="outline" asChild>
      <RouterLink to="/settings/$section" params={{ section: "accounts" }}>
        {children}
      </RouterLink>
    </Button>
  );
}

export function ClaudeAccounts({ project, show, className }: { project: string; show: Show; className?: string }) {
  const { read, refresh } = useClaudeAccounts(project);
  // A 404 draws nothing, so there is no old data on the screen either.
  useOldData(read.state === "error" && read.status === 404 ? null : oldDataOf(read));
  // The route is local only, so its lock says whether this is the remote page.
  const remote = useCommandAvailability(PATH).why === LOCAL_ONLY;
  // The remote page (which reads nothing, so stays loading), or a server without the route.
  if (read.state === "loading" && remote) return null;
  if (read.state === "error" && read.status === 404) return null;
  // A failed poll after a good one keeps the last answer.
  const view: ClaudeAccountsView | null = read.state === "loading" ? null : read.data;
  const now = Date.now();
  const agents = show === "agents";
  return (
    <FormSection
      className={className}
      title={agents ? "Accounts per agent" : "Registered accounts"}
      blurb={agents ? "Unset rows follow the project; the project follows the Factory's machine login." : "Registered here, usable by every project's agents."}
      icon={agents ? Bot : KeyRound}
      help="The accounts live on this machine. A change applies at each agent's next iteration: nothing is committed and no agent restarts."
    >
      <div className="space-y-3" aria-label="Claude accounts">
        <LocalOnlyNote route={PATH} />
        {/* Loading draws the section at once, the rows to come in the table they fill. */}
        {read.state === "loading" ? (
          <SkeletonTable columns={agents ? ["Agent", "Account"] : ["Account", "Status"]} rows={3} className="rounded-none border-0" />
        ) : view === null ? (
          <p className={cn("text-xs", TONE_TEXT.bad)}>{read.state === "error" ? read.message : "Unreadable"}</p>
        ) : view.problem !== null ? (
          <p className={cn("text-xs", TONE_TEXT.bad)}>{view.problem}</p>
        ) : (
          <>
            {view.problems.length > 0 && (
              <ul className={cn("list-disc space-y-0.5 pl-4 text-xs", TONE_TEXT.warn)}>
                {view.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            )}
            {agents ? (
              <div className="space-y-3">
                <Alerts project={project} view={view} now={now} refresh={refresh} />
                <Assignments project={project} view={view} now={now} refresh={refresh} />
              </div>
            ) : (
              <>
                {attentionCount(view.accounts, now) > 0 && (
                  <p className={cn("text-xs", TONE_TEXT.warn)}>{attentionCount(view.accounts, now)} account(s) need attention.</p>
                )}
                <Accounts project={project} view={view} now={now} refresh={refresh} />
              </>
            )}
          </>
        )}
      </div>
    </FormSection>
  );
}

const TAG_CLASS: Record<SourceTag["kind"], string> = {
  factory: "border-factory/50 text-factory-wait",
  project: "border-border text-muted-foreground",
  own: "border-status-warn/50 text-status-warn",
  config: "border-border text-muted-foreground",
};

/** Where a row's account comes from: the Factory, the project, or set on the row itself. */
function SourceBadge({ tag }: { tag: SourceTag }) {
  const Icon = tag.kind === "own" ? Pencil : Layers;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-px text-[11px] whitespace-nowrap", TAG_CLASS[tag.kind])}>
      <Icon aria-hidden className="size-3" />
      {tag.label}
    </span>
  );
}

/* ------------------------------------------------------------ agents tab */

/** A spent account agents wait on, where the operator assigns accounts, with the fix beside it. */
function Alerts({ project, view, now, refresh }: { project: string; view: ClaudeAccountsView; now: number; refresh: () => void }) {
  const alerts = spentAlerts(view, now);
  if (alerts.length === 0) return null;
  return (
    <div className="space-y-2">
      {alerts.map((alert) => (
        <SpentAlertCard key={alert.account} project={project} alert={alert} now={now} refresh={refresh} />
      ))}
    </div>
  );
}

function SpentAlertCard({ project, alert, now, refresh }: { project: string; alert: SpentAlert; now: number; refresh: () => void }) {
  const command = useAccountsCommand(project, refresh);
  const [said, setSaid] = useState<Said>(null);
  const busy = command.disabled || command.pending;
  const who = alert.loops.length === 1 ? `${alert.loops[0]} is waiting` : `${alert.loops.join(", ")} are waiting`;
  return (
    <div className="space-y-2 rounded-md border border-status-warn/50 bg-status-warn/10 p-3 text-sm">
      {/* The alert is this text only: the answer line below is its own status region, and one inside the other is announced twice. */}
      <div role="alert">
        <div className={cn("flex items-center gap-1.5 font-medium", TONE_TEXT.warn)}>
          <Clock className="size-3.5" />
          {alert.account} is out of usage · resets in {timeLeft(alert.until, now)}
        </div>
        <div className="text-xs text-muted-foreground">{who}.</div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {alert.switchTo !== null ? (
          <DisabledTip why={command.why} disabled={busy}>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void command
                  .runAll(alert.requests)
                  .then((answer) => setSaid(answer?.ok ? { ok: true, text: `Saved · ${alert.loops.join(", ")} move to ${alert.switchTo} from their next iteration` } : answer))
              }
            >
              {command.pending ? "Switching…" : `Switch ${alert.loops.length === 1 ? "it" : "them"} to ${alert.switchTo}`}
            </Button>
          </DisabledTip>
        ) : (
          <AccountsLink>No other account is free: add one</AccountsLink>
        )}
        <DisabledTip why={command.why} disabled={busy}>
          <Tip content="Use this if the limit was lifted early (new plan, extra usage)">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void command.run({ action: "clear-limit", name: alert.account }).then(setSaid)}
            >
              <RotateCcw className="size-3.5" />
              Try again now
            </Button>
          </Tip>
        </DisabledTip>
        <SaidLine said={said} />
      </div>
    </div>
  );
}

function Assignments({ project, view, now, refresh }: { project: string; view: ClaudeAccountsView; now: number; refresh: () => void }) {
  if (view.accounts.length === 0) {
    return (
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>Every agent runs on the Factory's machine login. Register an account in Factory settings to run agents on another one.</p>
        <AccountsLink>
          <Plus className="size-3.5" />
          Add an account
        </AccountsLink>
      </div>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Agent</TableHead>
          <TableHead>Account</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <AssignmentRow project={project} label={ALL_AGENTS} target={CLAUDE_ACCOUNTS_PROJECT_TARGET} loop={false} own={false} state={view.project} view={view} now={now} refresh={refresh} />
        {view.loops.map((loop) => (
          <AssignmentRow key={loop.loop} project={project} label={loop.loop} target={loop.loop} loop own={loop.own} state={loop} view={view} now={now} refresh={refresh} />
        ))}
      </TableBody>
    </Table>
  );
}

function AssignmentRow({
  project,
  label,
  target,
  loop,
  own,
  state,
  view,
  now,
  refresh,
}: {
  project: string;
  label: string;
  target: string;
  loop: boolean;
  own: boolean;
  state: ClaudeAccountsTargetView | null;
  view: ClaudeAccountsView;
  now: number;
  refresh: () => void;
}) {
  const tf = useTimeFormat();
  const accounts = view.accounts;
  const initial = formFromTarget(state, loop, own, accounts);
  const [form, setForm] = useState<RowForm>(initial);
  const [said, setSaid] = useState<Said>(null);
  /** The request that restores the rule as it was before the last saved change, for Undo while the "Saved" line shows. */
  const [undo, setUndo] = useState<ClaudeAccountsRequest | null>(null);
  /**
   * The last change this row saved, until a read reflects it: the next pick
   * compares with it and Undo restores it, so two quick picks before the
   * poll catches up never fall back to the stale read.
   */
  const [confirmed, setConfirmed] = useState<{ form: RowForm; request: ClaudeAccountsRequest } | null>(null);
  const command = useAccountsCommand(project, refresh);
  const key = `${initial.account}|${initial.onLimit}`;
  /**
   * The read the pick was made over. A new one replaces the pick and what was
   * confirmed, adjusted during render rather than in an effect (#337), so the
   * row never draws one frame of the stale pick over a changed read.
   */
  const [over, setOver] = useState(key);
  if (over !== key) {
    setOver(key);
    setForm(initial);
    setConfirmed(null);
  }
  // A success line fades; a refusal stays until the next change.
  useEffect(() => {
    if (said === null || !said.ok) return;
    const timer = setTimeout(() => {
      setSaid(null);
      setUndo(null);
    }, SAVED_MS);
    return () => clearTimeout(timer);
  }, [said]);

  const save = async (next: RowForm) => {
    setForm(next);
    if (!formChanged(confirmed?.form ?? initial, next)) return;
    const restore = confirmed?.request ?? restoreRequest(target, state, loop, own);
    const request = requestFromForm(target, next, accounts);
    setSaid(null);
    setUndo(null);
    const answer = await command.run(request);
    setSaid(answer !== null && answer.ok ? { ok: true, text: savedLine(target, next, view.project) } : answer);
    if (answer !== null && answer.ok) {
      setUndo(restore);
      setConfirmed({ form: next, request });
    }
  };
  const undoLast = async (request: ClaudeAccountsRequest) => {
    setUndo(null);
    // Until the next read, nothing local is known to be saved: compare the next pick with the read again.
    setConfirmed(null);
    const answer = await command.run(request);
    setSaid(answer !== null && answer.ok ? { ok: true, text: "Undone" } : answer);
  };
  const picked = isPicked(form);
  // A short time in the global zone: the full one is the line's title, and the Accounts tab says how long is left.
  const current = state === null ? null : choiceLine(state.choice, (iso) => tf.time(iso));
  const disabled = command.disabled || command.pending;
  const options = accountOptions(accounts, loop, { project: view.project, self: state, detected: view.detected, now });
  return (
    <TableRow>
      <TableCell className="align-top font-medium">
        {loop ? <span className="font-mono">{label}</span> : label}
        {current !== null && (
          <Tip content={state?.choice.detail}>
            <div className={cn("flex min-w-36 items-center gap-1.5 text-xs font-normal whitespace-normal", TONE_TEXT[current.tone])}>
              <Dot tone={current.tone} />
              {command.pending ? "Saving…" : current.text}
            </div>
          </Tip>
        )}
      </TableCell>
      <TableCell className="space-y-1.5 align-top">
        <div>
          <Select value={form.account} disabled={disabled} onValueChange={(account) => void save(formAfterAccountPick(form, account, accounts))}>
            <DisabledTip why={command.why} disabled={disabled} className="max-w-full">
              <SelectTrigger size="sm" className="w-72 max-w-full" aria-label={`Account for ${label}`}>
                <SelectValue />
              </SelectTrigger>
            </DisabledTip>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {state !== null && (
            <div className="mt-1">
              <SourceBadge tag={sourceTag(state.source, loop)} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>If out of usage:</span>
          {picked ? (
            <Select value={form.onLimit} disabled={disabled} onValueChange={(onLimit) => void save({ ...form, onLimit })}>
              <SelectTrigger size="sm" className="w-52 max-w-full" aria-label={`When ${label}'s account is out of usage`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {limitOptions(accounts, form.account).map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="whitespace-normal">{inheritedPolicyLine(loop, view.project, accounts, form, state)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1 whitespace-normal">
          <SaidLine said={said} />
          {undo !== null && said?.ok === true && (
            <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs max-md:h-8" disabled={disabled} onClick={() => void undoLast(undo)}>
              <Undo2 className="size-3" />
              Undo
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/* ---------------------------------------------------------- accounts tab */

function Accounts({ project, view, now, refresh }: { project: string; view: ClaudeAccountsView; now: number; refresh: () => void }) {
  const found = unregistered(view.detected);
  const registerAll = useAccountsCommand(project, refresh);
  const [said, setSaid] = useState<Said>(null);
  const taken = new Set(view.accounts.map((account) => account.name));
  return (
    <div className="space-y-3">
      {view.accounts.length === 0 && found.length === 0 ? (
        <p className="text-xs text-muted-foreground">No account yet. Add one below, then log it in.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Account</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.accounts.map((account) => (
              <AccountRow key={account.name} project={project} account={account} view={view} now={now} refresh={refresh} />
            ))}
            {found.map((entry) => (
              <FoundRow key={entry.configDir} project={project} entry={entry} taken={taken} refresh={refresh} />
            ))}
          </TableBody>
        </Table>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {found.length > 1 && (
          <DisabledTip why={registerAll.why} disabled={registerAll.disabled || registerAll.pending}>
            <Button
              size="sm"
              variant="ghost"
              disabled={registerAll.disabled || registerAll.pending}
              onClick={() =>
                void registerAll.runAll(found.map((entry) => ({ action: "add", name: entry.suggestedName, dir: entry.configDir }))).then(setSaid)
              }
            >
              <Plus className="size-3.5" />
              {registerAll.pending ? "Registering…" : `Register all found (${found.length})`}
            </Button>
          </DisabledTip>
        )}
        <SaidLine said={said} />
      </div>
      <NewAccount project={project} refresh={refresh} />
    </div>
  );
}

/** A Claude directory found on this machine, not registered yet: one click registers it under its suggested name. */
function FoundRow({ project, entry, taken, refresh }: { project: string; entry: ClaudeAccountDetectedView; taken: ReadonlySet<string>; refresh: () => void }) {
  const command = useAccountsCommand(project, refresh);
  const [said, setSaid] = useState<Said>(null);
  const [name, setName] = useState(entry.suggestedName);
  const normalized = normalizeName(name);
  const nameOk = CLAUDE_ACCOUNT_NAME_PATTERN.test(normalized) && !taken.has(normalized);
  return (
    <TableRow className="text-muted-foreground">
      <TableCell className="align-top">
        <Input
          className="h-7 w-40 font-mono text-xs max-md:h-8 max-md:text-base"
          aria-label={`Name for ${entry.configDir}`}
          value={name}
          disabled={command.disabled}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="mt-0.5 text-xs">{foundWho(entry)}</div>
        <div className="font-mono text-xs">{entry.configDir}</div>
      </TableCell>
      <TableCell className="space-y-1.5 align-top text-xs whitespace-normal">
        <div>Found on this machine, not registered</div>
        <DisabledTip why={command.why} disabled={!nameOk || command.disabled || command.pending}>
          <Button
            size="sm"
            variant="outline"
            disabled={!nameOk || command.disabled || command.pending}
            onClick={() => void command.run({ action: "add", name: normalized, dir: entry.configDir }).then(setSaid)}
          >
            <Plus className="size-3.5" />
            {command.pending ? "Registering…" : "Register"}
          </Button>
        </DisabledTip>
        <div>
          <SaidLine said={said} />
        </div>
      </TableCell>
    </TableRow>
  );
}

function AccountRow({ project, account, view, now, refresh }: { project: string; account: ClaudeAccountView; view: ClaudeAccountsView; now: number; refresh: () => void }) {
  const tf = useTimeFormat();
  const command = useAccountsCommand(project, refresh);
  const [said, setSaid] = useState<Said>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  /** A terminal was opened (or the line copied) for this account: the page now waits for the login to land. */
  const [awaiting, setAwaiting] = useState(false);
  const limited = isLimited(account, now);
  const line = loginCommand(account.configDir);
  // Say so when a login finishes in the terminal: the next read flips the row, and nothing else would.
  const wasLoggedIn = useRef(account.loggedIn);
  useEffect(() => {
    if (!wasLoggedIn.current && account.loggedIn) {
      setSaid({ ok: true, text: `${account.name} is logged in${account.email === null ? "" : ` as ${account.email}`}` });
      setAwaiting(false);
    }
    wasLoggedIn.current = account.loggedIn;
  }, [account.loggedIn, account.email, account.name]);
  // A success line fades, as the assignments' do; a refusal stays.
  useEffect(() => {
    if (said === null || !said.ok) return;
    const timer = setTimeout(() => setSaid(null), SAVED_MS);
    return () => clearTimeout(timer);
  }, [said]);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    void copyText(line).then((ok) => {
      setCopied(ok);
      if (ok) setAwaiting(true);
    });
  };
  const waiting = limited ? waitingOn(view, account.name) : [];
  const impact = removalImpact(view, account.name);
  const busy = command.disabled || command.pending;
  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="font-mono">{account.name}</div>
        <div className="text-xs">
          {account.email ?? <span className="text-muted-foreground">not logged in</span>}
          {account.organization !== null && <span className="text-muted-foreground"> · {account.organization}</span>}
        </div>
        <div className="font-mono text-xs text-muted-foreground">{account.configDir}</div>
      </TableCell>
      <TableCell className="space-y-1.5 align-top text-xs whitespace-normal">
        {!account.loggedIn ? (
          <>
            <div className={TONE_TEXT.warn}>Not logged in</div>
            <div className="flex flex-wrap items-center gap-1.5">
              <DisabledTip why={command.why} disabled={busy}>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void command.run({ action: "login", name: account.name }).then((answer) => {
                      setSaid(answer);
                      if (answer?.ok) setAwaiting(true);
                    })
                  }
                >
                  <SquareTerminal className="size-3.5" />
                  {command.pending ? "Opening…" : "Log in…"}
                </Button>
              </DisabledTip>
              <Button size="sm" variant="ghost" onClick={copy}>
                <Copy className="size-3.5" />
                {copied === true ? "Copied" : copied === false ? "Copy failed" : "Copy command"}
              </Button>
            </div>
            <div className="text-muted-foreground">
              Or run <code className="rounded bg-muted px-1 break-all">{line}</code> in a terminal. Then type <code className="rounded bg-muted px-1">/login</code>.
            </div>
            {awaiting && (
              <div className="flex items-center gap-1 text-muted-foreground">
                <LoaderCircle className="size-3 shrink-0 animate-spin" />
                Waiting for the login; this page updates by itself.
              </div>
            )}
          </>
        ) : limited ? (
          <>
            <div>
              <span className={cn("inline-flex items-center gap-1", TONE_TEXT.warn)}>
                <Clock className="size-3" />
                Out of usage · resets in {timeLeft(account.limitedUntil!, now)}
              </span>
              <div className="text-muted-foreground">
                {tf.stamp(account.limitedUntil!)}
                {waiting.length > 0 && ` · ${waiting.join(", ")} waiting`}
              </div>
            </div>
            <DisabledTip why={command.why} disabled={busy}>
              <Tip content="Forget the spent-limit mark: agents try this account again at their next iteration">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void command.run({ action: "clear-limit", name: account.name }).then(setSaid)}
                >
                  <RotateCcw className="size-3.5" />
                  Try again now
                </Button>
              </Tip>
            </DisabledTip>
            <div className="text-muted-foreground">Use this if the limit was lifted early (new plan, extra usage).</div>
          </>
        ) : (
          <div className={TONE_TEXT.good}>Available</div>
        )}
        {said !== null && (
          <div>
            <SaidLine said={said} />
          </div>
        )}
        <Confirming
          label="Remove"
          confirm={`Remove ${account.name}`}
          busy={command.pending}
          unavailable={command.disabled}
          why={command.why}
          armedDetails={<RemovalDetails name={account.name} configDir={account.configDir} impact={impact} />}
          onConfirm={() => void command.run({ action: "remove", name: account.name }).then(setSaid)}
        />
      </TableCell>
    </TableRow>
  );
}

function RemovalDetails({ name, configDir, impact }: { name: string; configDir: string; impact: ReturnType<typeof removalImpact> }) {
  return (
    <div className="space-y-1 text-left text-xs text-muted-foreground">
      {impact.length === 0 ? (
        <p>No agent uses {name}.</p>
      ) : (
        <ul className="space-y-0.5">
          {impact.map((entry) => (
            <li key={entry.who}>
              <span className="font-mono text-foreground">{entry.who}</span>
              {entry.keeps ? (
                <>
                  {" "}
                  keeps running on <span className="text-foreground">{entry.fallsTo}</span> and loses {name} as a fallback
                </>
              ) : (
                <>
                  {" "}
                  moves to <span className={entry.toMachine ? TONE_TEXT.warn : "text-foreground"}>{entry.fallsTo}</span>
                  {entry.toMachine && " (nothing else in its rule)"}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <p>The login stays in {configDir}, so it can be registered again later.</p>
    </div>
  );
}

/** A new account: a name is enough; the directory defaults to `~/.claude-<name>` and is typed only on request. */
function NewAccount({ project, refresh }: { project: string; refresh: () => void }) {
  const command = useAccountsCommand(project, refresh);
  const [name, setName] = useState("");
  const [custom, setCustom] = useState(false);
  const [typedDir, setTypedDir] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const normalized = normalizeName(name);
  const nameOk = CLAUDE_ACCOUNT_NAME_PATTERN.test(normalized);
  const dir = custom && typedDir.trim() !== "" ? typedDir.trim() : nameOk ? defaultDir(normalized) : "";
  const submit = async () => {
    setSaid(null);
    const answer = await command.run({ action: "add", name: normalized, dir });
    setSaid(answer?.ok ? { ok: true, text: `Added ${normalized}. Log it in from its row above.` } : answer);
    if (answer?.ok) {
      setName("");
      setTypedDir("");
      setCustom(false);
    }
  };
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (nameOk && dir !== "") void submit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="h-8 w-48 font-mono"
          aria-label="New account name"
          placeholder="new account, e.g. work"
          value={name}
          disabled={command.disabled}
          onChange={(event) => setName(event.target.value)}
        />
        {custom && (
          <Input
            className="h-8 w-64 font-mono"
            aria-label="Config directory"
            placeholder={nameOk ? defaultDir(normalized) : "~/.claude-<name>"}
            value={typedDir}
            disabled={command.disabled}
            onChange={(event) => setTypedDir(event.target.value)}
          />
        )}
        <DisabledTip why={command.why} disabled={!nameOk || dir === "" || command.disabled || command.pending}>
          <Button type="submit" size="sm" disabled={!nameOk || dir === "" || command.disabled || command.pending}>
            <Plus className="size-3.5" />
            {command.pending ? "Adding…" : "New account"}
          </Button>
        </DisabledTip>
        <SaidLine said={said} />
      </div>
      <div className="text-xs text-muted-foreground">
        {name.trim() !== "" && !nameOk ? (
          <span className={TONE_TEXT.warn}>Letters, digits, - or _, starting with a letter or digit</span>
        ) : nameOk && !custom ? (
          <>Saved in {defaultDir(normalized)}. </>
        ) : null}
        {!custom && (
          <button type="button" className="underline underline-offset-2 hover:text-foreground max-md:min-h-8" onClick={() => setCustom(true)}>
            Custom directory
          </button>
        )}
      </div>
    </form>
  );
}
