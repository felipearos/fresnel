#!/usr/bin/env bun
/**
 * Projects with several repositories, by command (#914). Read-only for now:
 * nothing creates one yet (#923).
 *
 *   bun projects/projects.ts show        the project of the checkout it is run in, as JSON
 *   bun projects/projects.ts state-dir   the directory its repositories share state in
 *                                        (claims, sleep), for the scripts that are not TypeScript
 *   bun projects/projects.ts sibling-key  this repository's key, or nothing in the home repository
 *                                        or a project of one: what tells its supervisors' units apart
 *
 * Exit 0 with the answer, 1 when the checkout belongs to a project that cannot
 * be read (the reason on stderr), 2 on a usage error.
 */
import { projectRoot } from "../loop/paths";
import { projectProblem } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { gitCommonDir, membershipOf, sharedStateDir } from "./project-file";

function show(root: string): number {
  const problem = projectProblem(root);
  if (problem !== null) {
    console.error(`projects: ${problem}`);
    return 1;
  }
  const membership = membershipOf(root);
  const answer =
    membership.kind === "member"
      ? { id: membership.project.id, name: membership.project.name, repo: membership.repo.key, home: membership.project.home, repos: membership.project.repos }
      : { id: currentProjectId(root), name: null, repo: null, home: null, repos: [] };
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

const COMMANDS: Record<string, (root: string) => number> = { show, "state-dir": stateDir, "sibling-key": siblingKey };

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const command = argv.length === 1 ? COMMANDS[argv[0]!] : undefined;
  if (command === undefined) {
    console.error("usage: bun projects/projects.ts show | state-dir | sibling-key");
    process.exitCode = 2;
  } else {
    process.exitCode = command(projectRoot());
  }
}
