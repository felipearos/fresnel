/**
 * Which tests a branch build runs: everything, or only what the change can reach.
 *
 * The suite is ~1,000 s of test time, most of it in suites that drive
 * `ralph.sh`, `bun` and `git` as real processes, and every build ran all of it
 * on the host the live loops share. A branch build now runs `vitest related`
 * on what it changed instead. The builds that gate main never come here:
 * `.buildkite/test.sh` runs the full suite on `main` and on the merge queue's
 * `mergify/merge-queue/*` branches before asking this module anything, so a
 * change to this file cannot narrow the gate that tests it.
 *
 * Vitest's import graph is not the only way a test reaches a file, so the
 * selection widens, or gives up, wherever the graph is blind. For each changed
 * module it walks up the modules that import it, and the TypeScript that names
 * it as text (a `spawnSync("bun", [join(HERE, "probe.ts")])`), and for every
 * module on that walk:
 *
 * - a script (`ralph.sh` runs `bun loop/loop-state.ts`) or a test helper (the
 *   ralph fixture copies the harness by name, and `tracker/` whole) that names
 *   it, or its directory, runs everything: the suites that drive those reach
 *   it without importing it;
 * - a test that names it as text (`join(HERE, "adapter.ts")`) is added.
 *
 * Documentation and the shell's stylesheets add only the tests that name them.
 * A script or a prompt of the harness runs every suite a script can reach.
 * Anything else that is not TypeScript (JSON, the lockfile, CI's own scripts),
 * the suite's own configuration, this selector, Markdown the harness reads at
 * run time, and a deleted or renamed file run everything. A change under
 * `dashboard/ui/` adds the suites that build the shell with Vite, one to what the
 * demo is built of adds the phone suite, and one to a screen the phone suite
 * declares adds the suite that walks them all. A module the demo bundles from
 * outside those folders adds all the demo's browser suites. A name in a
 * TypeScript comment is not a reference.
 *
 * "Everything" because a script reaches the change leaves out one group: the
 * suites that open the built demo in a browser, which are two thirds of the
 * suite's time. They drive no script; all they see is what Vite bundles, so
 * they run when a changed file is among the demo's own imports (`demoInputs`)
 * and are left to the merge queue's full run when none is.
 * The guards that read the whole tree as text always run.
 *
 * `ci/test-scope.test.ts` pins the rules.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import ts from "typescript";

/** One changed path and its `git diff --name-status` letter (first letter only). */
export interface Change {
  path: string;
  status: "A" | "M" | "D" | "R" | "C" | "T" | "U" | "X";
}

export interface ScopeInput {
  changes: Change[];
  /** Tracked files whose text names `path`, by basename or as a quoted directory, excluding `path` itself. */
  namedBy: (path: string) => string[];
  /** Tracked TypeScript files that import `path`. */
  importers: (path: string) => string[];
  /** Is `path` part of what the demo is built of, or of the suites that drive it in a browser? */
  inDemo: (path: string) => boolean;
}

/** `most` is everything but `skip`: the demo's browser suites, when the change cannot reach the demo. */
export type Scope = { mode: "full"; reason: string } | { mode: "most"; reason: string; skip: string[] } | { mode: "affected"; related: string[] };

/**
 * Suites that read files they do not import: the whole tree as text, or a
 * graph walked by hand. No import graph leads to them, and each takes a
 * second or, for the dashboard's guard, a few.
 */
export const ALWAYS_RUN = [
  "dashboard/card-link-guard.test.ts",
  "dashboard/demo/browser-safe.test.ts",
  "dashboard/field-error-guard.test.ts",
  "dashboard/guide-model.test.ts",
  "dashboard/read-only.test.ts",
  "dashboard/ui/screen-title.test.ts",
  "plugins/plugin-boundary.test.ts",
  "test-support/subprocess-suite-guard.test.ts",
  "test-support/test-mkdtemp.test.ts",
  "test-support/test-ralph-env.test.ts",
  "test-support/test-timeouts.test.ts",
  "tools/docs-sync.test.ts",
  "tools/name-guard.test.ts",
];

/**
 * The suites that build the shell with Vite and Tailwind: a UI change can break
 * the build and no import shows it. The demo's click-through (#106) builds it
 * too and walks every page, so a page that errors in the demo fails the branch,
 * and the phone suite (#863) measures every page at phone width, one file per
 * screen: they are read from their folder, so a new one is not forgotten here.
 */
export const SHELL_BUILD: readonly string[] = ["dashboard/demo/build.test.ts", "dashboard/demo/click-through.e2e.test.ts", "dashboard/demo/click-through-walk.e2e.test.ts", ...phoneSuites(), "dashboard/remote/vercel-config.test.ts"];

