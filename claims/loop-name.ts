/**
 * Which loop am I, and what are its labels?
 *
 * The one home of a loop's name and how it is found, the project's roster, and
 * the labels made from a name: `<loop>-wip`, `<loop>-blocked`, `<loop>-done`.
 *
 * It must never import the frontier (#1258). The answer used to live inside
 * `frontier/next-tasks.ts`, the largest module of the harness, so the loop
 * state, the controls, the plugins and the runner failures each loaded all of
 * it to learn a name.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { projectRoot } from "../loop/paths";
import { projectRosterEntries, type RosterEntry } from "../models/roster";

/**
 * The loops that work this backlog, and how a reader tells them apart.
 *
 * Several supervisors run against one tracker, each from a worktree of its
 * own, and the labels carry that identity: `<loop>-wip` is a claim,
 * `<loop>-blocked` is that loop wedged. The name is in the label rather than
 * beside it in a second `loop:*` tag so that one chip in the issue list
 * answers both "what state is this in" and "who has it".
 *
 * The roster is the project's: `loops` in its `.ralph/config.json`, so
 * another project's loops may share these names without sharing a fence.
 *
 * Every READ over these labels asks about the whole set, because the fence
 * they raise is "somebody is already on this ticket" and which loop that is
 * cannot change the answer. Only the WRITE names one loop: the one this
 * process belongs to.
 */
export type LoopName = string;

let cachedRoster: readonly RosterEntry[] | null = null;
/**
 * This project's loops with their roles. Resolved lazily and once: the pure
 * paths of this module must not need a project. A checkout without a config
 * throws on first use: there is no roster to fence claims with.
 *
 * Jav reads this one rather than the names: routing is written for the loops
 * that pick from the frontier, and a roster passed as bare names would let a
 * triager hold a route the frontier would never read.
 */
export function loopRosterEntries(): readonly RosterEntry[] {
  cachedRoster ??= projectRosterEntries(projectRoot());
  return cachedRoster;
}

/**
 * This project's loops by name, whatever their role — what the claim fences
 * compare and list. Derived from `loopRosterEntries()` rather than read again,
 * so a roster edit landing between two first uses cannot leave the fences on one
 * roster and Jav's route targets on another.
 */
export function loopRoster(): readonly string[] {
  return loopRosterEntries().map((entry) => entry.name);
}

export const wipLabelFor = (loop: LoopName): string => `${loop}-wip`;
export const stuckLabelFor = (loop: LoopName): string => `${loop}-blocked`;
/**
 * Applied at merge to both the issue and the pull request. Nothing in this
 * module reads it — attribution is its whole job — but it is derived here with
 * the other two so the family has one home: another loop then needs its name
 * added in one place rather than in prose scattered across `prompt.md`.
 */
export const doneLabelFor = (loop: LoopName): string => `${loop}-done`;

/** Every loop's claim label, in roster order: what a fence reads, since any loop's claim holds a ticket. */
export const wipLabels = (): readonly string[] => loopRoster().map(wipLabelFor);
/** Every loop's stuck label, in roster order. */
export const stuckLabels = (): readonly string[] => loopRoster().map(stuckLabelFor);

const firstPresent = (candidates: readonly string[], labels: Iterable<string>): string | null => {
  const present = labels instanceof Set ? labels : new Set(labels);
  return candidates.find((name) => present.has(name)) ?? null;
};

/**
 * The claim label a ticket carries, or null. It is also the answer to "which
 * loop holds this", which is why every caller renders the label it returns
 * rather than a fixed string.
 */
export const wipLabelOf = (labels: Iterable<string>): string | null =>
  firstPresent(wipLabels(), labels);

/** The stuck label a ticket carries, or null. Same reasoning as `wipLabelOf`. */
export const stuckLabelOf = (labels: Iterable<string>): string | null =>
  firstPresent(stuckLabels(), labels);

/**
 * Where a worktree records which loop it is. Untracked, one lowercase word.
 *
 * Found by walking UP from the working directory, never from this file's own
 * location: `frontier/next.ts` runs the pinned `origin/main` copy of the
 * frontier, and of this module with it, out of a temporary directory, so `import.meta.dirname` is
 * `/tmp/ralph-next-*` on the ordinary path and would look for the identity
 * beside a file that is not in any worktree. The cwd is the operator's, and
 * that is whose identity the claim should carry.
 *
 * Walking up rather than reading `./.ralph/loop-name` is what makes a call
 * from `src/` or `mobile/` resolve the same as one from the root.
 */
export function findLoopNameFile(from: string = process.cwd()): string | null {
  let dir = resolve(from);
  // Bounded by reaching the filesystem root, where `dirname` stops changing.
  for (;;) {
    const candidate = join(dir, ".ralph", "loop-name");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Which loop this process claims for, resolved exactly as `ralph/ralph.sh`
 * resolves it: `RALPH_LOOP_NAME` when set, otherwise `.ralph/loop-name` in
 * this worktree, otherwise the roster's first loop (`ralph`).
 *
 * Reading the file matters because this is also the HAND path. Under the loop
 * the supervisor has already exported the name, but a maintainer running
 * `bun run next -- --take-one` from the second worktree has not — and before
 * the file was consulted here that claim went out as `ralph-wip` from a
 * checkout whose every other mark said `rafa`, which is the single-label
 * collision `.loop-name` exists to prevent.
 *
 * An unrecognised name is refused rather than passed through: claiming under
 * `rafa2-wip` would raise a fence no reader here consults, so the
 * other loop would walk straight over the claim. A file that EXISTS but
 * yields nothing — unreadable, a directory, whitespace — is refused for the
 * same reason it is in `ralph.sh`: the fallback is not neutral, it is
 * `ralph`, so defaulting silently would hand the second loop the first one's
 * label at precisely the moment its identity broke.
 */
export function currentLoop(
  env: Record<string, string | undefined> = process.env,
  loopNameFile: string | null = findLoopNameFile(),
  roster: readonly string[] = loopRoster(),
): LoopName {
  const fromEnv = (env.RALPH_LOOP_NAME ?? "").trim();
  let raw = fromEnv;
  let source = "RALPH_LOOP_NAME";
  if (raw === "" && loopNameFile !== null && existsSync(loopNameFile)) {
    source = loopNameFile;
    let contents: string;
    try {
      contents = readFileSync(loopNameFile, "utf8");
    } catch (error) {
      throw new Error(
        `${loopNameFile} exists but could not be read (${(error as Error).message}); ` +
          "fix it or unset it — defaulting would claim under the other loop's label",
      );
    }
    raw = contents.trim();
    if (raw === "") {
      throw new Error(
        `${loopNameFile} is empty; write one of ${roster.join(", ")} or delete the file`,
      );
    }
  }
  // The roster's first loop, never a name this project's fence does not know.
  if (raw === "") return roster[0]!;
  const match = roster.find((name) => name === raw);
  if (match === undefined) {
    throw new Error(`${source} must be one of ${roster.join(", ")}; got '${raw}'`);
  }
  return match;
}
