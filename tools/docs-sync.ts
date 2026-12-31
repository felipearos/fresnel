/**
 * Keeps the docs in step with the code.
 *
 * Two jobs, one module:
 *
 * - `bun docs-sync.ts hook` is this repository's Claude Code Stop hook
 *   (`.claude/settings.json`). When a session ends a turn with code changed
 *   since `origin/main` and the doc that describes that code untouched, it
 *   blocks the stop ONCE with a list of what to check, so the session either
 *   updates the doc or says why none is needed. The same set of reminders is
 *   never raised twice: the hook records what it last said in the worktree's
 *   git dir.
 * - `brokenLinks()` finds relative Markdown links that point at nothing;
 *   `tools/docs-sync.test.ts` runs it over the repository's docs, so a moved or
 *   renamed file fails CI instead of leaving a dead link.
 * - `staleCommandPaths()` does the same for commands: a `~/ralph/<file>` or
 *   `$RALPH_HOME/<file>` a doc tells you to run must exist. Commands live in
 *   code spans and blocks that `brokenLinks()` skips, so moving the root's files
 *   into folders (#121) left 110 of them pointing at nothing, the README's
 *   setup steps among them.
 *
 * The hook is for interactive sessions. It stays silent in a loop
 * (`RALPH_LOOP_NAME` is set by `ralph.sh`) and in a session that runs with
 * permissions bypassed (the dashboard's Fix chat), because a blocked stop
 * there spends an unattended turn nobody asked for. Every failure — no git,
 * no `origin/main`, unreadable input — exits 0 with nothing said: a docs
 * reminder must never stop work (house rule 1).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export type Area = { name: string; code: readonly string[]; docs: readonly string[] };

/**
 * Which doc describes which code. Every area is checked, so a path that two of
 * them cover raises both reminders. An entry of `code` that ends in `/` is a
 * folder and covers everything under it; any other entry is one exact path from
 * the root. They are plain paths, not patterns, so the test can hold each one
 * against the checkout: the patterns here before kept naming the root's files
 * after they had moved into folders, and raised nothing (#1249).
 */
export const AREAS: readonly Area[] = [
  {
    // Not the whole folder: a dashboard module is described by its own header,
    // and asking for the README on every change had each one written twice
    // (#1246). These hold what an operator or several modules rely on, which
    // the README describes. `reconcile.ts` and `remote/bridge.ts` read settings
    // too, but are left out: most of what changes in them is not a setting.
    name: "the dashboard's routes, configuration or hosted setup",
    code: [
      "dashboard/route-table.ts",
      "dashboard/config.ts",
      "dashboard/remote/schema.sql",
      "dashboard/remote/roles.sql",
      "dashboard/remote/intake.sql",
      "dashboard/remote/migrations/",
      "dashboard/remote/systemd/",
      "dashboard/remote/install-units.sh",
      "dashboard/remote/build-static.ts",
      "api/index.ts",
      "vercel.json",
    ],
    docs: ["dashboard/README.md"],
  },
  { name: "the lineup editor", code: ["lineup/"], docs: ["lineup/README.md"] },
  {
    name: "the README cards' data or look",
    code: ["docs/images/data.json", "docs/images/render.ts"],
    docs: ["docs/images/numbers.png", "docs/images/crew.png", "docs/images/coders.png", "docs/images/hours.png"],
  },
  {
    name: "a role",
    code: ["roles/", "prompts/", "ci-doctor/", "pr-medic/", "sentinel/", "verifier/", "clerk/", "triage/", "reviewer/"],
    docs: ["docs/operations.md", "docs/adding-an-agent.md"],
  },
  {
    name: "project setup",
    code: ["loop/project-config.ts", "loop/preflight.ts", "start.sh", "examples/"],
    docs: ["docs/operations.md", "README.md"],
  },
  {
    name: "the supervisor",
    code: [
      "ralph.sh",
      "ralph-once.sh",
      "models/",
      "frontier/",
      "tracker/",
      "secrets/",
      "plugins/",
      "loop/controls.ts",
      "loop/reload.sh",
      "loop/harness-reload.ts",
      "usage/",
      "runners/claude-account.ts",
    ],
    docs: ["docs/operations.md"],
  },
];

/** Whether an entry of an area's `code` covers a path. */
export function covers(entry: string, path: string): boolean {
  return entry.endsWith("/") ? path.startsWith(entry) : path === entry;
}