/** The suites that see the harness only through the built demo, in a browser. */
export const DEMO_BROWSER: readonly string[] = ["dashboard/demo/click-through.e2e.test.ts", "dashboard/demo/click-through-walk.e2e.test.ts", ...phoneSuites()];

/** What a screen declares for the phone suite. `phone/screens.ts` finds these by listing the folder, which no import shows. */
const PHONE_SCREEN = /^dashboard\/demo\/phone\/.*\.screen\.ts$/;
/** What the demo answers its pages with. The phone suite only sees it built, so no import shows that either. */
const DEMO_SOURCE = /^dashboard\/demo\/[^/]+\.tsx?$/;
const PHONE_PAGES_SUITE = "dashboard/demo/phone/pages.e2e.test.ts";

/** The phone suite's files, by repo path. */
function phoneSuites(): string[] {
  const folder = "dashboard/demo/phone";
  return readdirSync(join(import.meta.dirname, "..", folder))
    .filter((file) => file.endsWith(".test.ts"))
    .sort()
    .map((file) => `${folder}/${file}`);
}

/** Written by the loops straight to main; no test reads them. */
const IGNORED = /^(journal|learnings)\//;

/** The suite's own configuration and setup, and this selector: a change here can change any test. */
const SUITE_SETUP = /^(vitest\.config\.ts|package\.json|bun\.lock|tsconfig(\..+)?\.json|test-support\/.*|ci\/test-scope\.ts|\.buildkite\/.*)$/;

/** Markdown the harness and its fixtures read at run time, not documentation. */
const RUNTIME_MARKDOWN = /(^|\/)\.ralph\/|^(prompts|examples|fixtures)\/|^\.claude\//;

/** A file that runs other files by name: anything it names is reached outside the import graph. */
const RUNS_BY_NAME = /(\.(sh|py)$|^test-support\/(?!.*\.test\.ts$))/;

/** The harness's scripts and prompts: every suite that drives it may see a change, and Vite bundles neither. */
const HARNESS_ONLY = /^(?!\.buildkite\/|ci\/|test-support\/|dashboard\/)[^.].*\.(sh|py)$|^prompts\/[^/]+\.md$/;

const isModule = (path: string): boolean => /\.(ts|tsx)$/.test(path);
const isTest = (path: string): boolean => path.endsWith(".test.ts");

export function testScope({ changes, namedBy, importers, inDemo }: ScopeInput): Scope {
  const related: string[] = [];
  // Why every suite a script can reach has to run. The other changes are still
  // read: one of them may configure the suite.
  let reached: string | null = null;
  const add = (path: string): void => {
    if (!related.includes(path)) related.push(path);
  };

  change: for (const { path, status } of changes) {
    if (IGNORED.test(path)) continue;
    if (status === "D" || status === "R") return { mode: "full", reason: `${path} was ${status === "D" ? "deleted" : "renamed"}` };
    if (SUITE_SETUP.test(path)) return { mode: "full", reason: `${path} configures the suite` };
    // Read or run by the harness as a process, which no page of the demo is.
    if (HARNESS_ONLY.test(path)) {
      reached ??= `${path} is run or read by the harness`;
      continue;
    }
    const markdown = path.endsWith(".md");
    if (markdown && RUNTIME_MARKDOWN.test(path)) return { mode: "full", reason: `${path} is read at run time` };
    const shellCss = /^dashboard\/ui\/.*\.css$/.test(path);
    if (!markdown && !shellCss && !isModule(path)) return { mode: "full", reason: `${path} is not TypeScript or Markdown` };
    if (path.startsWith("dashboard/ui/")) SHELL_BUILD.forEach(add);
    if (PHONE_SCREEN.test(path)) add(PHONE_PAGES_SUITE);
    if (DEMO_SOURCE.test(path) && !isTest(path)) phoneSuites().forEach(add);
    // Bundled into the demo from outside its folders (`dashboard/aggregate.ts`):
    // the browser suites open the build, so no import leads from it to them.
    if (!DEMO_FOLDERS.test(path) && !isTest(path) && inDemo(path)) DEMO_BROWSER.forEach(add);

    // A test file is reached by running it, and nothing imports it.
    if (isTest(path)) {
      add(path);
      continue;
    }

    // Documentation and the shell's stylesheets reach no module: only the
    // tests that read them, unless a script or helper does.
    if (markdown || shellCss) {
      for (const namer of namedBy(path)) {
        if (RUNS_BY_NAME.test(namer)) {
          reached ??= `${path} is read by ${namer}`;
          continue change;
        }
        if (isTest(namer)) add(namer);
      }
      continue;
    }

    // Walk up from the changed file: what imports it, and what names it.
    const seen = new Set<string>([path]);
    const queue = [path];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (isModule(current)) add(current);
      const reach = (next: string): void => {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      };
      for (const namer of namedBy(current)) {
        if (RUNS_BY_NAME.test(namer)) {
          const via = current === path ? "" : ` (through ${current})`;
          reached ??= `${path} is reached by ${namer}${via}`;
          continue change;
        }
        if (isTest(namer)) add(namer);
        else if (isModule(namer)) reach(namer);
      }
      // A test that imports it runs through vitest's own graph; nothing runs a test by name.
      if (isModule(current)) {
        for (const importer of importers(current)) {
          if (isTest(importer)) add(importer);
          else reach(importer);
        }
      }
    }
  }

  if (reached !== null) {
    if (changes.some(({ path }) => inDemo(path))) return { mode: "full", reason: reached };
    return { mode: "most", reason: reached, skip: [...DEMO_BROWSER] };
  }

  ALWAYS_RUN.forEach(add);
  return { mode: "affected", related };
}

