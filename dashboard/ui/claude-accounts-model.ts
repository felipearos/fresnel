/**
 * The Claude accounts section on the page, as pure functions: the options of
 * the two dropdowns each row has (which account, and what a spent limit does),
 * the request a pick sends, the line that says what a loop runs on now, and
 * the derived facts the section shows around them: which accounts need
 * attention, who waits on a spent account, what removing one would do.
 * The view (`claude-accounts.tsx`) only draws these.
 *
 * A row's first dropdown is the account: for the project, "not set here" (the
 * committed config's rule, else the machine login) or a registered account;
 * for a loop, "Same as All agents", "Machine login" or an account. Every
 * inherited option names the account it resolves to, so nobody has to work
 * out what "default" means. Its second is the limit policy: wait for the
 * reset, switch to another account (one, or any), or stop.
 */
import {
  CLAUDE_ACCOUNTS_PROJECT_TARGET,
  type ClaudeAccountChoiceView,
  type ClaudeAccountsRequest,
  type ClaudeAccountsRuleView,
  type ClaudeAccountsTargetView,
  type ClaudeAccountsView,
  type ClaudeAccountView,
  type ClaudeAccountDetectedView,
  type ClaudeAccountsSource,
} from "../contracts";

/** The account dropdown's non-account values. */
export const INHERIT = "__inherit";
export const ENV = "__env";
/** The limit dropdown's "switch to any other account". */
export const NEXT_ANY = "next:*";

/** The name the whole project goes by on the page, in every label. */
export const ALL_AGENTS = "All agents";
/** The environment's account (`CLAUDE_CONFIG_DIR` untouched), in every label. */
export const MACHINE_LOGIN = "Machine login";

export interface Option {
  value: string;
  label: string;
  /** Shown but not pickable: an account that cannot run now (not logged in). */
  disabled?: boolean;
}

export interface RowForm {
  account: string;
  onLimit: string;
}

const isOverride = (source: ClaudeAccountsSource): boolean => source === "override" || source === "override-project";

/** "work · someone@example.org", or the bare name when the profile says nothing. */
export function accountLabel(account: Pick<ClaudeAccountView, "name" | "email">): string {
  return account.email === null ? account.name : `${account.name} · ${account.email}`;
}

/** "2 h 14 m", "45 m", "under a minute": how long until `iso`, from `now`. */
export function timeLeft(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (Number.isNaN(ms) || ms < 60_000) return "under a minute";
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return rest > 0 ? `${hours} h ${rest} m` : `${hours} h`;
  return `${rest} m`;
}

/** Whether an account's limit mark is still in force at `now`. */
export const isLimited = (account: ClaudeAccountView, now: number): boolean =>
  account.limitedUntil !== null && Date.parse(account.limitedUntil) > now;

/** The machine login's directory as the page best knows it: `~/.claude` when it was found. */
export function machineLogin(detected: readonly ClaudeAccountDetectedView[]): ClaudeAccountDetectedView | null {
  return detected.find((entry) => /\/\.claude\/?$/.test(entry.configDir)) ?? null;
}

const machineLabel = (machine: ClaudeAccountDetectedView | null): string =>
  machine === null ? MACHINE_LOGIN : `${MACHINE_LOGIN} · ${machine.email ?? machine.configDir}`;

/** The account the project row resolves to now, in a word: an account's name or "machine login". */
export function projectResolves(project: ClaudeAccountsTargetView | null): string {
  if (project === null || project.choice.account === null) return "machine login";
  return project.choice.account;
}

export interface OptionContext {
  /** The project row, to name what "Same as All agents" lands on. */
  project: ClaudeAccountsTargetView | null;
  detected: readonly ClaudeAccountDetectedView[];
  now: number;
}

/** One registered account as a dropdown option: not-logged-in ones cannot be picked, spent ones say until when. */
export function accountOption(account: ClaudeAccountView, now: number): Option {
  if (!account.loggedIn) return { value: account.name, label: `${account.name} · not logged in`, disabled: true };
  if (isLimited(account, now)) return { value: account.name, label: `${accountLabel(account)} · out of usage, ${timeLeft(account.limitedUntil!, now)}` };
  return { value: account.name, label: accountLabel(account) };
}

/** The account dropdown's options for the project row (`loop` false) or a loop's. */
export function accountOptions(accounts: readonly ClaudeAccountView[], loop: boolean, context: OptionContext): Option[] {
  const machine = machineLabel(machineLogin(context.detected));
  const head: Option[] = loop
    ? [
        { value: INHERIT, label: `Same as ${ALL_AGENTS} (${projectResolves(context.project)})` },
        { value: ENV, label: machine },
      ]
    : [{ value: INHERIT, label: projectInheritLabel(context.project, machine) }];
  return [...head, ...accounts.map((account) => accountOption(account, context.now))];
}

