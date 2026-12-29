/**
 * One reading of a GitHub project's open backlog, shared by the loops of a
 * host that wait for work.
 *
 * Every waiting loop used to read the whole backlog on every poll, nearly
 * always to be told what the loop before it was told. Now the waiting poll
 * first asks GitHub one small question, "what changed last?" (the mark), and a
 * reading taken under the same mark answers in place of a new one.
 *
 * What it may be used for is narrow on purpose:
 *   - A waiting gate's dry run uses it only to learn that there is NOTHING to
 *     do. Anything else it seems to show is asked again live, and a claim never
 *     sees it (`frontier/frontier-gate.ts`).
 *   - The dashboard's dry run draws the backlog page from it: it starts nothing.
 *   - It is asked for again after `FULL_EVERY_MS`, because GitHub does not
 *     stamp every change: a blocker link added or removed, a blocker closed in
 *     another repository, a deleted issue. Those are what it can hide, and for
 *     no longer than that. A new ticket, a label, an edit, a comment and a
 *     close all move the mark, so they are seen by the very next poll.
 *   - No lock. Loops that find it out of date together each read for
 *     themselves, as they always did, and the last one to finish is kept. A
 *     reading saved late carries its own older mark, so it is only read again.
 *
 * Whatever is wrong with it (missing, cut short, damaged, too old, from another
 * project, account or version, not writable) the poll reads live.
 */
import { createHash } from "node:crypto";
import { chmodSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { commonStatePath } from "../claims/claim-lease";
import type { ForeignBlocker, ForeignIssueState } from "../tracker/types";
import { parseIncluded } from "./github-rate-limit";
import type { BlockerRef, ClosedIssue, OpenPullRequest, RawIssue } from "./next-tasks";
import type { PullRequest } from "./pull-requests";
import type { ProjectIdentity } from "./relations";

/** What GitHub said about the backlog, without anything kept on this host: claims are read fresh every time. */
export interface BacklogFacts {
  open: { issue: RawIssue; blockers: BlockerRef[]; foreignBlockers: ForeignBlocker[] }[];
  closed: ClosedIssue[];
  openPrs: OpenPullRequest[];
  /** The entries of the census's map. */
  foreignStates: [string, ForeignIssueState][];
  openCut: boolean;
  /** The open pull requests as the gate reads them, newest first. */
  pulls: PullRequest[];
}

/** Which reading a poll may use or replace. */
export interface BacklogTicket {
  path: string;
  /** Project, account and the gate's version (`backlogKey`). */
  key: string;
  /** What changed last when it was asked, before the reading. */
  mark: string;
}

/** First line of the file; the facts are the second, so a reading of no use is refused unparsed. */
interface Header extends BacklogTicket {
  version: 1;
  /** The version of the code that made the reading (`codeStamp`). */
  reader: string;
  /** Epoch milliseconds, when the mark was asked for. */
  readAt: number;
  sum: string;
}

/** How long a reading may answer: the longest a change without a stamp stays unseen. */
export const FULL_EVERY_MS = 10 * 60_000;
/**
 * No reading is kept while the last change is younger than this. A second
 * change in the same second would leave the mark as it was, and GitHub's
 * servers may take a moment to agree on what they were just told.
 */
const SETTLE_MS = 10_000;
const FORGET_AFTER_MS = 24 * 60 * 60_000;
const FILE = "ralph-shared-backlog";

/** More than one row: a change stamped a moment before the newest one still changes the list. */
const MARK_ROWS = 5;
export const MARK_ARGS = [
  "api",
  "--include",
  `repos/{owner}/{repo}/issues?state=all&sort=updated&direction=desc&per_page=${MARK_ROWS}`,
];
/** One small call. Slower than this, the live reading is the better use of the time. */
export const MARK_TIMEOUT_MS = 10_000;

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const readOr = (path: string, other: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return other;
  }
};

/**
 * The code a reading is made and read with, below `home`: loops on different
 * versions never share one. The two folders whole, because which module gives
 * a fact its shape changes more often than this list would.
 */
export function codeStamp(home: string): string {
  const hash = createHash("sha256");
  for (const folder of ["frontier", "tracker"]) {
    for (const file of readdirSync(join(home, folder)).sort()) {
      if (file.endsWith(".ts") && !file.endsWith(".test.ts")) hash.update(`${folder}/${file}\0${readFileSync(join(home, folder, file), "utf8")}\0`);
    }
  }
  return hash.digest("hex");
}

/**
 * Who asks and what about. `gh`'s own account is in its hosts file, or in the
 * environment; both go in hashed, never as they are.
 */
