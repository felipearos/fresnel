/**
 * Which tests a CI build runs: everything, or only what the change can reach.
 *
 * The suite is ~1,000 s of test time, most of it in suites that drive
 * `ralph.sh`, `bun` and `git` as real processes, and every build ran all of it
 * on the host the live loops share. A branch build now runs `vitest related`
 * on what it changed instead. The builds that gate main still run everything:
 * `main` itself and the merge queue's `mergify/merge-queue/*` branches, so
 * nothing lands on main that the full suite has not passed.
 *
 * Vitest's import graph is not the only way a test reaches a file, so the
 * selection widens or gives up wherever the graph is blind:
 *
 * - a file named as text by a test (`join(HERE, "adapter.ts")`, a source read
 *   to pin it) adds that test;
 * - a file named by a script (`ralph.sh` runs `bun loop/phase.ts`) or by a test
 *   helper (the ralph fixture copies the harness by name) runs everything:
 *   any test driving that script reaches it, and none imports it;
 * - anything but TypeScript, CSS and Markdown (shell, Python, JSON, the lockfile),
 *   the suite's own configuration, a prompt, and a deleted or renamed file
 *   run everything;
 * - the guards that read the whole tree as text always run.
 *
 * `.buildkite/test.sh` runs the CLI below; `ci/test-scope.test.ts` pins the
 * rules.
 */
import { spawnSync } from "node:child_process";
import { basename } from "node:path";

/** One changed path and its `git diff --name-status` letter (first letter only). */
export interface Change {
  path: string;
  status: "A" | "M" | "D" | "R" | "C" | "T" | "U" | "X";
}

export interface ScopeInput {
  branch: string;
  changes: Change[];
  /** Tracked files whose text names `path` (by its basename), excluding `path` itself. */
  namedBy: (path: string) => string[];
}

export type Scope = { mode: "full"; reason: string } | { mode: "affected"; related: string[] };

/** Suites that read the whole tree as text, so no import graph leads to them. Each takes about a second. */
export const ALWAYS_RUN = [
  "dashboard/read-only.test.ts",
  "plugins/plugin-boundary.test.ts",
  "test-support/test-mkdtemp.test.ts",
  "test-support/test-timeouts.test.ts",
  "tools/docs-sync.test.ts",
  "tools/name-guard.test.ts",
];

/** Branches whose build gates main. */
const GATES_MAIN = /^(main|mergify\/merge-queue\/.+)$/;

/** Written by the loops straight to main; no test reads them. */
const IGNORED = /^(journal|learnings)\//;

/** The suite's own configuration and setup: a change here can change any test. */
const SUITE_SETUP = /^(vitest\.config\.ts|package\.json|bun\.lock|tsconfig(\..+)?\.json|test-support\/.*)$/;

/** Markdown the harness reads at run time, not documentation. */
const RUNTIME_MARKDOWN = /^(prompts\/|\.ralph\/)/;

/** A file that runs other files by name: anything it names is reached outside the import graph. */
const RUNS_BY_NAME = /(\.(sh|py)$|^test-support\/)/;

/** Files Vitest's import graph follows: TypeScript, and the stylesheets the shell imports. */
const inGraph = (path: string): boolean => /\.(ts|tsx|css)$/.test(path);

export function testScope({ branch, changes, namedBy }: ScopeInput): Scope {
  if (GATES_MAIN.test(branch)) return { mode: "full", reason: `${branch} gates main` };

  const related: string[] = [];
  const add = (path: string): void => {
    if (!related.includes(path)) related.push(path);
  };

  for (const { path, status } of changes) {
    if (IGNORED.test(path)) continue;
    if (status === "D" || status === "R") return { mode: "full", reason: `${path} was ${status === "D" ? "deleted" : "renamed"}` };
    if (SUITE_SETUP.test(path)) return { mode: "full", reason: `${path} configures the suite` };
    const markdown = path.endsWith(".md");
    if (markdown && RUNTIME_MARKDOWN.test(path)) return { mode: "full", reason: `${path} is read at run time` };
    if (!markdown && !inGraph(path)) return { mode: "full", reason: `${path} is not TypeScript, CSS or Markdown` };

    const namers = namedBy(path);
    const runner = namers.find((namer) => RUNS_BY_NAME.test(namer));
    if (runner) return { mode: "full", reason: `${path} is named by ${runner}` };

    if (inGraph(path)) add(path);
    for (const namer of namers) if (namer.endsWith(".test.ts")) add(namer);
  }

  for (const guard of ALWAYS_RUN) add(guard);
  return { mode: "affected", related };
}

const git = (...args: string[]): string => {
  const out = spawnSync("git", args, { encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr.trim()}`);
  return out.stdout;
};

/** `git diff --name-status` between `base` and HEAD, renames kept as R. */
export function changesSince(base: string): Change[] {
  return git("diff", "--name-status", "--find-renames", `${base}...HEAD`)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, ...paths] = line.split("\t");
      return { status: status![0] as Change["status"], path: paths[paths.length - 1]! };
    });
}

/** Tracked files whose text names `path`'s basename, other than `path` itself. */
export function namedByInTree(path: string): string[] {
  const out = spawnSync("git", ["grep", "-l", "-F", "-e", basename(path), "--", ".", ":!journal", ":!learnings"], {
    encoding: "utf8",
  });
  // git grep exits 1 when nothing matches.
  if (out.status !== 0 && out.status !== 1) throw new Error(`git grep ${basename(path)}: ${out.stderr.trim()}`);
  return out.stdout.split("\n").filter((file) => file && file !== path);
}

/**
 * `bun ci/test-scope.ts <base>`: prints `full` and the reason, or `affected`
 * and one path per line to hand to `vitest related`.
 */
if (import.meta.main) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: bun ci/test-scope.ts <base-commit>");
    process.exit(2);
  }
  const scope = testScope({
    branch: process.env.BUILDKITE_BRANCH ?? git("rev-parse", "--abbrev-ref", "HEAD").trim(),
    changes: changesSince(base),
    namedBy: namedByInTree,
  });
  console.log(scope.mode === "full" ? `full\n${scope.reason}` : ["affected", ...scope.related].join("\n"));
}
