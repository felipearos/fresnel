/**
 * Does ANOTHER loop hold this ticket right now? (#281)
 *
 * Resume work puts a stopped loop back on the ticket it was on. In the
 * meantime another loop may have taken that ticket, and resuming onto it would
 * put two loops on one branch of work. The supervisor asks this module first:
 *
 *   bun claims/resume-holder.ts <ticket>     (needs RALPH_LOOP_NAME)
 *
 * prints one line, `held\t<loop>\t<why>` or `free`, and exits 0. Any read that
 * fails exits 1 with nothing on stdout: the caller treats that as "unknown" and
 * falls back to its existing behaviour (house rule 1), so a flaky tracker or gh
 * never strands a loop.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  leasePathFromGit,
  leaseStatus,
  readLeaseStore,
  type LeaseClock,
  type LeaseStore,
} from "./claim-lease";
import { loopRoster } from "../frontier/next-tasks";
import { ticketMark } from "../frontier/relations";
import { RALPH_HOME, projectRoot } from "../loop/paths";
import { issuesElsewhere, loadProjectConfig } from "../loop/project-config";
import { ghProblem, ghSync } from "../tracker/command";

export interface OpenPr {
  number: number;
  headRefName: string;
  body: string;
}

export interface ResumeHolderInput {
  ticket: number;
  /** This loop, lowercase. */
  loop: string;
  roster: readonly string[];
  /** The issue's labels. */
  labels: readonly string[];
  leases: LeaseStore;
  clock: LeaseClock;
  /** Open PRs, read only when the labels name no holder. */
  prs: () => readonly OpenPr[];
  /** The repository whose GitHub issues the tickets are, when it is not this one (`issuesElsewhere`, #924). */
  elsewhere?: string | null;
}

export interface ResumeHolder {
  loop: string;
  why: string;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The loop that stamped a PR body. The same shape as `provenance()` in
 * `frontier/frontier-gate.ts`, but over the roster passed in, so the check
 * stays pure and its tests need no project config.
 */
const stampOf = (body: string, roster: readonly string[]): string | null => {
  if (roster.length === 0) return null;
  const stamp = new RegExp(`🤖 (${roster.map(escapeRegExp).join("|")}) loop`, "i");
  return stamp.exec(body)?.[1]?.toLowerCase() ?? null;
};

/** A PR body that closes `ticket` (`Closes #42`), outside code spans. */
const closes = (body: string, ticket: number, elsewhere: string | null): boolean =>
  new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+${ticketMark(elsewhere)}${ticket}\\b`, "i")
    .test(body.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, ""));

/**
 * The other loop holding `ticket`, or null. Labels are read before PRs, and a
 * holder they name settles it without the PR read, so a failed `gh` call
 * cannot throw away a hold the labels already proved.
 *
 * Another loop's `-wip` holds the ticket exactly as it does in the frontier's
 * `isClaimed` (`frontier/next-tasks.ts`): unless the lease under its number has
 * expired. No lease at all is still a claim — the holder may keep its store in
 * another checkout — and an expired one is what the frontier reclaims.
 */
export function resumeHolder(input: ResumeHolderInput): ResumeHolder | null {
  const self = input.loop.toLowerCase();
  const others = input.roster.map((name) => name.toLowerCase()).filter((name) => name !== self);
  const labels = new Set(input.labels.map((label) => label.toLowerCase()));
  const lease = input.leases.leases[String(input.ticket)];
  const expired = lease !== undefined && leaseStatus(lease, input.clock) === "expired";

  if (!expired) {
    for (const other of others) {
      if (!labels.has(`${other}-wip`)) continue;
      const why = lease === undefined ? "with no lease on this host" : "with a live lease";
      return { loop: other, why: `#${input.ticket} carries ${other}-wip ${why}` };
    }
  }

  for (const pr of input.prs()) {
    const owner = stampOf(pr.body, input.roster);
    if (!owner || owner === self || !others.includes(owner)) continue;
    const head = pr.headRefName.toLowerCase();
    const branch = `${owner}/${input.ticket}`;
    if (head === branch || head.startsWith(`${branch}-`) || closes(pr.body, input.ticket, input.elsewhere ?? null)) {
      return { loop: owner, why: `${owner}'s PR #${pr.number} is open on #${input.ticket}` };
    }
  }
  return null;
}