/**
 * What the project row's "not set here" lands on: the committed config's
 * rule when that is what applies now, else the machine login. With this
 * host's override in force the page cannot see the rule beneath it, so it
 * says both.
 */
function projectInheritLabel(project: ClaudeAccountsTargetView | null, machine: string): string {
  if (project === null || project.source === "none") return machine;
  if (project.source === "config" || project.source === "config-loop") {
    const first = project.rule?.use[0];
    return first === undefined ? "Project config" : `Project config (${first})`;
  }
  return "Not set here (project config, else machine login)";
}

/** The limit dropdown's options once `primary` is picked. */
export function limitOptions(accounts: readonly ClaudeAccountView[], primary: string): Option[] {
  const others = accounts.filter((account) => account.name !== primary);
  return [
    { value: "wait", label: "Wait for it to reset" },
    ...others.map((account) => ({ value: `next:${account.name}`, label: `Switch to ${account.name}` })),
    ...(others.length > 1 ? [{ value: NEXT_ANY, label: "Switch to any other account" }] : []),
    { value: "stop", label: "Stop the agent" },
  ];
}

/**
 * The policy a fresh pick of `primary` starts with: keep the agent working on
 * another account when there is one, and wait only when there is none, since
 * a wait can leave an agent idle for hours while another account has usage.
 */
export function defaultOnLimit(accounts: readonly ClaudeAccountView[], primary: string): string {
  const others = accounts.filter((account) => account.name !== primary);
  if (others.length > 1) return NEXT_ANY;
  if (others.length === 1) return `next:${others[0]!.name}`;
  return "wait";
}

/** A rule's policy in a few words: "wait", "switch to work", "switch to any other", "stop". */
export function policyText(rule: ClaudeAccountsRuleView | null, accounts: readonly ClaudeAccountView[]): string {
  if (rule === null) return "wait";
  if (rule.onLimit !== "next") return rule.onLimit;
  const [primary, ...rest] = rule.use;
  const others = accounts.filter((account) => account.name !== primary).map((account) => account.name);
  if (rest.length > 1 && rest.length === others.length && rest.every((name) => others.includes(name))) return "switch to any other";
  return rest[0] === undefined ? "wait" : `switch to ${rest[0]}`;
}

/**
 * The policy cell of a row with no dropdown of its own: what it follows, so
 * an inheriting agent never shows a bare dash while a policy applies to it.
 */
export function inheritedPolicyLine(loop: boolean, project: ClaudeAccountsTargetView | null, accounts: readonly ClaudeAccountView[], form: RowForm): string {
  if (form.account === ENV) return "Machine login: no switching";
  if (!loop) return project !== null && project.rule !== null ? `From project config: ${policyText(project.rule, accounts)}` : "Machine login: no switching";
  if (project === null || project.rule === null) return `Same as ${ALL_AGENTS}: no switching`;
  return `Same as ${ALL_AGENTS}: ${policyText(project.rule, accounts)}`;
}

/**
 * The form a row opens with, from what applies to it now. A rule that comes
 * from the committed config (or, for a loop, from the project) shows as the
 * inherited choice: picking an account writes this host's override over it.
 */
export function formFromTarget(target: ClaudeAccountsTargetView | null, loop: boolean, own: boolean, accounts: readonly ClaudeAccountView[]): RowForm {
  const fallback = { account: INHERIT, onLimit: "wait" };
  if (target === null) return fallback;
  const overridden = loop ? own : isOverride(target.source);
  if (!overridden) return fallback;
  if (target.rule === null) return { account: loop ? ENV : INHERIT, onLimit: "wait" };
  const [primary, ...rest] = target.rule.use;
  if (primary === undefined) return fallback;
  if (target.rule.onLimit !== "next") return { account: primary, onLimit: target.rule.onLimit };
  const others = accounts.filter((account) => account.name !== primary).map((account) => account.name);
  const any = rest.length > 1 && rest.length === others.length && rest.every((name) => others.includes(name));
  return { account: primary, onLimit: any ? NEXT_ANY : rest[0] === undefined ? "wait" : `next:${rest[0]}` };
}

/**
 * The form after the account dropdown changes: a fresh pick (from an
 * inherited choice) takes the default policy, a change between accounts keeps
 * the one set unless it named the account just picked as its fallback.
 */
