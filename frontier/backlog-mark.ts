/**
 * "What changed last in this project's backlog?", asked of GitHub in one REST
 * call that spends none of the GraphQL quota, and what the answer allows: a
 * reading already made under the same mark (`frontier/shared-backlog.ts`).
 *
 * Two readers ask it: a waiting loop's poll (`frontier/frontier-gate.ts`), and
 * the dashboard, through the CLI below, before it refreshes the lists its pages
 * draw. The CLI prints `{ mark, settled, order }`, or `null` when there is no
 * mark to go by and the caller must read GitHub as if this did not exist.
 *
 * The mark moves for issues and pull requests: opened, edited, labelled,
 * commented on, closed, merged. It does NOT move when a check run finishes, so
 * nothing that shows checks may be kept under it.
 */
import { runProbe } from "../loop/probe-run";
import { RALPH_HOME, projectRoot } from "../loop/paths";
import { loadProjectConfig } from "../loop/project-config";
import { frontierTracker } from "./next-tasks";
import { planIdentity } from "./plan";
import {
  MARK_ARGS,
  MARK_TIMEOUT_MS,
  backlogKey,
  backlogPath,
  codeStamp,
  loadBacklog,
  parseMark,
  type BacklogFacts,
  type BacklogOrder,
  type BacklogTicket,
} from "./shared-backlog";

export interface AskedBacklog {
  /** A reading made under this mark, or null: there is none that may be used. */
  facts: BacklogFacts | null;
  ticket: BacklogTicket;
  /** Whether a reading made now may be kept (`parseMark`). */
  settled: boolean;
  askedAt: number;
}

interface AskedMark {
  mark: string;
  settled: boolean;
  askedAt: number;
}

/** Null whenever GitHub did not give a mark: the caller reads live. */
async function askMark(): Promise<AskedMark | null> {
  const askedAt = Date.now();
  const asked = await runProbe("gh", MARK_ARGS, { timeoutMs: MARK_TIMEOUT_MS });
  const answer = asked.ok ? parseMark(asked.stdout) : null;
  return answer === null ? null : { ...answer, askedAt };
}

function readingUnder({ mark, settled, askedAt }: AskedMark, code: string): AskedBacklog {
  const root = projectRoot();
  const { repo } = loadProjectConfig(root);
  const key = backlogKey({ env: process.env, repo, identity: planIdentity(root), code });
  const ticket = { path: backlogPath(key, root), key, mark };
  return { facts: loadBacklog(ticket, { now: askedAt }), ticket, settled, askedAt };
}

/**
 * The shared reading a poll may use, and what it may keep in its place. Null:
 * neither, so the poll reads live. Only for a project whose tickets are the
 * issues of its one GitHub repository, which the caller has checked.
 */
export async function askBacklog(code: string): Promise<AskedBacklog | null> {
  try {
    const asked = await askMark();
    return asked === null ? null : readingUnder(asked, code);
  } catch {
    return null;
  }
}

/** What the CLI prints. */
export interface BacklogMark {
  mark: string;
  settled: boolean;
  /** The value of `ORDER_ENV` for the `next-tasks.ts --dry-run` that follows, or null: it reads live. */
  order: string | null;
}

/** A keyed tracker's tickets are not GitHub's, and with several repositories the pull requests are another's (#924). */
function sharesReading(): boolean {
  const tracker = frontierTracker();
  return tracker.kind === "github" && tracker.issueRepo === undefined;
}

function orderUnder(asked: AskedMark): string | null {
  try {
    if (!sharesReading()) return null;
    const { facts, ticket, settled, askedAt } = readingUnder(asked, codeStamp(RALPH_HOME));
    if (facts === null && !settled) return null;
    const order: BacklogOrder = { ...ticket, do: facts === null ? "keep" : "use", askedAt };
    return JSON.stringify(order);
  } catch {
    // The mark is still good for the pull request lists, which are GitHub's whatever the tracker is.
    return null;
  }
}

export async function backlogMark(): Promise<BacklogMark | null> {
  const asked = await askMark().catch(() => null);
  return asked === null ? null : { mark: asked.mark, settled: asked.settled, order: orderUnder(asked) };
}

if (import.meta.main) console.log(JSON.stringify(await backlogMark()));