/** The CLI's reads, injectable so `main` can be tested without processes. */
export interface ResumeHolderDeps {
  env: NodeJS.ProcessEnv;
  roster: () => readonly string[];
  labels: (ticket: number) => readonly string[];
  leases: () => LeaseStore;
  prs: () => readonly OpenPr[];
  elsewhere?: () => string | null;
  now: () => number;
  out: (line: string) => void;
  err: (line: string) => void;
}

// A read that has not answered in 10s will not; the caller falls back. Two
// reads run in turn, inside the supervisor's own bound of twice its probe
// timeout, so both fit with room for bun to start.
const SPAWN_TIMEOUT_MS = 10_000;

const parsed = (what: string, stdout: string): unknown => {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`${what}: unparseable JSON`);
  }
};

const runJson = (what: string, command: string, args: string[]): unknown => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${what} exited ${result.status ?? result.signal}: ${(result.stderr ?? "").trim()}`);
  }
  return parsed(what, result.stdout);
};

export function parseLabels(value: unknown): string[] {
  const labels = (value as { labels?: unknown } | null)?.labels;
  if (!Array.isArray(labels) || !labels.every((label) => typeof label === "string")) {
    throw new Error("tracker.ts view: no labels array");
  }
  return labels;
}

export function parsePrs(value: unknown): OpenPr[] {
  if (!Array.isArray(value)) throw new Error("gh pr list: not an array");
  return value.map((pr) => {
    const { number, headRefName, body } = (pr ?? {}) as Record<string, unknown>;
    if (typeof number !== "number" || typeof headRefName !== "string") {
      throw new Error("gh pr list: malformed pull request");
    }
    return { number, headRefName, body: typeof body === "string" ? body : "" };
  });
}

export function defaultDeps(): ResumeHolderDeps {
  return {
    env: process.env,
    roster: loopRoster,
    labels: (ticket) =>
      parseLabels(runJson("tracker.ts view", process.execPath, [join(RALPH_HOME, "tracker/tracker.ts"), "view", String(ticket), "--json"])),
    leases: () => readLeaseStore(leasePathFromGit()),
    prs: () => {
      const args = ["pr", "list", "--state", "open", "--limit", "200", "--json", "number,headRefName,body"];
      const run = ghSync(args, { timeoutMs: SPAWN_TIMEOUT_MS });
      if (run.outcome !== "ok") throw new Error(ghProblem(args.slice(0, 2), run));
      return parsePrs(parsed("gh pr list", run.stdout));
    },
    elsewhere: () => issuesElsewhere(loadProjectConfig(projectRoot())),
    now: () => Date.now(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
}

export function main(argv: readonly string[], deps: ResumeHolderDeps = defaultDeps()): number {
  try {
    if (argv.length !== 1 || !/^[1-9]\d*$/.test(argv[0] ?? "")) {
      throw new Error("usage: resume-holder.ts <ticket>");
    }
    const loop = deps.env.RALPH_LOOP_NAME?.trim().toLowerCase();
    if (!loop) throw new Error("RALPH_LOOP_NAME is not set");
    const ticket = Number(argv[0]);
    const holder = resumeHolder({
      ticket,
      loop,
      roster: deps.roster(),
      labels: deps.labels(ticket),
      leases: deps.leases(),
      clock: { nowMs: deps.now() },
      prs: deps.prs,
      elsewhere: deps.elsewhere?.() ?? null,
    });
    deps.out(holder ? `held\t${holder.loop}\t${holder.why}` : "free");
    return 0;
  } catch (error) {
    deps.err(`resume-holder: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