export function formAfterAccountPick(before: RowForm, account: string, accounts: readonly ClaudeAccountView[]): RowForm {
  const wasPicked = before.account !== INHERIT && before.account !== ENV;
  if (!wasPicked || before.onLimit === "") return { account, onLimit: defaultOnLimit(accounts, account) };
  if (before.onLimit === `next:${account}`) return { account, onLimit: defaultOnLimit(accounts, account) };
  return { account, onLimit: before.onLimit };
}

/** The request a row's form sends for `target` (`*` for the project). */
export function requestFromForm(target: string, form: RowForm, accounts: readonly ClaudeAccountView[]): ClaudeAccountsRequest {
  if (form.account === INHERIT) return { action: "unassign", target };
  if (form.account === ENV && target !== CLAUDE_ACCOUNTS_PROJECT_TARGET) return { action: "assign-env", target };
  if (form.account === ENV) return { action: "unassign", target };
  if (form.onLimit === "wait" || form.onLimit === "stop") return { action: "assign", target, use: [form.account], onLimit: form.onLimit };
  const others = accounts.filter((account) => account.name !== form.account).map((account) => account.name);
  const fallback = form.onLimit === NEXT_ANY ? others : [form.onLimit.replace(/^next:/, "")];
  return { action: "assign", target, use: [form.account, ...fallback.filter((name) => name !== form.account)], onLimit: "next" };
}

/** Whether a form says something other than what the row opened with. */
export function formChanged(before: RowForm, after: RowForm): boolean {
  return before.account !== after.account || (after.account !== INHERIT && after.account !== ENV && before.onLimit !== after.onLimit);
}

/**
 * The line a saved change leaves on its row: what it did and when it takes
 * effect, since nothing restarts and the agent only picks it up later.
 */
export function savedLine(label: string, form: RowForm, project: ClaudeAccountsTargetView | null): string {
  const who = label === ALL_AGENTS ? "Every agent" : label;
  const lands =
    form.account === INHERIT
      ? label === ALL_AGENTS
        ? "goes back to the project config or the machine login"
        : `follows ${ALL_AGENTS} (${projectResolves(project)})`
      : form.account === ENV
        ? "runs on the machine login"
        : `runs on ${form.account}`;
  return `Saved · ${who} ${lands} from its next iteration`;
}

/** Where the rule in effect comes from, in a few words; for the project row its own override is "set here". */
export function sourceLabel(source: ClaudeAccountsSource, loop = true): string {
  switch (source) {
    case "override":
      return "set here";
    case "override-project":
      return loop ? `same as ${ALL_AGENTS}` : "set here";
    case "config-loop":
    case "config":
      return "from project config";
    case "none":
      return "machine login";
  }
}

export type Tone = "good" | "warn" | "bad" | "neutral";

/** What a row runs on now, and how worrying that is. */
export function choiceLine(choice: ClaudeAccountChoiceView, format: (iso: string) => string = (iso) => new Date(iso).toLocaleString()): { text: string; tone: Tone } {
  const until = /reset(?:s)? at (\S+)|until (\S+)/.exec(choice.detail);
  const when = until === null ? null : (until[1] ?? until[2] ?? null);
  const at = when !== null && !Number.isNaN(Date.parse(when)) ? ` until ${format(when)}` : "";
  switch (choice.verdict) {
    case "default":
      return { text: "Runs on the machine login", tone: "neutral" };
    case "run":
      return { text: `Runs on ${choice.account ?? "?"}`, tone: "good" };
    case "wait":
      return { text: `Waiting for ${choice.account ?? "its account"}${at}`, tone: "warn" };
    case "stop":
      return { text: `Stops: ${choice.account ?? "its account"} is out of usage${at}`, tone: "bad" };
  }
}

/** The directories found on the host that are not registered yet. */
export function unregistered(detected: readonly ClaudeAccountDetectedView[]): ClaudeAccountDetectedView[] {
  return detected.filter((entry) => entry.registeredAs === null);
}

/** Who a found directory is logged in as, in a few words. */
export function foundWho(entry: ClaudeAccountDetectedView): string {
  if (entry.email === null) return entry.loggedIn ? "logged in" : "not logged in";
  return entry.organization === null ? entry.email : `${entry.email} (${entry.organization})`;
}

/**
 * The shell line that logs an account in, exactly as the page shows and
 * copies it; `/login` is typed inside Claude afterwards.
 */
export function loginCommand(configDir: string): string {
  return `CLAUDE_CONFIG_DIR=${configDir} claude`;
}

