/**
 * The harness reading, from the page's side of the process boundary (#941):
 * whether the checkout the loops run from is missing merged changes.
 *
 * It runs the harness's `loop/harness-version.ts`, which finds the checkouts,
 * fetches and compares, and owns the file of the episodes already told. An
 * answer is narrowed whole: one wrong field makes the reading a failure, since
 * a half-read one could say "nothing is missing". A failure is said in this
 * module's words, never by quoting the CLI's output.
 */
import { join, resolve } from "node:path";

import { defaultBunPath, isRecord } from "./adapter";
import type { Env, HarnessCheckoutView, HarnessLoopView } from "./contracts";
import { guarded, type ExecResult, type Executor } from "./executor";
import { LIFECYCLE_SURFACE } from "./lifecycle-adapter";

export const HARNESS_VERSION_SCRIPT = "loop/harness-version.ts";

/**
 * The verbs the server runs. `read` adds `--start <start.sh>` and one
 * `--worktree <dir>` per loop, as does `follow`, the same reading with no
 * fetch, for while an update goes on; `told` adds `--checkout <path> --commit <sha>`
 * and is the one write. The read-only suite pins this list.
 */
export const HARNESS_VERSION_SURFACE = {
  read: { script: HARNESS_VERSION_SCRIPT, args: ["--json"] },
  follow: { script: HARNESS_VERSION_SCRIPT, args: ["--json", "--no-fetch"] },
  told: { script: HARNESS_VERSION_SCRIPT, args: ["told"] },
} as const;

/** One checkout as the CLI prints it: its loops are worktrees, and it says what the operator is owed. */
export interface HarnessCheckoutReading extends Omit<HarnessCheckoutView, "missing" | "loops"> {
  missing: (NonNullable<HarnessCheckoutView["missing"]> & { oldestCommit: string }) | null;
  owed: boolean;
  /** The worktrees of the harness's own repository, when `owed`. */
  own: string[];
  loops: ({ worktree: string } & Omit<HarnessLoopView, "project" | "loop">)[];
}

export interface HarnessReading {
  loops: "found" | "none" | "unreadable";
  checkouts: HarnessCheckoutReading[];
}

export type HarnessAnswer = { ok: true; reading: HarnessReading } | { ok: false; why: string };

export interface HarnessVersionAdapter {
  /** The checkouts the loops running in `worktrees` were started from, against a new fetch or the last one. Never rejects. */
  read(worktrees: readonly string[], how?: "read" | "follow"): Promise<HarnessAnswer>;
  /** Record that the operator was told of an episode; false when it was not recorded. */
  told(checkout: string, commit: string): Promise<boolean>;
}

export interface HarnessVersionAdapterConfig {
  /** The harness checkout the CLI is run from. */
  cliDir: string;
  bunPath?: string;
  /** The starter the dashboard uses; defaults to `start.sh` in `cliDir`. Its checkout is read when no loop is running. */
  startScript?: string;
  env?: Env;
  exec: Executor;
}

/** Not the shape the CLI promises: caught below, so no part of the output is shown. */
class Unexpected extends Error {}

const expect = (holds: boolean): void => {
  if (!holds) throw new Unexpected();
};
const text = (value: unknown): string => {
  if (typeof value !== "string" || value === "") throw new Unexpected();
  return value;
};
const list = <T>(value: unknown, entry: (item: unknown) => T): T[] => {
  if (!Array.isArray(value)) throw new Unexpected();
  return value.map(entry);
};
const record = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw new Unexpected();
  return value;
};
const count = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Unexpected();
  return value;
};
const oneOf = <T extends string>(value: unknown, known: readonly T[]): T => {
  const found = known.find((entry) => entry === value);
  if (found === undefined) throw new Unexpected();
  return found;
};

const missingOf = (value: unknown): HarnessCheckoutReading["missing"] => {
  if (value === null) return null;
  const fields = record(value);
  const missing = {
    count: count(fields.count),
    oldestAt: text(fields.oldestAt),
    oldestCommit: text(fields.oldestCommit),
    // A commit may have an empty subject.
    subjects: list(fields.subjects, (subject) => (subject === "" ? "" : text(subject))),
    more: count(fields.more),
  };
  expect(missing.count > 0 && !Number.isNaN(Date.parse(missing.oldestAt)));
  return missing;
};