/**
 * The dashboard's routes and pages, which the demo (`dashboard/demo/`) must
 * follow: it answers every route-table row or says why not, and draws every
 * page. A change here with no demo change is how the demo drifts (#106).
 */
const DASHBOARD_SURFACE = /^dashboard\/(route-table\.ts|routes\.ts|ui\/[^/]+\.tsx|ui\/route-tree\.ts)$/;

/** Paths that never need a doc of their own: tests, fixtures, records. */
const IGNORED = /(\.test\.ts$|^fixtures\/|^journal\/|^learnings\/|^incidents\/|^plans\/|\.md$|\.lock$|^\.ralph\/)/;

export type Change = { path: string; added: boolean };

/**
 * What a session should check, given the files it changed, the lines it
 * added, and the text of the docs it would update. Pure, so the test can
 * drive every case; `areas` is an argument for the same reason.
 */
export function reminders(
  changes: readonly Change[],
  addedLines: readonly string[],
  docs: (path: string) => string,
  areas: readonly Area[] = AREAS,
): string[] {
  const touched = new Set(changes.map((c) => c.path));
  const out: string[] = [];

  for (const area of areas) {
    const hits = changes.filter((c) => !IGNORED.test(c.path) && area.code.some((entry) => covers(entry, c.path))).map((c) => c.path);
    if (hits.length === 0 || area.docs.some((doc) => touched.has(doc))) continue;
    out.push(`${area.name} changed (${list(hits)}) but ${area.docs.map((d) => `\`${d}\``).join(" and ")} did not`);
  }

  const surface = changes.filter((c) => !IGNORED.test(c.path) && DASHBOARD_SURFACE.test(c.path)).map((c) => c.path);
  // A demo source or test answers it (parity.test.ts is where the answer is
  // recorded); a Markdown edit under the demo says nothing about the routes.
  if (surface.length > 0 && !changes.some((c) => c.path.startsWith("dashboard/demo/") && !c.path.endsWith(".md"))) {
    out.push(
      `the dashboard's routes or pages changed (${list(surface)}) but nothing under \`dashboard/demo/\` did: ` +
        "decide the demo's answer in `dashboard/demo/parity.test.ts` and run `dashboard/demo/click-through.e2e.test.ts`",
    );
  }

  const agents = docs("AGENTS.md");
  const newFiles = changes.filter((c) => c.added && !IGNORED.test(c.path) && /\.(ts|sh|py)$/.test(c.path));
  const unlisted = newFiles.filter((c) => !agents.includes(c.path) && !agents.includes(c.path.split("/")[0] + "/"));
  if (unlisted.length > 0) out.push(`new file ${list(unlisted.map((c) => c.path))} is not in AGENTS.md "Where things live"`);

  const manual = docs("docs/operations.md");
  const named = new Set(addedLines.flatMap((line) => line.match(/\bRALPH_[A-Z0-9_]+\b/g) ?? []));
  const undocumented = [...named].filter((name) => !manual.includes(name)).sort();
  if (undocumented.length > 0) out.push(`setting ${list(undocumented)} is not described in docs/operations.md`);

  return out;
}

function list(items: readonly string[]): string {
  const shown = items.slice(0, 4).map((i) => `\`${i}\``).join(", ");
  return items.length > 4 ? `${shown} and ${items.length - 4} more` : shown;
}

/**
 * Relative links in the repository's Markdown that resolve to no file.
 * Anchors are not checked: GitHub's slugging is not worth reimplementing, and
 * a dead file is the failure that matters.
 */
export function brokenLinks(root: string): string[] {
  const broken: string[] = [];
  for (const file of markdownFiles(root)) {
    const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1]!.split("#")[0]!;
      if (target === "" || /^[a-z]+:/i.test(target) || target.startsWith("/")) continue;
      if (!existsSync(resolve(dirname(file), decodeURIComponent(target)))) {
        broken.push(`${relative(root, file)} → ${match[1]}`);
      }
    }
  }
  return broken;
}

/**
 * Every harness script a doc names by its `~/ralph/` or `$RALPH_HOME/` path
 * that is not in the checkout, as `doc → path`. Code blocks included: that is
 * where commands are. Only scripts (`.ts`, `.sh`, `.py`), because the same
 * prefix also names host files the checkout never holds (`~/ralph/jav.json`).
 */