export function backlogKey(options: { env: NodeJS.ProcessEnv; repo: string; identity: ProjectIdentity; code: string }): string {
  const { env, repo, identity, code } = options;
  const config = env.GH_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "gh");
  const account = [env.GH_HOST, env.GH_REPO, env.GH_TOKEN, env.GITHUB_TOKEN, readOr(join(config, "hosts.yml"), "")];
  return sha(JSON.stringify([repo, identity, code, config, ...account.map((part) => part ?? null)]));
}

/** In git's common directory, so one project's worktrees share it. The key is in the name: two versions keep one each. */
export function backlogPath(key: string, gitDir = process.cwd()): string {
  return commonStatePath(`${FILE}.${key.slice(0, 16)}.json`, gitDir);
}

/**
 * The mark in the answer to `MARK_ARGS`, or null when it cannot be read.
 * `settled`: a reading taken now may be kept. Judged on GitHub's clock alone.
 */
export function parseMark(stdout: string): { mark: string; settled: boolean } | null {
  try {
    const { headers, body } = parseIncluded(stdout);
    const rows: unknown = JSON.parse(body);
    if (!Array.isArray(rows)) return null;
    const stamps = (rows as { number?: unknown; updated_at?: unknown }[]).map(({ number, updated_at }) => {
      if (typeof number !== "number" || typeof updated_at !== "string" || Number.isNaN(Date.parse(updated_at))) throw new Error("not a row");
      return { number, at: updated_at };
    });
    const newest = Math.max(0, ...stamps.map(({ at }) => Date.parse(at)));
    const settled = Date.parse(headers.date ?? "") - newest >= SETTLE_MS;
    return { mark: stamps.map(({ number, at }) => `${number}@${at}`).join(" "), settled };
  } catch {
    return null;
  }
}

/** The reading `wanted` names, or null when there is none that may be used. Never throws. */
export function loadBacklog(wanted: BacklogTicket, options: { now: number; reader?: string }): BacklogFacts | null {
  try {
    const text = readFileSync(wanted.path, "utf8");
    const split = text.indexOf("\n");
    const header = JSON.parse(text.slice(0, split)) as Partial<Header> | null;
    if (header?.version !== 1 || header.key !== wanted.key || header.mark !== wanted.mark) return null;
    if (options.reader !== undefined && header.reader !== options.reader) return null;
    // One from the future is from before the clock moved back, and would never grow old.
    if (typeof header.readAt !== "number" || header.readAt > options.now || options.now - header.readAt >= FULL_EVERY_MS) return null;
    const facts = text.slice(split + 1);
    return header.sum === sha(facts) ? (JSON.parse(facts) as BacklogFacts) : null;
  } catch {
    return null;
  }
}

/** Keep a reading for the other loops. Never throws: one that cannot be kept is one the next poll makes again. */
export function saveBacklog(ticket: BacklogTicket, facts: BacklogFacts, options: { readAt: number; reader: string }): void {
  // A state that could not be read holds its ticket back; the next poll must ask again, not in ten minutes.
  if (facts.foreignStates.some(([, { state, reason }]) => state === "unreadable" && reason === "read failed")) return;
  const temp = `${ticket.path}.${process.pid}.tmp`;
  try {
    const body = JSON.stringify(facts);
    const header: Header = { version: 1, ...ticket, ...options, sum: sha(body) };
    writeFileSync(temp, `${JSON.stringify(header)}\n${body}`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, ticket.path);
    forgetOthers(ticket.path, options.readAt);
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      // It was never made.
    }
  }
}

/** The readings of versions and accounts no loop has used for a day, and what a dead writer left. */
function forgetOthers(path: string, now: number): void {
  const name = basename(path).slice(0, basename(path).indexOf(FILE)) + FILE;
  for (const file of readdirSync(dirname(path))) {
    if (!file.startsWith(`${name}.`) || file === basename(path)) continue;
    try {
      if (now - statSync(join(dirname(path), file)).mtimeMs > FORGET_AFTER_MS) unlinkSync(join(dirname(path), file));
    } catch {
      // Another loop removed it first.
    }
  }
}

/** The word of a gate, or of the dashboard, to its dry run, in the child's environment: use this reading, or make and keep it. */
export type BacklogOrder = BacklogTicket & { do: "use" | "keep"; askedAt: number };

export const ORDER_ENV = "RALPH_SHARED_BACKLOG_ORDER";

/** The order in `env`, or null: none, or not one this version understands. */
export function backlogOrder(env: NodeJS.ProcessEnv): BacklogOrder | null {
  try {
    const order = JSON.parse(env[ORDER_ENV] ?? "null") as Partial<BacklogOrder> | null;
    if (order === null || (order.do !== "use" && order.do !== "keep") || typeof order.askedAt !== "number") return null;
    if (![order.path, order.key, order.mark].every((part) => typeof part === "string")) return null;
    return order as BacklogOrder;
  } catch {
    return null;
  }
}
