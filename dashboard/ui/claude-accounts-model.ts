/**
 * The Claude accounts section on the page, as pure functions: the options of
 * the two dropdowns each row has (which account, and what a spent limit does),
 * the request a pick sends, the line that says what a loop runs on now, and
 * the derived facts the section shows around them: which accounts need
 * attention, who waits on a spent account, what removing one would do.
 * Also the phone's rows (#1043): their order, counts and words. The views
 * (`claude-accounts.tsx`, `agent-accounts-phone.tsx`) only draw these.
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
  type ClaudeAccountsLoopView,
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

/** A form that names an account of its own, rather than inheriting or running on the machine login. */
export const isPicked = (form: RowForm): boolean => form.account !== INHERIT && form.account !== ENV;

/** Whether `rest` is every account but `primary`: the rule "Switch to any other account" writes. */
function isAnyOther(rest: readonly string[], primary: string | undefined, accounts: readonly ClaudeAccountView[]): boolean {
  const others = accounts.filter((account) => account.name !== primary).map((account) => account.name);
  return rest.length > 1 && rest.length === others.length && rest.every((name) => others.includes(name));
}

/** Whether a choice is held up by `name`: waiting for it to reset, or stopped by it. */
const heldBy = (choice: ClaudeAccountChoiceView, name: string): boolean => (choice.verdict === "wait" || choice.verdict === "stop") && choice.account === name;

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
  machine === null ? MACHINE_LOGIN : [MACHINE_LOGIN, machine.configDir, ...(machine.email === null ? [] : [machine.email])].join(" · ");

/** The account the project row resolves to now, in a word: an account's name or "machine login". */
export function projectResolves(project: ClaudeAccountsTargetView | null): string {
  if (project === null || project.choice.account === null) return MACHINE_LOGIN.toLowerCase();
  return project.choice.account;
}

