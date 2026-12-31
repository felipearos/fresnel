/**
 * What a loop's control record says about its reload: the `reload` command
 * (`loop/controls.ts`) by which an agent replaces itself with the newest harness.
 *
 * Apart from `loop/controls.ts` because the two readings that ask it
 * (`loop/harness-version.ts`, `loop/harness-reload.ts`) run over every loop of
 * the host and need neither the tracker nor the plugins that module loads.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readInbox, settledOutcome } from "./control-inbox";
import { changeLocked, hostStatePath } from "./locked-file";

/** The record, as `loop/controls.ts` names it; its test holds the two together. */
const CONTROL_RECORD = ".ralph/logs/controls.json";

/** Said to an operator about a supervisor whose script has no reload. */
export const CANNOT_RELOAD =
  "it started on a version that cannot update itself while it runs: stop it and start it again, once";

export interface ReloadNote {
  key: string | null;
  why: string;
  at: string;
}

/** The control record's `reload` part. It belongs to one run: a new one starts with none. */
export interface ReloadRecord {
  /** Whether the supervisor that polled last said it can reload. */
  able: boolean;
  /** Accepted, and waiting for the iteration boundary. */
  asked: ReloadNote | null;
  /**
   * Answered, so the supervisor is replacing itself; `pass` is the gate pass it
   * was at (`gatePassFor`). Still here at a later poll of the same run, the
   * replacement did not happen.
   */
  handed: (ReloadNote & { pass: string }) | null;
  /** The last one that did not happen, until the next is asked for. */
  failed: ReloadNote | null;
}

export const blankReload = (able: boolean): ReloadRecord => ({ able, asked: null, handed: null, failed: null });

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

const note = (value: unknown): ReloadNote | null =>
  isRow(value) ? { key: text(value.key), why: text(value.why) ?? "no reason given", at: text(value.at) ?? "" } : null;

/** Null for a record from before there was a reload, and for anything malformed. */
export function parseReload(value: unknown): ReloadRecord | null {
  if (!isRow(value)) return null;
  const handed = note(value.handed);
  return {
    able: value.able === true,
    asked: note(value.asked),
    handed: handed === null ? null : { ...handed, pass: text((value.handed as Row).pass) ?? "" },
    failed: note(value.failed),
  };
}

/** Where one running loop stands with a reload. */
export interface ReloadStanding {
  /** Null until its supervisor has polled with this version of the controls. */
  able: boolean | null;
  /** A request is waiting: in the inbox, or accepted. */
  asked: boolean;
  /** An operator's hold or a question is holding it, and a reload waits for that. */
  held: boolean;
  failed: ReloadNote | null;
}

/**
 * How `run` stands. The record counts only for the run it belongs to; a hold
 * counts whoever took it, since a new run adopts it. `run` null is a loop whose
 * run could not be told. Never throws.
 */
export function reloadStanding(root: string, run: string | null): ReloadStanding {
  let record: Row = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, CONTROL_RECORD), "utf8"));
    if (isRow(parsed)) record = parsed;
  } catch {
    // No record yet: nothing is known about it.
  }
  const reload = run !== null && record.ralphRun === run ? parseReload(record.reload) : null;
  return {
    able: reload?.able ?? null,
    asked: reload?.asked != null || reload?.handed != null || waitingReload(root, run),
    held: isRow(record.hold),
    failed: reload?.failed ?? null,
  };
}

/** A `reload` in the inbox that the loop has not read, and will not refuse for naming another run. */
function waitingReload(root: string, run: string | null): boolean {
  return readInbox(root).some((entry) => {
    if (entry.kind !== "command" || entry.value.command !== "reload") return false;
    const named = text(entry.value.run);
    return (named === null || run === null || named === run) && settledOutcome(root, entry.stem) === null;
  });
}

/* --------------------------------------------------------------------------
 * Who was asked in the last update of a checkout. An agent that has reloaded
 * says nothing of having been asked, so how far an update has got ("17 of 26")
 * can be told only against this list. One entry per checkout, kept for the host.
 * ----------------------------------------------------------------------- */

export const askedPath = (env: NodeJS.ProcessEnv): string => hostStatePath(env, "harness-update.json");

/** The worktrees asked in the last update, by checkout. A missing or damaged file, or entry, is nobody. */
export function readAsked(path: string): Record<string, string[]> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRow(value) || value.version !== 1 || !isRow(value.checkouts)) return {};
    return Object.fromEntries(Object.entries(value.checkouts).filter(
      (entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every((worktree) => typeof worktree === "string"),
    ));
  } catch {
    return {};
  }
}

/**
 * Record who an update asked. `more`: some of them still wait from the update
 * before it, so it is the same one going on and its list grows; otherwise the
 * list starts again. Throws when it cannot be written.
 */
export async function noteAsked(checkout: string, worktrees: readonly string[], more: boolean, env: NodeJS.ProcessEnv): Promise<void> {
  const path = askedPath(env);
  await changeLocked(path, () => {
    const checkouts = readAsked(path);
    checkouts[checkout] = [...new Set([...(more ? (checkouts[checkout] ?? []) : []), ...worktrees])];
    return { store: { version: 1, checkouts }, result: undefined };
  });
}