export function staleCommandPaths(root: string): string[] {
  const stale: string[] = [];
  for (const file of markdownFiles(root)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:~\/ralph|\$RALPH_HOME|\$\{RALPH_HOME\})\/([\w./-]+\.(?:ts|sh|py))\b/g)) {
      if (!existsSync(join(root, match[1]!))) stale.push(`${relative(root, file)} → ${match[0]}`);
    }
  }
  return stale;
}

function markdownFiles(root: string): string[] {
  const skip = new Set(["node_modules", "journal", "learnings", "plans", "fixtures", "logs", ".git", ".claude", ".ralph", "dist"]);
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (skip.has(name)) continue;
      const path = join(dir, name);
      // lstat, so a link is skipped rather than followed: a link to an
      // ancestor would recurse forever, and one outside the checkout is not
      // this repository's doc.
      const entry = lstatSync(path);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(path);
      else if (name.endsWith(".md")) out.push(path);
    }
  };
  walk(root);
  return out;
}

function git(cwd: string, ...args: string[]): string | null {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000 });
  return run.status === 0 ? run.stdout : null;
}

/** The Stop hook. Prints a block decision, or nothing. */
export function hook(input: { stop_hook_active?: boolean; permission_mode?: string; cwd?: string }, env: NodeJS.ProcessEnv): string | null {
  if (input.stop_hook_active || env.RALPH_LOOP_NAME || input.permission_mode === "bypassPermissions") return null;
  const cwd = input.cwd ?? process.cwd();
  const root = git(cwd, "rev-parse", "--show-toplevel")?.trim();
  if (!root) return null;
  const base = git(root, "merge-base", "HEAD", "origin/main")?.trim();
  if (!base) return null;

  const status = git(root, "diff", "--name-status", "--no-renames", base) ?? "";
  const changes: Change[] = status.split("\n").filter(Boolean).map((line) => {
    const [kind, path] = line.split("\t");
    return { path: path ?? "", added: kind === "A" };
  });
  const untracked = (git(root, "ls-files", "--others", "--exclude-standard") ?? "").split("\n").filter(Boolean);
  for (const path of untracked) changes.push({ path, added: true });
  if (changes.length === 0) return null;

  const patch = git(root, "diff", "--unified=0", base, "--", ".", ":!*.md", ":!*.test.ts") ?? "";
  const addedLines = patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  for (const path of untracked) {
    if (IGNORED.test(path)) continue;
    try {
      addedLines.push(...readFileSync(join(root, path), "utf8").split("\n"));
    } catch {
      // A directory or an unreadable file adds no lines.
    }
  }
  const read = (path: string) => {
    try {
      return readFileSync(join(root, path), "utf8");
    } catch {
      return "";
    }
  };
  const found = reminders(changes, addedLines, read);
  if (found.length === 0) return null;

  // Say the same thing once: a session that decided no doc needs changing is
  // not asked again until what it changed moves on.
  const key = createHash("sha256").update(found.join("\n")).digest("hex");
  const seenPath = git(root, "rev-parse", "--git-path", "docs-sync-seen")?.trim();
  // Relative in a main checkout, absolute in a linked worktree.
  const seen = seenPath ? resolve(root, seenPath) : null;
  if (seen && existsSync(seen) && readFileSync(seen, "utf8").trim() === key) return null;
  try {
    if (seen) writeFileSync(seen, `${key}\n`);
  } catch {
    // Unrecorded, the reminder may repeat; that beats not giving it.
  }

  const reason = [
    "Docs check (docs-sync.ts) before you finish:",
    ...found.map((f) => `- ${f}`),
    "Update the doc where the change alters what it says (files, roles, commands, config fields, RALPH_* settings), or tell the user in one line why it needs no change. This reminder will not repeat for the same changes.",
  ].join("\n");
  return JSON.stringify({ decision: "block", reason });
}

if (import.meta.main) {
  if (process.argv[2] === "hook") {
    try {
      const raw = readFileSync(0, "utf8");
      const out = hook(raw.trim() === "" ? {} : JSON.parse(raw), process.env);
      if (out) process.stdout.write(`${out}\n`);
    } catch {
      // Never stop a session over a docs reminder.
    }
    process.exit(0);
  }
  if (process.argv[2] === "links") {
    const broken = [...brokenLinks(process.cwd()), ...staleCommandPaths(process.cwd())];
    for (const line of broken) console.log(line);
    process.exit(broken.length === 0 ? 0 : 1);
  }
  console.error("usage: bun docs-sync.ts hook|links");
  process.exit(2);
}