const git = (...args: string[]): string => {
  const out = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr.trim()}`);
  return out.stdout;
};

/** The files git has not been told about yet and does not ignore. */
const untracked = (): string[] => git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);

/**
 * `git diff --name-status` between `base` and HEAD, renames kept as R. With
 * `worktree`, up to the files as they are now: a gate runs before the commit,
 * so uncommitted edits count, and a file git does not know yet is an added one.
 */
export function changesSince(base: string, worktree = false): Change[] {
  const range = worktree ? git("merge-base", base, "HEAD").trim() : `${base}...HEAD`;
  const changes = git("diff", "--name-status", "--find-renames", range)
    .split("\n")
    .filter(Boolean)
    .map((line): Change => {
      const [status, ...paths] = line.split("\t");
      return { status: status![0] as Change["status"], path: paths[paths.length - 1]! };
    });
  return worktree ? [...changes, ...untracked().map((path): Change => ({ path, status: "A" }))] : changes;
}

/** Tracked files (journal and learnings aside) whose text contains any of `needles`; with `worktree`, untracked ones too. */
function grepTree(needles: string[], worktree: boolean): string[] {
  const out = spawnSync("git", ["grep", "-l", "-F", ...(worktree ? ["--untracked"] : []), ...needles.flatMap((n) => ["-e", n]), "--", ".", ":!journal", ":!learnings"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // git grep exits 1 when nothing matches.
  if (out.status !== 0 && out.status !== 1) throw new Error(`git grep ${needles.join(" ")}: ${out.stderr.trim()}`);
  return out.stdout.split("\n").filter(Boolean);
}

/** `source` without its comments, roughly: block comments, and line comments that start a line or follow code. */
const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** `code` without the lines that make a directory. */
export const withoutMkdir = (code: string): string =>
  code
    .split("\n")
    .filter((line) => !line.includes("mkdirSync("))
    .join("\n");

/**
 * Does `code` name the file at `path`, by its basename or with folders in
 * front? Not when the basename is only the end of a longer one (`config.ts` in
 * `project-config.ts`), and not when the folders written in front belong to
 * another file: the ralph fixture's `loop/controls.ts` is not
 * `dashboard/demo/controls.ts`, and taking it for that one sent every change
 * to what the demo imports to the full suite.
 *
 * Folders that cannot be read off the text (`${dir}/controls.ts`, a bare
 * `"controls.ts"` handed to `join`) still count: a doubt runs more tests. A
 * shell pattern (`*controls.ts`) counts too, unless the same text spells out
 * the other file it stands for.
 */
export function namesFile(code: string, path: string): boolean {
  const name = basename(path);
  let pattern = false;
  let another = false;
  for (let at = code.indexOf(name); at !== -1; at = code.indexOf(name, at + 1)) {
    const before = at === 0 ? "" : code[at - 1]!;
    if (/[\w.-]/.test(before)) continue;
    if (before === "*") {
      pattern = true;
      continue;
    }
    // The folders as written, without the `./` and `../` that lead to them.
    const folders = /[\w./@-]*$/.exec(code.slice(Math.max(0, at - 200), at))![0].replace(/^(\.{1,2}\/)+/, "");
    if (folders === "" || folders.startsWith("/") || `/${path}`.endsWith(`/${folders}${name}`)) return true;
    // This path in full behind a root of its own (`$RALPH_HOME/frontier/next.ts`).
    if (path !== name && `/${folders}${name}`.endsWith(`/${path}`)) return true;
    another = true;
  }
  return pattern && !another;
}

/**
 * Files whose code names `path`, by how each kind of file names what it runs:
 *
 * - a script (`.sh`, `.py`) by repo path (`"${RALPH_HOME}/loop/loop-state.ts"`),
 *   or by basename from its own directory;
 * - a test helper by basename, or by a quoted directory it copies whole
 *   (`cpSync(join(HARNESS, 'tracker'), ...)`);
 * - TypeScript by basename (`join(HERE, "adapter.ts")`), outside comments: a
 *   module that mentions `README.md` in a comment does not read it.
 *
 * A line of a helper that makes directories names them without reading them:
 * the ralph fixture makes `loop/`, `dashboard/` and most others before it
 * copies single files in, and counting those lines sent nearly every change to
 * the full suite.
 */
export function namedByInTree(path: string, worktree = false): string[] {
  const name = basename(path);
  const dirs: string[] = [];
  for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) dirs.push(`'${dir}'`, `"${dir}"`);
  return grepTree([name, ...dirs], worktree).filter((file) => {
    if (file === path) return false;
    const text = readFileSync(file, "utf8");
    if (/\.(sh|py)$/.test(file)) return text.includes(path) || (dirname(file) === dirname(path) && text.includes(name));
    const code = isModule(file) ? withoutComments(text) : text;
    if (file.startsWith("test-support/") && !isTest(file)) {
      const reads = withoutMkdir(code);
      return namesFile(code, path) || dirs.some((dir) => reads.includes(dir));
    }
    return namesFile(code, path);
  });
}

/**
 * The repo's relative imports and re-exports, over every tracked TypeScript file, read both ways; with `worktree`,
 * untracked ones too.
 */
export function importGraph(worktree = false): { importers: (path: string) => string[]; imports: (path: string) => string[]; files: string[] } {
  const reverse = new Map<string, string[]>();
  const forward = new Map<string, string[]>();
  // A tracked file deleted but not committed is still listed, and cannot be read.
  const files = git("ls-files", ...(worktree ? ["--cached", "--others", "--exclude-standard"] : []), "*.ts", "*.tsx")
    .split("\n")
    .filter((file) => file !== "" && (!worktree || existsSync(file)));
  const resolve = (from: string, spec: string): string | null => {
    if (!spec.startsWith(".")) return null;
    const base = normalize(join(dirname(from), spec));
    const stem = base.replace(/\.(js|ts|tsx)$/, "");
    for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
      if (/\.(ts|tsx)$/.test(candidate) && existsSync(candidate)) return candidate;
    }
    return null;
  };
  for (const file of files) {
    for (const { fileName } of ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles) {
      const target = resolve(file, fileName);
      if (!target) continue;
      reverse.set(target, [...(reverse.get(target) ?? []), file]);
      forward.set(file, [...(forward.get(file) ?? []), target]);
    }
  }
  return { importers: (path) => reverse.get(path) ?? [], imports: (path) => forward.get(path) ?? [], files };
}

/** The shell and the demo, whole: their imports of each other by alias (`@/`) and their stylesheets need no following. */
const DEMO_FOLDERS = /^dashboard\/(ui|demo)\//;

/**
 * Whether a file is in what the demo is built of: anything in its two folders,
 * and whatever those import, however far down. The demo's other unit tests are
 * no way in: a test of `demo/` that imports the supervisor puts nothing of it
 * in the bundle.
 */
export function demoInputs(files: readonly string[], imports: (path: string) => string[]): (path: string) => boolean {
  const seen = new Set(files.filter((file) => DEMO_FOLDERS.test(file) && (!isTest(file) || DEMO_BROWSER.includes(file))));
  for (const path of seen) for (const next of imports(path)) seen.add(next);
  return (path) => DEMO_FOLDERS.test(path) || seen.has(path);
}

/**
 * `bun ci/test-scope.ts [--worktree] <base>`: prints `full` and the reason; `most`, the
 * reason and one `--exclude=<suite>` per line for vitest; or `affected` and one path per
 * line to hand to `vitest related`. `--worktree` counts what is not committed
 * yet (`ci/test-changed.sh`).
 */
if (import.meta.main) {
  const args = process.argv.slice(2);
  const worktree = args[0] === "--worktree";
  const base = args[worktree ? 1 : 0];
  if (!base) {
    console.error("usage: bun ci/test-scope.ts [--worktree] <base-commit>");
    process.exit(2);
  }
  const { importers, imports, files } = importGraph(worktree);
  const scope = testScope({
    changes: changesSince(base, worktree),
    namedBy: (path) => namedByInTree(path, worktree),
    importers,
    inDemo: demoInputs(files, imports),
  });
  if (scope.mode === "affected") console.log(["affected", ...scope.related].join("\n"));
  else console.log([scope.mode, scope.reason, ...(scope.mode === "most" ? scope.skip.map((suite) => `--exclude=${suite}`) : [])].join("\n"));
}