/** The directory a new account named `name` gets when the operator leaves it blank. */
export function defaultDir(name: string): string {
  return `~/.claude-${name}`;
}

/** A typed name made into a registry name where that is unambiguous: "Work Laptop" → "work-laptop". */
export function normalizeName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "-");
}

/** How many accounts need the operator: not logged in, or out of usage. The Accounts tab's count. */
export function attentionCount(accounts: readonly ClaudeAccountView[], now: number): number {
  return accounts.filter((account) => !account.loggedIn || isLimited(account, now)).length;
}

/** The loops waiting on (or stopped by) `name` right now. */
export function waitingOn(view: Pick<ClaudeAccountsView, "loops">, name: string): string[] {
  return view.loops.filter((loop) => (loop.choice.verdict === "wait" || loop.choice.verdict === "stop") && loop.choice.account === name).map((loop) => loop.loop);
}

/** The best account to move agents to: logged in, not spent, not `except`; the first registered wins. */
export function bestAvailable(accounts: readonly ClaudeAccountView[], except: string, now: number): ClaudeAccountView | null {
  return accounts.find((account) => account.name !== except && account.loggedIn && !isLimited(account, now)) ?? null;
}

export interface SpentAlert {
  account: string;
  until: string;
  /** The loops waiting on it or stopped by it. */
  loops: string[];
  /** Where "Switch them" moves them, or null when no account is free. */
  switchTo: string | null;
  /** The requests "Switch them" sends: the project's rule when it is the one waiting, then each loop with its own. */
  requests: ClaudeAccountsRequest[];
}

/**
 * One alert per spent account that has agents waiting on it, for the Agents
 * tab: the place the operator assigns accounts, so a spent account is seen
 * where it can be fixed. "Switch them" rewrites the rule each waiting agent
 * actually follows: the project's when it is the project's account that is
 * spent, and the loop's own override for a loop that has one.
 */
export function spentAlerts(view: ClaudeAccountsView, now: number): SpentAlert[] {
  return view.accounts
    .filter((account) => isLimited(account, now))
    .map((account): SpentAlert | null => {
      const loops = waitingOn(view, account.name);
      if (loops.length === 0) return null;
      const free = bestAvailable(view.accounts, account.name, now);
      const requests: ClaudeAccountsRequest[] = [];
      if (free !== null) {
        const form = { account: free.name, onLimit: defaultOnLimit(view.accounts, free.name) };
        const projectSpent = view.project !== null && (view.project.choice.verdict === "wait" || view.project.choice.verdict === "stop") && view.project.choice.account === account.name;
        if (projectSpent) requests.push(requestFromForm(CLAUDE_ACCOUNTS_PROJECT_TARGET, form, view.accounts));
        for (const loop of view.loops) {
          if (!loops.includes(loop.loop)) continue;
          if (loop.own || !projectSpent) requests.push(requestFromForm(loop.loop, form, view.accounts));
        }
      }
      return { account: account.name, until: account.limitedUntil!, loops, switchTo: free?.name ?? null, requests };
    })
    .filter((alert): alert is SpentAlert => alert !== null);
}

export interface RemovalImpact {
  /** "All agents" or a loop's name. */
  who: string;
  /** What it runs on once the account is gone: another account in its rule, or the machine login. */
  fallsTo: string;
  /** True when nothing in its rule is left and it lands on the machine login. */
  toMachine: boolean;
}

/**
 * What removing `name` does to each agent whose rule names it: the harness
 * skips accounts it does not register, so an agent moves to the next account
 * in its rule, or to the machine login when none is left. Loops that follow
 * the project are covered by its "All agents" line.
 */
export function removalImpact(view: Pick<ClaudeAccountsView, "accounts" | "project" | "loops">, name: string): RemovalImpact[] {
  const registered = new Set(view.accounts.map((account) => account.name).filter((account) => account !== name));
  const impact = (who: string, rule: ClaudeAccountsRuleView | null): RemovalImpact | null => {
    if (rule === null || !rule.use.includes(name)) return null;
    const next = rule.use.find((account) => account !== name && registered.has(account));
    return next === undefined ? { who, fallsTo: "machine login", toMachine: true } : { who, fallsTo: next, toMachine: false };
  };
  const project = view.project === null ? null : impact(ALL_AGENTS, view.project.rule);
  const loops = view.loops.filter((loop) => loop.own || loop.source === "config-loop").map((loop) => impact(loop.loop, loop.rule));
  return [project, ...loops].filter((entry): entry is RemovalImpact => entry !== null);
}
