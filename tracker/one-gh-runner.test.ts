/**
 * `tracker/command.ts` is the one harness module that starts `gh` (#1253),
 * pinned statically in the manner of `loop/gate-imports.test.ts`.
 *
 * A module that starts `gh` itself has to bound the call, read its exit and
 * tell a throttle on its own, and each one that did got some of that wrong: a
 * call that never ended held a loop for a night (#1250), and a write that was
 * cut off was sent twice.
 *
 * Out of its sight on purpose: `dashboard/`, which may not import harness code
 * (house rule 3) and bounds its commands in its own runner, and
 * `test-support/`, whose `gh` is a fake it writes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

const RUNNER = "tracker/command.ts";

/** The modules that may start `gh` beside the runner, each with its reason. */
const EXCEPTIONS: Record<string, string> = {
  "loop/preflight.ts": "asks whether `gh` is there and logged in at all, before anything may count on the runner",
  "frontier/frontier-gate.ts": "its probes put every command a poll asks, `gh`, `git` and `bun` alike, under one limit and one redacted reason",
};

const OUTSIDE = ["dashboard", "test-support", "node_modules"];

/**
 * How a source starts `gh`: as the command handed to any function, wherever it
 * stands among the arguments, as an argv of its own, under a name, or in a
 * line for a shell.
 */
const STARTS = [
  /\(\s*["'`]gh["'`]\s*,/,
  /,\s*["'`]gh["'`]\s*,\s*[[\w]/,
  /\[\s*["'`]gh["'`]\s*[,\]]/,
  /\b(?:command|cmd|bin|file)\s*[:=]\s*["'`]gh["'`]/i,
  /\bconst\s+\w+\s*=\s*["'`]gh["'`]/,
  /\b(?:exec|spawn|run)\w*\(\s*["'`]gh\s/,
  /["']-l?c["']\s*,\s*["'`]gh\s/,
  /\$`\s*gh\s/,
];

/** Comment lines out: they may name a call without making it. */
const codeOf = (source: string): string =>
  source
    .split("\n")
    .filter((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line))
    .join("\n");

const startsGh = (source: string): boolean => {
  const code = codeOf(source);
  return STARTS.some((start) => start.test(code));
};

/** Every non-test TypeScript source of the harness, as repo paths. */
function harnessModules(dir = ROOT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return OUTSIDE.includes(relative(ROOT, path)) || entry.name === "node_modules" ? [] : harnessModules(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative(ROOT, path)] : [];
  });
}

/** What breaks the rule in `sources` (repo path → text), one line for each file. */
function problems(sources: Record<string, string>): string[] {
  const starting = Object.keys(sources).filter((path) => startsGh(sources[path] ?? ""));
  const allowed = [RUNNER, ...Object.keys(EXCEPTIONS)];
  return [
    ...starting.filter((path) => !allowed.includes(path)).map((path) => `${path} starts gh itself: call gh or ghSync from ${RUNNER}`),
    ...allowed.filter((path) => !starting.includes(path)).map((path) => `${path} no longer starts gh: take it off the list`),
  ];
}

const ALLOWED_SOURCES = Object.fromEntries([RUNNER, ...Object.keys(EXCEPTIONS)].map((path) => [path, 'run("gh", args)']));

describe("the one gh runner", () => {
  it("is the only harness module that starts gh, but for the exceptions", () => {
    const sources = Object.fromEntries(harnessModules().map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
    expect(problems(sources)).toEqual([]);
  });

  it.each([
    'spawnSync("gh", ["pr", "list"], { timeout: 10 })',
    'execFile(\n  "gh",\n  args,\n)',
    "spawn('gh', args)",
    'spawnText(`gh api ${path}`, "gh", ["api", path], env, cwd)',
    'runBounded(run, ["gh", "api", "user"], 10)',
    'const spec = { command: "gh", args };',
    'const GH = "gh";',
    'execSync("gh pr list")',
    'spawnSync("bash", ["-c", "gh pr list"])',
    "await $`gh pr list`",
  ])("names a file that starts gh: %s", (source) => {
    expect(problems({ ...ALLOWED_SOURCES, "acme/gate.ts": source })).toEqual([`acme/gate.ts starts gh itself: call gh or ghSync from ${RUNNER}`]);
  });

  it.each([
    'const run = ghSync(["pr", "list"], { cwd });',
    '// spawnSync("gh", args) had no limit',
    ' * `run("gh", args)` is gone',
    'function readPr(io: Pick<Io, "gh">): void {}',
    'throw new Error("gh pr list failed");',
    'writeFileSync(join(bin, "gh"), SHIM);',
  ])("passes what only speaks of gh: %s", (source) => {
    expect(problems({ ...ALLOWED_SOURCES, "acme/gate.ts": source })).toEqual([]);
  });

  it.each(Object.keys(EXCEPTIONS))("fails when %s needs its exception no more", (path) => {
    expect(problems({ ...ALLOWED_SOURCES, [path]: "ghSync(args)" })).toEqual([`${path} no longer starts gh: take it off the list`]);
  });
});