const updateOf = (value: unknown): HarnessCheckoutReading["update"] => {
  if (value === null) return null;
  const { command, why } = record(value);
  return command === undefined ? { why: text(why) } : { command: text(command) };
};

const reloadOf = (value: unknown): NonNullable<HarnessLoopView["reload"]> => {
  const { state, why, ticket } = record(value);
  return {
    state: oneOf(state, ["not-asked", "asked", "paused", "cannot", "failed"]),
    why: why === null ? null : text(why),
    ticket: ticket === null ? null : count(ticket),
  };
};

const loopOf = (value: unknown): Omit<HarnessLoopView, "project" | "loop"> => {
  const { harness, reload, asked } = record(value);
  const read = oneOf(harness, ["current", "old", "unknown"]);
  expect((read === "old") === (reload !== undefined) && (asked === undefined || asked === true));
  return { harness: read, ...(reload === undefined ? {} : { reload: reloadOf(reload) }), ...(asked === true ? { asked } : {}) };
};

const readingOf = (value: unknown, asked: ReadonlySet<string>): HarnessReading => {
  // Only what was asked about can be put back on a project.
  const worktree = (item: unknown): string => {
    const dir = text(item);
    expect(asked.has(dir));
    return dir;
  };
  const { version, loops, checkouts } = record(value);
  expect(version === 1);
  return {
    loops: oneOf(loops, ["found", "none", "unreadable"]),
    checkouts: list(checkouts, (item) => {
      const fields = record(item);
      const checkout: HarnessCheckoutReading = {
        path: text(fields.path),
        state: oneOf(fields.state, ["current", "behind", "unknown"]),
        reason: fields.reason === null ? null : text(fields.reason),
        missing: missingOf(fields.missing),
        update: updateOf(fields.update),
        owed: fields.owed === true,
        own: list(fields.own, worktree),
        loops: list(fields.loops, (entry) => ({ worktree: worktree(record(entry).worktree), ...loopOf(entry) })),
      };
      const behind = checkout.state === "behind";
      expect(typeof fields.owed === "boolean" && (behind || !checkout.owed));
      expect(behind === (checkout.missing !== null) && behind === (checkout.update !== null));
      expect((checkout.state === "unknown") === (checkout.reason !== null));
      return checkout;
    }),
  };
};

export function createHarnessVersionAdapter(config: HarnessVersionAdapterConfig): HarnessVersionAdapter {
  const cliDir = resolve(config.cliDir);
  const bunPath = config.bunPath ?? defaultBunPath();
  const startScript = resolve(config.startScript ?? join(cliDir, LIFECYCLE_SURFACE.start.script));
  const exec = guarded(config.exec);
  const run = (args: readonly string[]): Promise<ExecResult> =>
    exec({ command: bunPath, args: [join(cliDir, HARNESS_VERSION_SCRIPT), ...args], cwd: cliDir, env: { ...process.env, ...config.env } });
  return {
    read: async (worktrees, how = "read") => {
      const result = await run([
        ...HARNESS_VERSION_SURFACE[how].args,
        "--start",
        startScript,
        ...worktrees.flatMap((worktree) => ["--worktree", worktree]),
      ]);
      const failed = (why: string): HarnessAnswer => ({ ok: false, why: `harness-version.ts ${why}` });
      if (result.status === null) return failed("did not finish");
      if (result.status !== 0) return failed(`exited ${String(result.status)}`);
      let printed: unknown;
      try {
        printed = JSON.parse(result.stdout);
      } catch {
        return failed("did not print JSON");
      }
      try {
        return { ok: true, reading: readingOf(printed, new Set(worktrees)) };
      } catch (error) {
        if (error instanceof Unexpected) return failed("printed an unexpected shape");
        throw error;
      }
    },
    told: async (checkout, commit) =>
      (await run([...HARNESS_VERSION_SURFACE.told.args, "--checkout", checkout, "--commit", commit])).status === 0,
  };
}
