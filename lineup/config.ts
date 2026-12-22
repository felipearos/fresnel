/**
 * Where the lineup editor listens, which checkouts it edits and, run on its
 * own, which project.
 *
 * The tool is meant to be run from anywhere — its defaults are absolute paths
 * derived from the harness's own location, never the working directory — and a
 * root an operator points at must be absolute too, so a `cd` cannot silently
 * change which `models.json` is edited. Bad configuration is a loud error at
 * startup rather than an editor that quietly edits nothing.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isRecord, type Env } from "./contracts";

/**
 * The harness checkout holding `models/models.ts`: this file's parent directory.
 *
 * Derived here rather than imported from the harness's `loop/paths.ts`, so the HTTP
 * layer imports no `ralph/*.ts` module and lifts out of the repo unchanged.
 */
export const HARNESS_DIR = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));

export const DEFAULT_HOST = "127.0.0.1";
// 8791-8795 are the dashboard's: its server, the design preview, the remote
// preview, the dev server and the demo (`dashboard/default-ports.test.ts`).
export const DEFAULT_PORT = 8796;

export const LINEUP_ENV = {
  port: "RALPH_LINEUP_PORT",
  roots: "RALPH_LINEUP_ROOTS",
  bun: "RALPH_LINEUP_BUN",
  project: "RALPH_LINEUP_PROJECT",
} as const;

/** A project id, as the registry and `models.json` spell it. */
const PROJECT_ID = /^[a-z0-9][a-z0-9._-]*$/;

export class LineupConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LineupConfigError";
  }
}

export interface LineupConfig {
  /**
   * Always `127.0.0.1`. Not configurable: the localhost-only property is the
   * point of the tool, and an override could only expose a write surface.
   */
  host: string;
  /** 0 asks the OS for an ephemeral port; the bound port is printed at startup. */
  port: number;
  /** Absolute repo/checkout roots, each holding the `models/models.json` it edits. */
  roots: string[];
  /** Absolute directory holding the ralph CLI scripts. */
  cliDir: string;
  bunPath?: string;
}

/** The standalone server's config: it edits one project, named at startup. */
export interface StandaloneLineupConfig extends LineupConfig {
  /** The project whose keys a request that names none edits. */
  project: string;
  /** Said at startup when no root has a block for the project: right for a new one, else a typo. */
  notice?: string;
}

export interface ConfigDefaults {
  /** The harness checkout (`RALPH_HOME`), which holds the CLI and its own lineup. */
  cliDir: string;
  /** The checkout whose lineup is edited when no root is configured. */
  root: string;
}

/**
 * The config every host of the editor shares. It names no project: the
 * dashboard calls it too, and pins a project per handler instead.
 */
export function configFromEnv(env: Env, defaults: ConfigDefaults): LineupConfig {
  const cliDir = resolve(defaults.cliDir);
  const portRaw = env[LINEUP_ENV.port]?.trim();
  const port = portRaw ? Number(portRaw) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new LineupConfigError(
      `${LINEUP_ENV.port} must be an integer between 0 and 65535; got '${portRaw}'`,
    );
  }

  const rootsRaw = env[LINEUP_ENV.roots]?.trim();
  const roots =
    rootsRaw === undefined || rootsRaw === ""
      ? [resolve(defaults.root)]
      : rootsRaw
          .split(",")
          .map((root) => root.trim())
          .filter((root) => root !== "");
  if (roots.length === 0) {
    throw new LineupConfigError(`${LINEUP_ENV.roots} listed no roots`);
  }
  for (const root of roots) {
    if (!isAbsolute(root)) {
      throw new LineupConfigError(`${LINEUP_ENV.roots} must be absolute paths; got '${root}'`);
    }
  }

  const bunPath = env[LINEUP_ENV.bun]?.trim();
  return {
    host: DEFAULT_HOST,
    port,
    roots,
    cliDir,
    ...(bunPath === undefined || bunPath === "" ? {} : { bunPath }),
  };
}

/** The keys only a lineup block has; a project block has loop names instead (`models/models.ts`). */
const STAGE_HEADS = ["orchestrator", "executor", "mapper", "code-context", "review"];

/**
 * The project ids the roots' `models/models.json` files hold, and the files
 * that could not be read. Only for a message, so it never throws, and it never
 * migrates: a loop block an old file keeps at its top level is left out, since
 * its name is a loop's and not a project's.
 */
function knownProjects(roots: readonly string[]): { ids: string[]; unread: string[] } {
  const ids = new Set<string>();
  const unread: string[] = [];
  for (const root of roots) {
    const path = join(root, "models", "models.json");
    let file: unknown;
    try {
      file = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      file = undefined;
    }
    if (!isRecord(file)) {
      unread.push(path);
      continue;
    }
    for (const [key, value] of Object.entries(file)) {
      if (!PROJECT_ID.test(key) || key === "default" || !isRecord(value)) continue;
      if (STAGE_HEADS.some((head) => head in value)) continue;
      ids.add(key);
    }
  }
  return { ids: [...ids].sort(), unread };
}

/** How to name a project, with the ids to choose from. */
function projectHelp(config: LineupConfig): string {
  const { ids, unread } = knownProjects(config.roots);
  const lines = [
    `Name it as the argument, or in ${LINEUP_ENV.project}:`,
    `  bun ${join(config.cliDir, "lineup", "server.ts")} <project>`,
  ];
  if (ids.length > 0) lines.push(`Known projects: ${ids.join(", ")}`);
  else if (unread.length === 0) lines.push("Known projects: none; models.json holds no project's block yet");
  if (unread.length > 0) lines.push(`No project ids could be read from ${unread.join(", ")}`);
  return lines.join("\n");
}

/**
 * The standalone server's config: `configFromEnv` plus the project it edits,
 * from the one argument or else `RALPH_LINEUP_PROJECT`. Neither is an error,
 * never a default: a guessed project would be somebody's lineup edited by
 * mistake. A well-formed id with no block yet is fine, a first save creates it.
 */
export function standaloneConfigFrom(argv: readonly string[], env: Env, defaults: ConfigDefaults): StandaloneLineupConfig {
  const config = configFromEnv(env, defaults);
  if (argv.length > 1) {
    throw new LineupConfigError(`expected one project argument; got ${argv.length}: ${argv.join(" ")}\n${projectHelp(config)}`);
  }
  const argument = argv[0]?.trim() ?? "";
  const project = argument || (env[LINEUP_ENV.project]?.trim() ?? "");
  if (project === "") throw new LineupConfigError(`no project named. ${projectHelp(config)}`);

  const source = argument === "" ? LINEUP_ENV.project : "the project argument";
  if (!PROJECT_ID.test(project)) {
    throw new LineupConfigError(`${source} must be a project id (lowercase, a-z0-9 . _ -); got '${project}'\n${projectHelp(config)}`);
  }
  if (project === "default") {
    throw new LineupConfigError(
      `${source} must be a project id; 'default' is the block every project falls back to, not a project\n${projectHelp(config)}`,
    );
  }
  const { ids, unread } = knownProjects(config.roots);
  // A file that cannot be read is the page's to report, not a missing block.
  if (ids.includes(project) || unread.length > 0) return { ...config, project };
  const known = ids.length === 0 ? "" : ` (it has ${ids.join(", ")})`;
  return { ...config, project, notice: `models.json has no block for '${project}' yet${known}; a save adds one` };
}
