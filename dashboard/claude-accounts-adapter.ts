/**
 * The host's Claude accounts, from the page's side of the process boundary.
 *
 * The page never writes the account registry or the project's override
 * itself: it runs the harness's `runners/claude-account.ts`, which owns both files
 * (the registry under ~/.config/ralph, the override in the repo's git common
 * directory), so the loops that read them and the page that sets them cannot
 * disagree about where they live or what they mean. Every change re-reads the
 * whole view afterwards, so the page draws what the loops will see.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects, so a
 * timeout, a missing `bun` or a crash all read as a view with a `problem`,
 * never a 500.
 */
import { configCheckout, isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import {
  CLAUDE_ON_LIMITS,
  type ClaudeAccountChoiceView,
  type ClaudeAccountDetectedView,
  type ClaudeAccountsAnswer,
  type ClaudeAccountsLoopView,
  type ClaudeAccountsRequest,
  type ClaudeAccountsRuleView,
  type ClaudeAccountsSource,
  type ClaudeAccountsTargetView,
  type ClaudeAccountsView,
  type ClaudeAccountView,
  type ClaudeOnLimitView,
} from "./contracts";

const EMPTY: Omit<ClaudeAccountsView, "problem"> = { accounts: [], detected: [], project: null, loops: [], problems: [] };

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

const SOURCES: readonly ClaudeAccountsSource[] = ["override", "override-project", "config-loop", "config", "none"];
const VERDICTS: readonly ClaudeAccountChoiceView["verdict"][] = ["default", "run", "wait", "stop"];

function rule(value: unknown): ClaudeAccountsRuleView | null {
  if (!isRecord(value) || !Array.isArray(value.use)) return null;
  const use = value.use.filter((name): name is string => typeof name === "string");
  const onLimit = (CLAUDE_ON_LIMITS as readonly unknown[]).includes(value.onLimit) ? (value.onLimit as ClaudeOnLimitView) : "wait";
  return use.length === 0 ? null : { use, onLimit };
}

function choice(value: unknown): ClaudeAccountChoiceView {
  if (!isRecord(value)) return { verdict: "default", account: null, detail: "" };
  const verdict = VERDICTS.includes(value.verdict as ClaudeAccountChoiceView["verdict"]) ? (value.verdict as ClaudeAccountChoiceView["verdict"]) : "default";
  const account = isRecord(value.account) ? text(value.account.name) : null;
  return { verdict, account, detail: text(value.detail) ?? "" };
}

function target(value: unknown): ClaudeAccountsTargetView | null {
  if (!isRecord(value)) return null;
  const source = SOURCES.includes(value.source as ClaudeAccountsSource) ? (value.source as ClaudeAccountsSource) : "none";
  return { rule: rule(value.rule), source, choice: choice(value.choice) };
}

function account(value: unknown): ClaudeAccountView | null {
  if (!isRecord(value)) return null;
  const name = text(value.name);
  const configDir = text(value.configDir);
  if (name === null || configDir === null) return null;
  const until = text(value.limitedUntil);
  return {
    name,
    configDir,
    loggedIn: value.loggedIn === true,
    email: text(value.email),
    organization: text(value.organization),
    limitedUntil: until !== null && !Number.isNaN(Date.parse(until)) ? until : null,
  };
}

function detected(value: unknown): ClaudeAccountDetectedView | null {
  if (!isRecord(value)) return null;
  const configDir = text(value.configDir);
  const suggestedName = text(value.suggestedName);
  if (configDir === null || suggestedName === null) return null;
  return {
    configDir,
    suggestedName,
    loggedIn: value.loggedIn === true,
    email: text(value.email),
    organization: text(value.organization),
    registeredAs: text(value.registeredAs),
  };
}

const defined = <T,>(value: T | null): value is T => value !== null;

/** Narrow `claude-account.ts view --json`. */
function narrowView(value: unknown): ClaudeAccountsView {
  if (!isRecord(value) || value.version !== 1) {
    throw new Error(`printed an unexpected shape: ${JSON.stringify(value).slice(0, 200)}`);
  }
  const list = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : []);
  const loops = list(value.loops)
    .map((entry): ClaudeAccountsLoopView | null => {
      const base = target(entry);
      const loop = isRecord(entry) ? text(entry.loop) : null;
      return base === null || loop === null ? null : { ...base, loop, own: isRecord(entry) && entry.own === true };
    })
    .filter(defined);
  const problems = [
    ["the account registry", value.registryProblem],
    ["this host's override", value.overrideProblem],
    ["the project's config", value.configProblem],
  ]
    .map(([where, problem]) => (text(problem) === null ? null : `${where as string}: ${text(problem)}`))
    .filter(defined);
  return {
    accounts: list(value.accounts).map(account).filter(defined),
    detected: list(value.detected).map(detected).filter(defined),
    project: target(value.project),
    loops,
    problems,
    problem: null,
  };
}

