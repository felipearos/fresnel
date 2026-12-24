#!/usr/bin/env bun
/**
 * Projects with several repositories, by command (#914). Run in a checkout of
 * the project, any of its repositories or worktrees.
 *
 *   bun projects/projects.ts create [--name <name>] [--key <key>]
 *                                        give a project of one repository a file of its own
 *   bun projects/projects.ts rename <name>
 *   bun projects/projects.ts cap <n>|none   the most open pull requests of its loops
 *   bun projects/projects.ts tracker <block as JSON>|github   where a project of several repositories has its tickets
 *   bun projects/projects.ts add <path> [--key <key>] [--label <label>]
 *                                       [--home-key <key>] [--home-label <label>]
 *   bun projects/projects.ts remove <key>
 *   bun projects/projects.ts add-loop <name> [--role <role>]   put a loop on the roster its repositories share
 *   bun projects/projects.ts remove-loop <name>
 *   bun projects/projects.ts route <ticket> <key>   label an open ticket for one repository, and for no other
 *
 * Each of those takes `--dry-run`, which says what it would do and writes
 * nothing, and `--json`. Refused, it writes nothing and says all that is in the
 * way (`projects/project-store.ts`). Interrupted, it is run again.
 *
 *   bun projects/projects.ts show        the project of the checkout it is run in, as JSON
 *   bun projects/projects.ts state-dir   the directory its repositories share state in
 *                                        (claims, sleep), for the scripts that are not TypeScript
 *   bun projects/projects.ts sibling-key  this repository's key, or nothing in the home repository
 *                                        or a project of one: what tells its supervisors' units apart
 *
 * Exit 0 with the answer or once done, 1 when refused or when the checkout
 * belongs to a project that cannot be read (the reason on stderr), 2 on a usage
 * error.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { projectRoot } from "../loop/paths";
import { projectProblem } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { DEFAULT_ROLE, isRole } from "../roles/roles";
import { gitCommonDir, membershipOf, sharedStateDir } from "./project-file";
import type { Plan } from "./project-store";

function show(root: string): number {
  const problem = projectProblem(root);
  if (problem !== null) {
    console.error(`projects: ${problem}`);
    return 1;
  }
  const membership = membershipOf(root);
  const answer =
    membership.kind === "member"
      ? { id: membership.project.id, name: membership.project.name, repo: membership.repo.key, home: membership.project.home, repos: membership.project.repos, maxOpenPullRequests: membership.project.maxOpenPullRequests ?? null }
      : { id: currentProjectId(root), name: null, repo: null, home: null, repos: [], maxOpenPullRequests: null };
  console.log(JSON.stringify(answer, null, 2));
  return 0;
}

function stateDir(root: string): number {
  const common = gitCommonDir(root);
  if (common === null) {
    console.error(`projects: ${root} is not a git checkout`);
    return 1;
  }
  console.log(sharedStateDir(common));
  return 0;
}

function siblingKey(root: string): number {
  const membership = membershipOf(root);
  if (membership.kind === "unreadable") {
    console.error(`projects: ${membership.reason}`);
    return 1;
  }
  if (membership.kind === "member" && membership.repo.key !== membership.project.home) console.log(membership.repo.key);
  return 0;
}

const READS: Record<string, (root: string) => number> = { show, "state-dir": stateDir, "sibling-key": siblingKey };

const USAGE = `usage: bun projects/projects.ts show | state-dir | sibling-key
       bun projects/projects.ts create [--name <name>] [--key <key>] | rename <name> | cap <n>|none
                              | tracker <block as JSON>|github
                              | add <path> [--key <key>] [--label <label>] [--home-key <key>] [--home-label <label>]
                              | remove <key> | add-loop <name> [--role <role>] | remove-loop <name>
                              | route <ticket> <key>   [--dry-run] [--json]`;

/** The options each verb takes beside `--dry-run` and `--json`, and how many values. */
const WRITES: Record<string, { values: number; options: string[] }> = {
  create: { values: 0, options: ["name", "key"] },
  rename: { values: 1, options: [] },
  cap: { values: 1, options: [] },
  tracker: { values: 1, options: [] },
  add: { values: 1, options: ["key", "label", "home-key", "home-label"] },
  remove: { values: 1, options: [] },
  "add-loop": { values: 1, options: ["role"] },
  "remove-loop": { values: 1, options: [] },
  route: { values: 2, options: [] },
};