export interface OptionContext {
  /** The project row, to name what "Same as All agents" lands on. */
  project: ClaudeAccountsTargetView | null;
  /** The row itself: a loop whose committed config gives it a rule of its own inherits that, not the project's. */
  self?: ClaudeAccountsTargetView | null;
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
  const ownConfig = loop && context.self?.source === "config-loop" ? context.self.rule?.use[0] : undefined;
  const head: Option[] = loop
    ? [
        { value: INHERIT, label: ownConfig === undefined ? `Same as ${ALL_AGENTS} (${projectResolves(context.project)})` : `Project config (${ownConfig})` },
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
  if (project.source === "config") {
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

/** The same for the phone's list, where an account that is not logged in is off, as it is among the accounts above it. */
export function limitChoices(accounts: readonly ClaudeAccountView[], primary: string): Option[] {
  const out = new Set(accounts.filter((account) => !account.loggedIn).map((account) => `next:${account.name}`));
  return limitOptions(accounts, primary).map((option) => (out.has(option.value) ? { ...option, label: `${option.label} · not logged in`, disabled: true } : option));
}

/**
 * The policy a fresh pick of `primary` starts with: keep the agent working on
 * another account when there is one, and wait only when there is none, since
 * a wait can leave an agent idle for hours while another account has usage.
 */
export function defaultOnLimit(accounts: readonly ClaudeAccountView[], primary: string): string {
  // Only an account that can run is worth switching to; the menu greys the others out too.
  const others = accounts.filter((account) => account.name !== primary && account.loggedIn);
  const everyOther = accounts.filter((account) => account.name !== primary).length;
  if (others.length > 1 && others.length === everyOther) return NEXT_ANY;
  if (others.length >= 1) return `next:${others[0]!.name}`;
  return "wait";
}

/** A rule's policy in a few words: "wait", "switch to work", "switch to any other", "stop". */
export function policyText(rule: ClaudeAccountsRuleView | null, accounts: readonly ClaudeAccountView[]): string {
  if (rule === null) return "wait";
  if (rule.onLimit !== "next") return rule.onLimit;
  const [primary, ...rest] = rule.use;
  if (isAnyOther(rest, primary, accounts)) return "switch to any other";
  return rest[0] === undefined ? "wait" : `switch to ${rest[0]}`;
}

/**
 * The policy cell of a row with no dropdown of its own: what it follows, so
 * an inheriting agent never shows a bare dash while a policy applies to it.
 */
export function inheritedPolicyLine(
  loop: boolean,
  project: ClaudeAccountsTargetView | null,
  accounts: readonly ClaudeAccountView[],
  form: RowForm,
  self: ClaudeAccountsTargetView | null = null,
): string {
  const machine = `${MACHINE_LOGIN}: no switching`;
  if (form.account === ENV) return machine;
  if (loop && self?.source === "config-loop" && self.rule !== null) return `From project config: ${policyText(self.rule, accounts)}`;
  if (!loop) return project !== null && project.rule !== null ? `From project config: ${policyText(project.rule, accounts)}` : machine;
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
  return { account: primary, onLimit: isAnyOther(rest, primary, accounts) ? NEXT_ANY : rest[0] === undefined ? "wait" : `next:${rest[0]}` };
}

/**
 * The form after the account dropdown changes: a fresh pick (from an
 * inherited choice) takes the default policy, a change between accounts keeps
 * the one set unless it named the account just picked as its fallback.
 */
export function formAfterAccountPick(before: RowForm, account: string, accounts: readonly ClaudeAccountView[]): RowForm {
  if (!isPicked(before) || before.onLimit === "") return { account, onLimit: defaultOnLimit(accounts, account) };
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

/**
 * The request that puts a row back exactly as it was: its own rule as read,
 * never the form, which folds a longer `use` list into one fallback.
 */
export function restoreRequest(target: string, state: ClaudeAccountsTargetView | null, loop: boolean, own: boolean): ClaudeAccountsRequest {
  const overridden = state !== null && (loop ? own : isOverride(state.source));
  if (!overridden) return { action: "unassign", target };
  if (state.rule === null) return loop ? { action: "assign-env", target } : { action: "unassign", target };
  return { action: "assign", target, use: [...state.rule.use], onLimit: state.rule.onLimit };
}

/** Whether a form says something other than what the row opened with. */
export function formChanged(before: RowForm, after: RowForm): boolean {
  return before.account !== after.account || (isPicked(after) && before.onLimit !== after.onLimit);
}

/**
 * The line a saved change leaves on its row: what it did and when it takes
 * effect, since nothing restarts and the agent only picks it up later.
 */
export function savedLine(target: string, form: RowForm, project: ClaudeAccountsTargetView | null): string {
  const isProject = target === CLAUDE_ACCOUNTS_PROJECT_TARGET;
  const who = isProject ? "Every agent" : target;
  const lands =
    form.account === INHERIT
      ? isProject
        ? "goes back to the project config or the machine login"
        : `follows ${ALL_AGENTS} (${projectResolves(project)})`
      : form.account === ENV
        ? `runs on the ${MACHINE_LOGIN.toLowerCase()}`
        : `runs on ${form.account}`;
  return `Saved · ${who} ${lands} from its next iteration`;
}

/** Where the rule in effect comes from, in a few words; for the project row its own override is "set here". */
export function sourceLabel(source: ClaudeAccountsSource, loop: boolean): string {
  switch (source) {
    case "override":
      return "set here";
    case "override-project":
      return loop ? `same as ${ALL_AGENTS}` : "set here";
    case "config-loop":
    case "config":
      return "from project config";
    case "none":
      return MACHINE_LOGIN.toLowerCase();
  }
}

/**
 * Where a row's account comes from, as the inheritance chain reads: the
 * machine login is the Factory's default, a project setting is the default
 * for its agents, and an agent's own pick overrides both.
 */
export type SourceTag = { label: string; kind: "factory" | "project" | "own" | "config" };

export function sourceTag(source: ClaudeAccountsSource, loop: boolean): SourceTag {
  switch (source) {
    case "none":
      // An agent with nothing set follows the project, which follows the machine login.
      return loop ? { label: "Project default", kind: "project" } : { label: "Factory default", kind: "factory" };
    case "override-project":
      return loop ? { label: "Project default", kind: "project" } : { label: "Set for project", kind: "own" };
    case "override":
      return loop ? { label: "Override", kind: "own" } : { label: "Set for project", kind: "own" };
    case "config-loop":
    case "config":
      return { label: "Project config", kind: "config" };
  }
}

export type Tone = "good" | "warn" | "bad" | "neutral";

/**
 * What a row runs on now, and how worrying that is. `format` is the page's
 * zone-bound formatter (#135), so the "until" time follows the global zone.
 */
export function choiceLine(choice: ClaudeAccountChoiceView, format: (iso: string) => string): { text: string; tone: Tone } {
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
  return `CLAUDE_CONFIG_DIR=${shellQuote(configDir)} claude`;
}

/** Quote one word for a POSIX shell, the way `claude-account.ts login` does, so both print the same line. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./~-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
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

/** What the phone's list says about an account at a glance. */
export type AccountState = "limited" | "logged-out" | "available";

/**
 * An account's one state. Logged out wins over a limit mark still in force,
 * as on the wide page: the reset alone would not make it usable.
 */
export function accountState(account: ClaudeAccountView, now: number): AccountState {
  if (!account.loggedIn) return "logged-out";
  return isLimited(account, now) ? "limited" : "available";
}

/** The accounts with the ones that need the operator first, since a phone shows only the top of the list; the order given inside each state. */
export function accountsByNeed(accounts: readonly ClaudeAccountView[], now: number): ClaudeAccountView[] {
  const order: AccountState[] = ["limited", "logged-out", "available"];
  return order.flatMap((state) => accounts.filter((account) => accountState(account, now) === state));
}

/** `timeLeft` with its minutes written "min": in a row's mark a bare "m" could be months or metres. */
export const timeLeftWritten = (iso: string, now: number): string => timeLeft(iso, now).replace(/ m$/, " min");

/** An account's state as a short mark. */
export function accountMark(account: ClaudeAccountView, now: number): { tone: "good" | "warn"; label: string } {
  switch (accountState(account, now)) {
    case "limited":
      return { tone: "warn", label: `Resets in ${timeLeftWritten(account.limitedUntil!, now)}` };
    case "logged-out":
      return { tone: "warn", label: "Not logged in" };
    case "available":
      return { tone: "good", label: "Available" };
  }
}

/** Who an account is; a login whose profile names nobody is still a login, so it never reads as logged out. */
export function accountWho(account: Pick<ClaudeAccountView, "email" | "loggedIn">): string {
  if (account.email !== null) return account.email;
  return account.loggedIn ? "Logged in, address unknown" : "No login yet";
}

export interface AccountCounts {
  /** The names out of usage, and the names not logged in: together, the accounts `attentionCount` counts. */
  limited: string[];
  loggedOut: string[];
  /** How many directories found on the host are not registered yet. */
  found: number;
}

/** What the phone's summary counts, with the names, so a count of one can say which. */
export function accountCounts(view: Pick<ClaudeAccountsView, "accounts" | "detected">, now: number): AccountCounts {
  const named = (state: AccountState): string[] => view.accounts.filter((account) => accountState(account, now) === state).map((account) => account.name);
  return { limited: named("limited"), loggedOut: named("logged-out"), found: unregistered(view.detected).length };
}

/** The loops waiting on (or stopped by) `name` right now. */
export function waitingOn(view: Pick<ClaudeAccountsView, "loops">, name: string): string[] {
  return view.loops.filter((loop) => heldBy(loop.choice, name)).map((loop) => loop.loop);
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
        const projectSpent = view.project !== null && heldBy(view.project.choice, account.name);
        if (projectSpent) requests.push(requestFromForm(CLAUDE_ACCOUNTS_PROJECT_TARGET, form, view.accounts));
        for (const loop of view.loops) {
          if (!loops.includes(loop.loop)) continue;
          // Moving the project moves only the loops that follow it; one with a rule of its own (here, or committed) needs its own.
          const followsProject = !loop.own && loop.source !== "config-loop";
          if (!projectSpent || !followsProject) requests.push(requestFromForm(loop.loop, form, view.accounts));
        }
      }
      return { account: account.name, until: account.limitedUntil!, loops, switchTo: free?.name ?? null, requests };
    })
    .filter((alert): alert is SpentAlert => alert !== null);
}

/** What "Switch them" did, short enough for a phone's card whatever the size of the crew. */
export const switchedLine = ({ loops, switchTo }: Pick<SpentAlert, "loops" | "switchTo">): string =>
  loops.length === 1 ? `Saved · ${loops[0]} moves to ${switchTo} from its next iteration` : `Saved · ${loops.length} agents move to ${switchTo} from their next iteration`;

/** Where an agent lands when an account in its rule is removed. */
interface RemovalOutcome {
  /** What it runs on once the account is gone: another account in its rule, or the machine login. */
  fallsTo: string;
  /** True when nothing in its rule is left and it lands on the machine login. */
  toMachine: boolean;
  /** True when the account was only a fallback: the agent keeps running on `fallsTo`, its first account. */
  keeps: boolean;
}

export interface RemovalImpact extends RemovalOutcome {
  /** "All agents" (with the loops that follow it) or a loop's name. */
  who: string;
}

/** Whether a loop takes the project's rule: it has none of its own, here or in the committed config. */
const isFollower = (loop: ClaudeAccountsLoopView): boolean => !loop.own && loop.source !== "config-loop";

/** What removing `name` does to a target, or null when its rule does not name it. */
function removalOutcome(accounts: readonly ClaudeAccountView[], target: ClaudeAccountsTargetView | null, name: string): RemovalOutcome | null {
  const rule = target?.rule ?? null;
  if (target === null || rule === null || !rule.use.includes(name)) return null;
  const next = rule.use.find((use) => use !== name && accounts.some((account) => account.name === use));
  if (next === undefined) return { fallsTo: MACHINE_LOGIN.toLowerCase(), toMachine: true, keeps: false };
  // Only a fallback it is not running on right now: an agent switched onto it (its first account spent) moves.
  return { fallsTo: next, toMachine: false, keeps: rule.use[0] !== name && target.choice.account !== name };
}

/**
 * What removing `name` does to each agent whose rule names it: the harness
 * skips accounts it does not register, so an agent moves to the next account
 * in its rule, or to the machine login when none is left. Loops that follow
 * the project are covered by its "All agents" line.
 */
export function removalImpact(view: Pick<ClaudeAccountsView, "accounts" | "project" | "loops">, name: string): RemovalImpact[] {
  const impact = (who: string, target: ClaudeAccountsTargetView | null): RemovalImpact | null => {
    const outcome = removalOutcome(view.accounts, target, name);
    return outcome === null ? null : { who, ...outcome };
  };
  const followers = view.loops.filter(isFollower).map((loop) => loop.loop);
  const projectWho = followers.length === 0 ? ALL_AGENTS : `${ALL_AGENTS} (${followers.join(", ")})`;
  const loops = view.loops.filter((loop) => !isFollower(loop)).map((loop) => impact(loop.loop, loop));
  return [impact(projectWho, view.project), ...loops].filter((entry): entry is RemovalImpact => entry !== null);
}

export interface RemovalGroup extends RemovalOutcome {
  /** The loops that land here, in the page's order; the project's followers are named one by one. */
  agents: string[];
  /** True when the project's rule lands here and no loop follows it, so no agent speaks for the change of default. */
  project: boolean;
}

/**
 * The facts of `removalImpact` with one group per outcome, so a phone can say
 * them in a line each. The moves to the machine login come first (the outcome
 * an operator least expects), then the other moves, then who keeps running.
 */
export function removalGroups(view: Pick<ClaudeAccountsView, "accounts" | "project" | "loops">, name: string): RemovalGroup[] {
  const groups: RemovalGroup[] = [];
  const groupOf = (outcome: RemovalOutcome): RemovalGroup => {
    const known = groups.find((group) => group.fallsTo === outcome.fallsTo && group.toMachine === outcome.toMachine && group.keeps === outcome.keeps);
    if (known !== undefined) return known;
    const group = { ...outcome, agents: [], project: false };
    groups.push(group);
    return group;
  };
  const project = removalOutcome(view.accounts, view.project, name);
  if (project !== null && !view.loops.some(isFollower)) groupOf(project).project = true;
  for (const loop of view.loops) {
    const outcome = isFollower(loop) ? project : removalOutcome(view.accounts, loop, name);
    if (outcome !== null) groupOf(outcome).agents.push(loop.loop);
  }
  const rank = (group: RemovalGroup): number => (group.toMachine ? 0 : group.keeps ? 2 : 1);
  return groups.sort((a, b) => rank(a) - rank(b));
}

/** A group in a line: "9 agents move to machine login", "1 agent keeps acme-a". */
export function removalLine(group: RemovalGroup): string {
  const count = group.agents.length;
  const who = count === 0 ? "The project's default" : count === 1 ? "1 agent" : `${count} agents`;
  const verb = group.keeps ? "keep" : "move";
  return `${who} ${verb}${count > 1 ? "" : "s"} ${group.keeps ? "" : "to "}${group.fallsTo}`;
}

/** What an agent asks of the operator now: stopped and waiting ones need a hand, a running one does not. */
export type AgentNeed = "stopped" | "waiting" | "running";

/** The needs in the order the phone lists them: the worst first, since a small screen shows only the top. */
const NEEDS: readonly AgentNeed[] = ["stopped", "waiting", "running"];

/** The machine login has no limit policy to be held by, so a "default" agent counts as running. */
export function agentNeed(choice: ClaudeAccountChoiceView): AgentNeed {
  switch (choice.verdict) {
    case "stop":
      return "stopped";
    case "wait":
      return "waiting";
    case "run":
    case "default":
      return "running";
  }
}

/** How many agents are in each state, for the filters above the list. */
export function agentCounts(loops: readonly ClaudeAccountsLoopView[]): Record<AgentNeed, number> {
  const counts: Record<AgentNeed, number> = { stopped: 0, waiting: 0, running: 0 };
  for (const loop of loops) counts[agentNeed(loop.choice)] += 1;
  return counts;
}

/** How many agents a phone shows before "Show all", when no more than these need a hand. */
export const FIRST_AGENTS = 8;

export interface AgentOrder {
  /** The one state listed, or null for all of them. */
  filter: AgentNeed | null;
  /** The loops in the order they are drawn. */
  names: string[];
  /** How many of them show before "Show all". */
  first: number;
}

const matches = (loop: ClaudeAccountsLoopView, filter: AgentNeed | null): boolean => filter === null || agentNeed(loop.choice) === filter;

/**
 * The order a list opens with: who needs a hand first, in crew order inside
 * each state. "Show all" never hides one that needs a hand, so `first` grows
 * past `FIRST_AGENTS` when more than that are stopped or waiting.
 */
export function agentOrder(loops: readonly ClaudeAccountsLoopView[], filter: AgentNeed | null): AgentOrder {
  const listed = loops.filter((loop) => matches(loop, filter));
  const names = NEEDS.flatMap((need) => listed.filter((loop) => agentNeed(loop.choice) === need).map((loop) => loop.loop));
  const { stopped, waiting } = agentCounts(listed);
  return { filter, names, first: Math.max(FIRST_AGENTS, stopped + waiting) };
}

/**
 * What a poll does to an order already on the screen: a name keeps its place
 * whatever its state is now, so no row moves under a finger about to tap it.
 * Only the roster changes the list: a loop that left goes, a new one that
 * matches the filter comes last. The same object comes back when nothing
 * changed, since the view adjusts its state during render and a new object
 * each time would render forever.
 *
 * A read that lists nobody is mostly one that could not read the project's
 * config: it says nothing about the crew, so the order waits for the next.
 */
export function keptOrder(order: AgentOrder, loops: readonly ClaudeAccountsLoopView[]): AgentOrder {
  if (loops.length === 0) return order;
  // Opened on such a read, there is no order to keep yet.
  if (order.filter === null && order.names.length === 0) return agentOrder(loops, null);
  const roster = new Set(loops.map((loop) => loop.loop));
  const listed = new Set(order.names);
  const kept = order.names.filter((name) => roster.has(name));
  const added = loops.filter((loop) => !listed.has(loop.loop) && matches(loop, order.filter)).map((loop) => loop.loop);
  if (kept.length === order.names.length && added.length === 0) return order;
  return { ...order, names: [...kept, ...added] };
}

/**
 * One agent's row on a phone: what it runs on now, and where that comes from
 * only when it is not the project's default, which would repeat on every row.
 */
export function agentRow(loop: ClaudeAccountsLoopView, format: (iso: string) => string): { text: string; tone: Tone; source: string | null } {
  const tag = sourceTag(loop.source, true);
  return { ...choiceLine(loop.choice, format), source: tag.kind === "project" ? null : tag.label };
}

/**
 * The "All agents" row on a phone: the account the project's rule names
 * first, not the one it runs on now, since the row shows the setting; and
 * what happens when that account runs out.
 */
export function allAgentsRow(project: ClaudeAccountsTargetView | null, accounts: readonly ClaudeAccountView[]): { account: string; onLimit: string } {
  const rule = project?.rule ?? null;
  const primary = rule?.use[0];
  if (primary === undefined) return { account: MACHINE_LOGIN, onLimit: "No switching" };
  return { account: primary, onLimit: `Out of usage: ${policyText(rule, accounts)}` };
}

/**
 * The leading names that fit in `room` characters joined with ", ", and how
 * many are left, so a spent account's alert stays short with a large crew.
 * Always at least one name: "12 more" alone says nobody.
 */
export function firstWaiters(names: readonly string[], room = 60): { shown: string[]; more: number } {
  let count = Math.min(1, names.length);
  while (count < names.length && names.slice(0, count + 1).join(", ").length <= room) count += 1;
  return { shown: names.slice(0, count), more: names.length - count };
}