// The CLI reads and writes small files on this host.
const SURFACE = { script: "runners/claude-account.ts", timeoutMs: 20_000 };
/** A change says in words what it did; one that says nothing is still done. */
const CHANGE = { ...SURFACE, parse: "text" as const, narrow: (said: unknown): string => text(said) ?? "done" };

/**
 * Every verb the page runs, one script: the view it reads, the five writes,
 * each of which edits only the host's account registry, an account's limit
 * mark or the project's override, and `login`, which writes nothing and opens
 * a terminal on this host for the operator to log an account in. The
 * read-only suite pins this list.
 */
export const CLAUDE_ACCOUNTS_SURFACE = {
  view: { ...SURFACE, args: ["view", "--json"], narrow: narrowView },
  add: { ...CHANGE, args: ["add"] },
  remove: { ...CHANGE, args: ["remove"] },
  clear: { ...CHANGE, args: ["clear"] },
  login: { ...CHANGE, args: ["login"] },
  assign: { ...CHANGE, args: ["assign"] },
  unassign: { ...CHANGE, args: ["unassign"] },
} satisfies Record<string, HarnessSurface<ClaudeAccountsView> | HarnessSurface<string>>;

/** The verb one request runs, and what follows it; the view is read again afterwards. */
export function claudeAccountsCall(request: ClaudeAccountsRequest): { surface: HarnessSurface<string>; args: string[] } {
  const S = CLAUDE_ACCOUNTS_SURFACE;
  switch (request.action) {
    case "add":
      return { surface: S.add, args: ["--name", request.name, "--dir", request.dir] };
    case "remove":
      return { surface: S.remove, args: ["--name", request.name] };
    case "clear-limit":
      return { surface: S.clear, args: ["--account", request.name] };
    case "login":
      return { surface: S.login, args: ["--account", request.name] };
    case "assign":
      return { surface: S.assign, args: ["--target", request.target, "--use", request.use.join(","), "--on-limit", request.onLimit] };
    case "assign-env":
      return { surface: S.assign, args: ["--target", request.target, "--env"] };
    case "unassign":
      return { surface: S.unassign, args: ["--target", request.target] };
  }
}

export interface ClaudeAccountsAdapter {
  view(): Promise<ClaudeAccountsView>;
  act(request: ClaudeAccountsRequest): Promise<ClaudeAccountsAnswer>;
}

export interface ClaudeAccountsAdapterConfig {
  harness: Harness;
  /** The project's registered checkout: the CLI's cwd, whose config and git common dir it reads. */
  root: string;
  /** Which checkout holds the project's config; the page's own lookup unless a test pins it. */
  configCheckout?: (root: string) => string;
}

export function createClaudeAccountsAdapter(config: ClaudeAccountsAdapterConfig): ClaudeAccountsAdapter {
  const { harness, root } = config;
  // The checkout holding the project's config, found per run: a main checkout
  // on a branch without `.ralph/` leaves it to the loops' worktrees, as every
  // other config read of the page does. Any worktree of the repo shares the
  // git common dir the override lives in.
  const at = () => harness.at({ root, config: (config.configCheckout ?? configCheckout)(root) });
  const view = async (): Promise<ClaudeAccountsView> => {
    const answer = await at().ask(CLAUDE_ACCOUNTS_SURFACE.view);
    return answer.ok ? answer.value : { ...EMPTY, problem: answer.why };
  };
  return {
    view,
    act: async (request) => {
      const { surface, args } = claudeAccountsCall(request);
      const answer = await at().ask(surface, { args });
      // Read again whatever the answer: a refused change may still have written part of it.
      return { ok: answer.ok, message: answer.ok ? answer.value : answer.why, view: await view() };
    },
  };
}
