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

/** The scripts that read as checks a loop should pass, in the order a gate list reads best. */
const CHECK_SCRIPTS = ["lint", "typecheck", "type-check", "tsc", "check", "test", "build"] as const;

/** Env files a project keeps untracked in its main checkout, which a fresh worktree does not have. */
const ENV_FILES = [".env", ".env.local"] as const;

/** The package manager the first lockfile present names; null when there is none. */
export function packageManagerOf(present: (file: string) => boolean): PackageManager | null {
  for (const [file, manager] of LOCKFILES) if (present(file)) return manager;
  return null;
}

/**
 * The gates `scripts` suggests: each check-like script, run through the
 * package manager (npm when the lockfile names none). A script named like a
 * gate the config already has is left out, so Add all never makes a duplicate.
 */
export function gateSuggestions(
  scripts: Record<string, unknown>,
  manager: PackageManager | null,
  existing: readonly string[] = [],
): { name: string; command: string }[] {
  const runner = manager ?? "npm";
  return CHECK_SCRIPTS.filter((script) => typeof scripts[script] === "string" && !existing.includes(script)).map((script) => ({
    name: script,
    command: `${runner} run ${script}`,
  }));
}

/** `package.json`'s `scripts`, or none when the file is missing, unreadable or not JSON. */
function scriptsOf(checkout: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(checkout, "package.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return {};
    const scripts = (parsed as { scripts?: unknown }).scripts;
    return typeof scripts === "object" && scripts !== null && !Array.isArray(scripts) ? (scripts as Record<string, unknown>) : {};
  } catch {
    return {};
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
  const config = await deps.agents.readConfig({ at: checkout });
  const gates = gateSuggestions(scriptsOf(checkout), packageManager, config.ok ? config.value.gates.map((gate) => gate.name) : []);
  const envFiles = ENV_FILES.filter((file) => isFile(join(checkout, file)));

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
    install: packageManager === null ? null : INSTALL_COMMANDS[packageManager],
    gates,
    envFiles: [...envFiles],
    checks,
    checksProblem,
  };
}