async function write(verb: string, args: string[], root: string): Promise<number> {
  const { values: takes, options } = WRITES[verb]!;
  let parsed: { values: Record<string, string | boolean | undefined>; positionals: string[] };
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { "dry-run": { type: "boolean" }, json: { type: "boolean" }, ...Object.fromEntries(options.map((name) => [name, { type: "string" as const }])) },
    });
  } catch (error) {
    console.error(`projects: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const text = (name: string): string | undefined => values[name] as string | undefined;
  const cap = verb === "cap" ? (positionals[0] === "none" ? null : Number(positionals[0])) : null;
  // `12`, `#12` or the tracker's own `ACM-12`.
  const ticket = verb === "route" ? Number(/^(?:#|[A-Za-z][A-Za-z0-9]*-)?([1-9]\d*)$/.exec(positionals[0] ?? "")?.[1]) : 0;
  const role = text("role") ?? DEFAULT_ROLE;
  let tracker: unknown;
  try {
    tracker = verb !== "tracker" || positionals[0] === "github" ? { kind: "github" } : JSON.parse(positionals[0] ?? "");
  } catch {
    console.error(`projects: the tracker is not JSON\n${USAGE}`);
    return 2;
  }
  if (positionals.length !== takes || Number.isNaN(cap) || Number.isNaN(ticket) || !isRole(role)) {
    console.error(USAGE);
    return 2;
  }
  const dryRun = values["dry-run"] === true;
  const json = values.json === true;

  // Loaded here alone: the reads above are asked by every script at every start.
  const store = await import("./project-store");
  const world = store.realWorld();
  const plan = (): Plan | Promise<Plan> => {
    if (verb === "create") return store.planCreate(root, { name: text("name"), key: text("key") }, world);
    if (verb === "rename") return store.planRename(root, positionals[0]!, world);
    if (verb === "cap") return store.planCap(root, cap, world);
    if (verb === "tracker") return store.planTracker(root, tracker, world);
    if (verb === "remove") return store.planRemove(root, positionals[0]!, world);
    if (verb === "add-loop") return store.planAddLoop(root, positionals[0]!, role, world);
    if (verb === "remove-loop") return store.planRemoveLoop(root, positionals[0]!, world);
    if (verb === "route") return store.planRoute(root, ticket, positionals[1]!, world);
    return store.planAdd(root, resolve(positionals[0]!), { key: text("key"), label: text("label"), homeKey: text("home-key"), homeLabel: text("home-label") }, world);
  };

  const done: string[] = [];
  const answer = (made: Plan, refusals: string[]): number => {
    const steps = dryRun ? made.steps.map((step) => step.does) : done;
    if (json) {
      console.log(JSON.stringify({ ok: refusals.length === 0, dryRun, refusals, steps, notes: made.notes, project: made.project }, null, 2));
    } else {
      for (const step of steps) console.log(`${dryRun ? "would " : ""}${step}`);
      if (refusals.length === 0 && steps.length === 0) console.log("nothing to do");
      if (refusals.length === 0) for (const note of made.notes) console.log(`note: ${note}`);
      for (const refusal of refusals) console.error(`projects: ${refusal}`);
    }
    return refusals.length === 0 ? 0 : 1;
  };
  let made: Plan = { refusals: [], steps: [], notes: [], project: null };
  try {
    if (dryRun) {
      made = await plan();
      return answer(made, made.refusals);
    }
    return await store.withProjectLock(root, world.env, async () => {
      made = await plan();
      if (made.refusals.length === 0) await store.carryOut(made, (line) => done.push(line));
      return answer(made, made.refusals);
    });
  } catch (error) {
    const why = (error as Error).message;
    return answer(made, [done.length === 0 ? why : `${why}. What is listed above was done; run it again to finish`]);
  }
}

if (import.meta.main) {
  const [verb = "", ...args] = process.argv.slice(2);
  if (verb in WRITES) process.exitCode = await write(verb, args, projectRoot());
  else if (verb in READS && args.length === 0) process.exitCode = READS[verb]!(projectRoot());
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}
