/**
 * What the Settings page offers to add (`GET /api/settings/suggestions`): the
 * gates a project's `package.json` already defines, the install step its
 * lockfile names, the env files a new worktree would lack, and the check
 * names its repository reports. Read on this host, on demand, and never
 * relayed: a suggestion only helps the operator who edits, and editing is
 * local-only.
 *
 * Each part degrades to empty on its own. A suggestion is a shortcut to typing
 * the same thing, so an unreadable `package.json` or a gh failure costs the
 * shortcut, never the page.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { AgentsDeps } from "./agents";
import type { SettingsSuggestionsView } from "./contracts";

export type PackageManager = NonNullable<SettingsSuggestionsView["packageManager"]>;

/** Lockfiles in the order they are believed: a checkout holding two is most likely mid-migration to the first. */
const LOCKFILES: readonly [string, PackageManager][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** Each package manager's install that refuses to change the lockfile: a worktree must get what the base branch pinned. */
export const INSTALL_COMMANDS: Record<PackageManager, string> = {
  bun: "bun install --frozen-lockfile",
  pnpm: "pnpm install --frozen-lockfile",
  yarn: "yarn install --frozen-lockfile",
  npm: "npm ci",
};

/** Yarn 2 and later dropped `--frozen-lockfile` for `--immutable`. */
export const YARN_BERRY_INSTALL = "yarn install --immutable";

/**
 * The install for `manager`. Yarn 2+ shows itself by a `.yarnrc.yml` or a
 * `packageManager` field naming `yarn@2` or later; anything else is Yarn 1.
 */
export function installCommand(manager: PackageManager, yarn: { yarnrcYml: boolean; packageManagerField: unknown }): string {
  if (manager !== "yarn") return INSTALL_COMMANDS[manager];
  const declared = typeof yarn.packageManagerField === "string" ? /^yarn@(\d+)/.exec(yarn.packageManagerField) : null;
  const berry = yarn.yarnrcYml || (declared !== null && Number(declared[1]) >= 2);
  return berry ? YARN_BERRY_INSTALL : INSTALL_COMMANDS.yarn;
}

/**
 * The scripts that read as checks a loop should pass: a fixed list, plus the
 * usual families with a `:part` suffix (`test:unit`, `lint:css`). Matched by
 * pattern, never by what a script runs: the gate is `<pm> run <name>`, and
 * the name is the only text from `package.json` that reaches it.
 */
const CHECK_FAMILIES = ["lint", "typecheck", "type-check", "check", "test", "e2e"] as const;
const CHECK_SCRIPT = /^(lint|test|typecheck|type-check|check|e2e)(:[a-z0-9-]+)?$/;
const CHECK_EXTRAS = ["tsc", "build"] as const;

/** Where a check script sits in the offer list: its family's place, then the extras. */
const checkRank = (script: string): number => {
  const family = CHECK_SCRIPT.exec(script)?.[1];
  if (family !== undefined) return CHECK_FAMILIES.indexOf(family as (typeof CHECK_FAMILIES)[number]);
  return CHECK_FAMILIES.length + CHECK_EXTRAS.indexOf(script as (typeof CHECK_EXTRAS)[number]);
};

const isCheckScript = (script: string): boolean => CHECK_SCRIPT.test(script) || (CHECK_EXTRAS as readonly string[]).includes(script);

/** A script's gate name: kebab-case, so `test:unit` is the gate `test-unit`. */
const gateNameOf = (script: string): string => script.replace(/:/g, "-");

/** The package manager the first lockfile present names; null when there is none. */
export function packageManagerOf(present: (file: string) => boolean): PackageManager | null {
  for (const [file, manager] of LOCKFILES) if (present(file)) return manager;
  return null;
}

/**
 * The gates `scripts` suggests: each check-like script, run through the
 * package manager (npm when the lockfile names none), families in a fixed
 * order and each family's scripts by name. A gate the config already has is
 * left out, so Add all never makes a duplicate.
 */
export function gateSuggestions(
  scripts: Record<string, unknown>,
  manager: PackageManager | null,
  existing: readonly string[] = [],
): { name: string; command: string }[] {
  const runner = manager ?? "npm";
  return Object.keys(scripts)
    .filter((script) => typeof scripts[script] === "string" && isCheckScript(script) && !existing.includes(gateNameOf(script)))
    .sort((left, right) => checkRank(left) - checkRank(right) || left.localeCompare(right))
    .map((script) => ({ name: gateNameOf(script), command: `${runner} run ${script}` }));
}

/** `package.json`'s `scripts` and `packageManager`, or neither when the file is missing, unreadable or not JSON. */
function packageJsonOf(checkout: string): { scripts: Record<string, unknown>; packageManager: unknown } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(checkout, "package.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return { scripts: {}, packageManager: null };
    const { scripts, packageManager } = parsed as { scripts?: unknown; packageManager?: unknown };
    return {
      scripts: typeof scripts === "object" && scripts !== null && !Array.isArray(scripts) ? (scripts as Record<string, unknown>) : {},
      packageManager: packageManager ?? null,
    };
  } catch {
    return { scripts: {}, packageManager: null };
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * How long a repository's reported check names are reused. They cost a dozen
 * gh calls and change when a workflow does, which is rarely while someone
 * edits a project's settings.
 */
export const CHECKS_TTL_MS = 5 * 60_000;

export interface ChecksCache {
  now(): number;
  readonly entries: Map<string, { value: string[]; at: number }>;
}

const moduleChecks: ChecksCache = { now: () => Date.now(), entries: new Map() };

/** The suggestions for the project whose main checkout is `checkout`; never throws. */
export async function projectSuggestions(deps: AgentsDeps, checkout: string, cache: ChecksCache = moduleChecks): Promise<SettingsSuggestionsView> {
  const packageManager = packageManagerOf((file) => existsSync(join(checkout, file)));
  const pkg = packageJsonOf(checkout);
  const config = await deps.agents.readConfig({ at: checkout });
  const gates = gateSuggestions(pkg.scripts, packageManager, config.ok ? config.value.gates.map((gate) => gate.name) : []);
  // Untracked only, as git lists them: a committed .env is the worktree's
  // already, and a copy over it would throw away what the branch holds.
  const untracked = await deps.agents.untrackedEnvFiles(checkout);
  const envFiles = untracked.ok ? untracked.value.filter((file) => isFile(join(checkout, file))).sort() : [];

  let checks: string[] = [];
  let checksProblem: string | null = null;
  if (!config.ok) {
    checksProblem = `the config could not be read: ${config.why}`;
  } else {
    const key = `${config.value.repo}\u0000${config.value.baseBranch}`;
    const hit = cache.entries.get(key);
    if (hit !== undefined && cache.now() - hit.at < CHECKS_TTL_MS) {
      checks = hit.value;
    } else {
      const reported = await deps.agents.reportedChecks(config.value.repo, config.value.baseBranch);
      if (reported.ok) {
        checks = reported.value;
        cache.entries.set(key, { value: checks, at: cache.now() });
      } else {
        checksProblem = reported.why;
      }
    }
  }

  return {
    packageManager,
    install:
      packageManager === null
        ? null
        : installCommand(packageManager, { yarnrcYml: isFile(join(checkout, ".yarnrc.yml")), packageManagerField: pkg.packageManager }),
    gates,
    envFiles,
    checks,
    checksProblem,
  };
}
