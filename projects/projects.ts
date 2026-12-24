#!/usr/bin/env bun
/**
 * Projects with several repositories, by command (#914). Read-only for now:
 * nothing creates one yet (#923).
 *
 *   bun projects/projects.ts show     the project of the checkout it is run in, as JSON
 *
 * Exit 0 with the answer, 1 when the checkout belongs to a project that cannot
 * be read (the reason on stderr), 2 on a usage error.
 */
import { projectRoot } from "../loop/paths";
import { projectProblem } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { membershipOf } from "./project-file";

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

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === "show") {
    process.exitCode = show(projectRoot());
  } else {
    console.error("usage: bun projects/projects.ts show");
    process.exitCode = 2;
  }
}
