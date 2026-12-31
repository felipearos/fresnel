// @vitest-environment node
/**
 * The read-only guarantee, pinned two ways.
 *
 * First statically: every module under `dashboard/` and `api/` is read against
 * the same few rules (what it takes from the harness, and whether it may start
 * a process, signal one, write a file or ship), each a closed list with
 * reasons, so ordinary work between the dashboard's own modules edits nothing
 * here. The runtime, Jav, intake, project-sleep and learnings-file adapters run only the
 * closed list of declared surfaces (every argv written out, Jav's save, the
 * project's sleep and wake, and filing one learning the only writes), and no
 * mutating ralph verb appears in the adapter's source. Second
 * behaviorally: the HTTP handlers answer non-GET with 405 and never reach the
 * adapter for a method the tool does not serve.
 *
 * The exec boundary is held here too (#640): only an adapter (`isAdapter`) names
 * the executor port or builds an invocation. `server.ts` makes the process
 * executor, in one place, and `compose.ts` only hands each executor on. An
 * adapter that handles the bun path or a command's error output itself, and not
 * through `createHarness`, is on a list with its reason (`BY_ITSELF`).
 *
 * This is the regression guard the spec asks for: a later change that smuggles
 * a write path in has to delete or weaken a test to do it.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { COMMAND_SURFACE } from "./adapter";
import { AGENT_SURFACE } from "./agents-adapter";
import { CONNECTOR_CHAT_SURFACE } from "./connector-chat-adapter";
import { coderRoster } from "./contracts";
import type { Clock, RuntimeSnapshot } from "./contracts";
import { CONTROL_SURFACE, DISPATCH_ACTIONS } from "./control-adapter";
import { SIGNAL_SURFACE } from "./interrupt-adapter";
import {
  ASK_MODE,
  ASK_UNSANDBOXED,
  ASK_WRITE_FLAGS,
  askSettings,
  CHAT_COMMAND,
  CHAT_DRAFT,
  CHAT_READ_DENY,
  chatTmpDir,
  commandArgs,
  EXECUTOR_ENV,
  EXECUTOR_SETTINGS,
  executorDenies,
  executorReadDenies,
  fixSettings,
  gitDirsOf,
  modeArgs,
  SANDBOX,
  sandboxEnv,
  SHELL_READERS,
  toolRootsOf,
  type SandboxRoots,
} from "./chat";
import { REDACT_COMMAND } from "./iteration-output";
import { INTAKE_SURFACE } from "./intake-adapter";
import { PULL_DETAIL_SURFACE } from "./pull-detail-adapter";
import { TICKET_DETAIL_SURFACE } from "./ticket-detail-adapter";
import { TICKET_OPEN_SURFACE } from "./ticket-open-adapter";
import { JAV_SURFACE } from "./jav-adapter";
import { PROJECT_SLEEP_FLAGS, PROJECT_SLEEP_SURFACE } from "./project-sleep-adapter";
import { CLAUDE_ACCOUNTS_SURFACE } from "./claude-accounts-adapter";
import { PUSH_SURFACE } from "./push-adapter";
import { HARNESS_UPDATE_SURFACE } from "./harness-update-adapter";
import { HARNESS_VERSION_SURFACE } from "./harness-version-adapter";
import { PROJECT_REPOS_SURFACE } from "./project-repos-adapter";
import { AUTOMATIONS_ID_FLAG, AUTOMATIONS_SURFACE } from "./automations-adapter";
import { CONNECTOR_STORE_PROJECT_FLAG, CONNECTORS_SURFACE } from "./connectors-adapter";
import { LEARNINGS_FILE_FLAGS, LEARNINGS_FILE_SURFACE } from "./learnings-file-adapter";
import { ONBOARDING_SURFACE } from "./onboarding-adapter";
import { RECORDS_SURFACE } from "./records-adapter";
import { USAGEBAR_SURFACE } from "./usagebar-adapter";
import { createReconcileAdapter, RECONCILE_SURFACE } from "./reconcile";
import { NOTIFICATION_KINDS } from "../loop/push-notification";
import { createHandbackAdapter, HANDBACK_SURFACE, PUBLISH_ENV } from "./chat-handback-adapter";
import { createRecordingExecutor } from "./recording-executor";
import { RELAY_ROUTES } from "./remote/relay";
import { LOCAL_ONLY_ROUTES, ROUTE_TABLE, SNAPSHOT_ROUTES } from "./route-table";
import { COMMAND_ROUTES } from "./ui/command-model";
import { createHandler } from "./server";
import { SHELL_BUILD_COMMAND } from "./shell-build";
import { findModules, readModule, type Module } from "../test-support/module-scan";

const HERE = __dirname;
const source = (name: string): string => readFileSync(join(HERE, name), "utf8");

/**
 * Static `from "x"`, bare `import "x"`, dynamic `import("x")` and `require("x")`
 * alike: all cross the boundary, and Bun's types let `require` typecheck.
 */
const IMPORTS = /(?:from\s+|\bimport\s*\(?|\brequire\s*\()\s*["']([^"']+)["']/g;
const importsOf = (text: string): string[] =>
  [...text.matchAll(IMPORTS)].map((match) => match[1]!);

/**
 * Every module of the dashboard that is not a test, and the hosted function's
 * entry, read off the folders: a new one is under the rules below on the day
 * it lands. The facts come from the syntax tree (`test-support/module-scan.ts`),
 * so a comment or a string that only talks about a spawn is not one.
 */
const REPO = join(HERE, "..");
const MODULES = findModules(REPO, ["dashboard", "api"]);
const DASHBOARD = "dashboard/";

/** One entry of a closed list: these modules may do exactly this. */
interface Limit {
  files: string[];
  may: string[];
  why: string;
}

/**
 * Where the modules and a closed list disagree, one line each. An entry nobody
 * uses any more counts too: left in, it would quietly allow the thing back.
 */
function breaches(modules: Module[], uses: (module: Module) => string[], limits: Limit[]): string[] {
  const pairs = (file: string, may: string[]): string[] => may.map((use) => `${file}: ${use}`);
  const allowed = new Set(limits.flatMap(({ files, may }) => files.flatMap((file) => pairs(file, may))));
  const found = new Set(modules.flatMap((module) => pairs(module.file, uses(module))));
  return [
    ...[...found].filter((pair) => !allowed.has(pair)),
    ...[...allowed].filter((pair) => !found.has(pair)).map((pair) => `${pair} (listed, not used)`),
  ].sort();
}

const isHarness = (target: string | null): target is string =>
  target !== null && !target.startsWith(DASHBOARD) && !target.startsWith("api/");

/** What a module takes from outside the dashboard; `(types)` when the compiler erases the import. */
const harnessUses = (module: Module): string[] =>
  module.imports.flatMap(({ target, typeOnly }) => (isHarness(target) ? [`${target}${typeOnly ? " (types)" : ""}`] : []));

/**
 * The only ways across the process boundary by import. Everything else the
 * dashboard knows of the harness it asks a CLI for.
 */
const HARNESS: Limit[] = [
  {
    files: ["dashboard/learnings.ts", "dashboard/preview.ts"],
    may: ["records/learnings.ts"],
    why: "The learnings file format, parsed by the same leaf the loop's reader and the journal publisher use, so the dashboard cannot disagree with them about what an open entry is. It imports nothing (pinned below), so no loop code or state sits behind it.",
  },
  {
    files: ["dashboard/agents-adapter.ts", "dashboard/agents.ts", "dashboard/ui/settings-form-model.ts"],
    may: ["loop/gate-rules.ts"],
    why: "A rule leaf: what a project's gates and worktree setup may be, so the Settings form, the server and the harness's config check refuse the same values in the same words (#1267). It imports nothing (pinned below), so no loop state sits behind it.",
  },
  {
    files: ["dashboard/agents-adapter.ts", "dashboard/agents.ts"],
    may: ["loop/reviewer-rules.ts", "loop/sentinel-rules.ts", "loop/verifier-rules.ts"],
    why: "Rule leaves: a role's modes, rule keys, defaults and checks, so its form, the server and the harness's config check agree on them (#1268). Each imports nothing (pinned below).",
  },
  {
    files: ["dashboard/ui/verifier.tsx", "dashboard/ui/verifier-model.ts"],
    may: ["loop/verifier-rules.ts"],
    why: "The verifier's rule leaf, for its sheet and form: the same defaults and checks as the server's (#1268).",
  },
  {
    files: ["dashboard/ui/sentinel.tsx", "dashboard/ui/sentinel-form-model.ts"],
    may: ["loop/sentinel-rules.ts"],
    why: "The sentinel's rule leaf, for its sheet and form: the same defaults and checks as the server's (#1268).",
  },
  {
    files: ["dashboard/ui/reviewer.tsx", "dashboard/ui/reviewer-form-model.ts"],
    may: ["loop/reviewer-rules.ts"],
    why: "The reviewer's rule leaf, for its sheet and form: the same defaults and checks as the server's (#1268).",
  },
  {
    files: ["dashboard/demo/crew.ts", "dashboard/demo/settings-pages.ts"],
    may: ["loop/sentinel-rules.ts"],
    why: "The demo's sentinel starts from the harness's defaults (#1268).",
  },
  {
    files: ["dashboard/contracts.ts"],
    may: ["loop/reviewer-rules.ts (types)", "loop/sentinel-rules.ts (types)", "loop/verifier-rules.ts (types)"],
    why: "The names of each role's modes, for the shapes of the answers that carry one. Types only: this module ships with the hosted function, which takes no harness code.",
  },
  {
    files: ["dashboard/projects.ts"],
    may: ["loop/project-id.ts"],
    why: "The rule for a project's id, read from its checkout's `.git` with no subprocess, so a loop and the registry agree on what a project is called.",
  },
  {
    files: ["dashboard/server.ts", "dashboard/preview.ts"],
    may: ["loop/paths.ts"],
    why: "It only resolves the harness and project directories: it runs no loop code and holds no state.",
  },
  {
    files: ["dashboard/server.ts", "dashboard/preview.ts"],
    may: ["lineup/adapter.ts"],
    why: "The lineup editor's adapter, whose own boundary test pins that it reaches `models/models.ts` by CLI and never a loop.",
  },
  { files: ["dashboard/server.ts"], may: ["lineup/config.ts"], why: "That editor's configuration." },
  { files: ["dashboard/compose.ts", "dashboard/preview.ts"], may: ["lineup/server.ts"], why: "That editor's routes, mounted under `/api/lineup`." },
  {
    files: [
      "dashboard/demo/lineup-routes.ts",
      "dashboard/demo/lineup-rules.ts",
      "dashboard/demo/lineup.ts",
      "dashboard/demo/models-pages.ts",
      "dashboard/route-table.ts",
      "dashboard/ui/lineup-drafts.ts",
      "dashboard/ui/lineup-form-model.ts",
      "dashboard/ui/lineup-reviewers-model.ts",
      "dashboard/ui/lineup-reviewers.tsx",
      "dashboard/ui/model-groups.ts",
      "dashboard/ui/model-updates-model.ts",
      "dashboard/ui/model-updates.tsx",
      "dashboard/ui/use-reads.ts",
    ],
    may: ["lineup/contracts.ts (types)"],
    why: "The shapes of the lineup editor's answers. Types only: the module has runtime exports (`isRecord`, `lineupIssues`, …) that must not ride into the hosted function or the browser bundle (#299).",
  },
  {
    files: ["dashboard/ui/lineup.tsx"],
    may: ["lineup/contracts.ts"],
    why: "The one page that takes code from it: `unplacedIssue`, a pure test on an issue. The module imports nothing (pinned below), so nothing rides along.",
  },
  {
    files: ["dashboard/site/src/numbers.tsx"],
    may: ["docs/images/data.json"],
    why: "The landing page's figures are the README cards' snapshot: data, not code.",
  },
  { files: ["dashboard/fixtures.ts"], may: ["test-support/test-tmp.ts"], why: "Test infrastructure: how a suite removes its scratch directory." },
  {
    files: ["dashboard/demo/click-session.ts", "dashboard/demo/phone/suite.ts"],
    may: ["test-support/test-timeouts.ts"],
    why: "Test infrastructure: the browser suites' time limits.",
  },
  {
    files: ["dashboard/demo/shared-build.ts"],
    may: ["test-support/test-tmp.ts"],
    why: "Test infrastructure: how it knows the temp root of a test run, where the suites share one build of the demo.",
  },
];

/**
 * The only modules that may start a process. An adapter is not one of them: it
 * runs its commands through the executor it is handed.
 */
const PROCESSES: Limit[] = [
  { files: ["dashboard/executor.ts"], may: ["node:child_process"], why: "The executor port: the one module that spawns for the adapters." },
  {
    files: ["dashboard/iteration-output.ts"],
    may: ["node:child_process"],
    why: "The live pane runs the harness's redactor as a filter, and nothing else (its own block pins that).",
  },
  {
    files: ["dashboard/chat.ts"],
    may: ["node:child_process"],
    why: "The unblocker chat runs `claude` in the loop's checkout and the live pane's own redactor, and nothing else (its own block pins that).",
  },
  {
    files: ["dashboard/gate-run.ts"],
    may: ["node:child_process"],
    why: "The Settings page's Run (#690) and a new worktree's setup steps (#694): the project's own commands, read from its config.",
  },
  {
    files: ["dashboard/shell-build.ts"],
    may: ["node:child_process"],
    why: "The server's page is bundled in a child, `shell-build-child.ts`, so the bundler's memory goes when it exits (its own block pins that).",
  },
  {
    files: ["dashboard/remote/scrub.ts"],
    may: ["node:child_process"],
    why: "The bridge's redactor, the one process on its side (its own block pins that).",
  },
  {
    files: ["dashboard/remote/bridge.ts"],
    may: ["bun:ffi"],
    why: "`flock(2)`, so the bridge's single-instance lock starts nothing. Listed because `bun:ffi` can call anything in libc.",
  },
  {
    files: ["dashboard/usage.ts"],
    may: ["new Worker", "node:worker_threads"],
    why: "Usage tails logs in a dedicated read-only worker, never a subprocess.",
  },
  { files: ["dashboard/usage-worker.ts"], may: ["node:worker_threads"], why: "That worker's own end of the channel." },
  { files: ["dashboard/dev.ts"], may: ["Bun.spawn"], why: "Developer tool: `dashboard:dev` starts the preview behind Vite." },
  { files: ["dashboard/remote/preview.ts"], may: ["node:child_process"], why: "Developer tool: the remote preview starts the design preview it reads from." },
  { files: ["dashboard/app-icons/render.ts"], may: ["playwright-core"], why: "Developer tool: draws the app's icons in a browser." },
  { files: ["dashboard/site/scripts/og-image.ts"], may: ["playwright-core"], why: "Developer tool: draws the landing page's share image in a browser." },
  {
    files: ["dashboard/site/scripts/shots.ts"],
    may: ["node:child_process", "playwright-core"],
    why: "Developer tool: photographs the landing page's screens, and converts them with ImageMagick.",
  },
  { files: ["dashboard/e2e-chromium.ts"], may: ["playwright-core"], why: "Test infrastructure: the browser the e2e suites drive." },
  {
    files: ["dashboard/demo/click-session.ts", "dashboard/demo/phone/suite.ts"],
    may: ["playwright-core"],
    why: "Test infrastructure: open the built demo in a browser.",
  },
  {
    files: ["dashboard/demo/shared-build.ts"],
    may: ["node:child_process"],
    why: "Test infrastructure: builds the demo with `bun`, once per test run.",
  },
  { files: ["dashboard/fixtures.ts"], may: ["node:child_process"], why: "Test infrastructure: finds `bun` and `git`, and makes scratch repositories." },
  {
    files: ["dashboard/app-worker/worker.ts"],
    may: ["globalThis"],
    why: "The service worker gives its own scope, `self`, a typed name. It runs in the browser, where that scope holds no `Bun`.",
  },
  {
    files: ["dashboard/remote/e2e-supabase.ts"],
    may: ["Bun.plugin"],
    why: "Test infrastructure: puts a stand-in in the place of Supabase's client, in the process that loads it.",
  },
];

/** The only modules that may signal one. `.kill` is a child's own method; `process.kill` takes any pid. */
const SIGNALS: Limit[] = [
  {
    files: ["dashboard/interrupt-adapter.ts"],
    may: ["process.kill"],
    why: "Stop now: the one module that may signal a loop, by the pid file in its checkout (its own block pins that).",
  },
  {
    files: ["dashboard/gate-run.ts"],
    may: ["process.kill"],
    why: "Ends the process group of the gate it started itself, never a loop (its own block pins that).",
  },
  { files: ["dashboard/iteration-output.ts"], may: [".kill"], why: "Ends the redactor it started." },
  { files: ["dashboard/chat.ts"], may: [".kill"], why: "Ends the turn, the filter or the seeding it started." },
  { files: ["dashboard/shell-build.ts"], may: [".kill"], why: "Ends the build it started." },
  { files: ["dashboard/remote/scrub.ts"], may: [".kill"], why: "Ends a redactor that ran past its time." },
  { files: ["dashboard/dev.ts", "dashboard/remote/preview.ts"], may: [".kill"], why: "Developer tools: end the preview they started." },
  { files: ["dashboard/fixtures.ts"], may: ["process.kill"], why: "Test infrastructure: ends what a test left running." },
  {
    files: ["dashboard/demo/shared-build.ts"],
    may: ["process.kill"],
    why: "Test infrastructure: signal 0, which ends nothing, to ask whether the test file that is building the demo is still there.",
  },
];

/**
 * The only modules that may write a file. A name of `node:fs` counts as a
 * write unless it is known to only read, so a new writing API cannot out-grow
 * this list the way it would a list of forbidden names; `openSync` is on it
 * because its flag decides, and `fs` stands for the whole module.
 */
const WRITES: Limit[] = [
  {
    files: ["dashboard/usage.ts"],
    may: ["openSync"],
    why: "Opens the loops' logs to read them; the flag is pinned below.",
  },
  {
    files: ["dashboard/iteration-output.ts"],
    may: ["fs"],
    why: "Takes the module whole so a test can hand it another; what it calls is pinned below, and it only reads.",
  },
  {
    files: ["dashboard/chat.ts"],
    may: ["fs"],
    why: "Taken whole for the same reason; it writes the chat's transcript, and only by appending (pinned below).",
  },
  {
    files: ["dashboard/control-adapter.ts"],
    may: ["mkdirSync", "renameSync", "writeFileSync"],
    why: "One command file in the loop's own inbox, by temp file and rename.",
  },
  {
    files: ["dashboard/interrupt-adapter.ts"],
    may: ["appendFileSync", "mkdirSync", "writeFileSync"],
    why: "The audit line of every signal, before it is sent.",
  },
  {
    files: ["dashboard/records-adapter.ts"],
    may: ["mkdirSync", "openSync", "renameSync", "writeFileSync"],
    why: "The feed's read mark. It opens the loop's records only to read them (pinned below).",
  },
  {
    files: ["dashboard/chat-handback-adapter.ts"],
    may: ["mkdirSync", "writeFileSync"],
    why: "The draft it hands the journal publisher (#255).",
  },
  {
    files: ["dashboard/projects.ts"],
    may: ["fsyncSync", "mkdirSync", "openSync", "renameSync", "unlinkSync", "writeSync"],
    why: "The project registry: the one module that writes `projects.json`, and the lock beside it.",
  },
  {
    files: ["dashboard/host-settings.ts"],
    may: ["mkdirSync", "renameSync", "unlinkSync", "writeFileSync"],
    why: "The host's settings: the one module that writes `host-settings.json`.",
  },
  {
    files: ["dashboard/usagebar-memory.ts"],
    may: ["chmodSync", "mkdirSync", "renameSync", "rmSync", "writeFileSync"],
    why: "UsageBar's last good reading, one file in the operator's cache directory, so a restart during a rate-limit cooldown still shows the bars.",
  },
  {
    files: ["dashboard/agents-adapter.ts"],
    may: ["mkdirSync", "mkdtempSync", "renameSync", "rmSync", "writeFileSync"],
    why: "The scratch directory of a roster commit and a worktree's setup record (what it deletes is pinned below).",
  },
  {
    files: ["dashboard/onboarding.ts"],
    may: ["mkdirSync", "mkdtempSync", "rmSync", "rmdirSync", "unlinkSync", "writeFileSync"],
    why: "A new project's config on its setup branch, put back when the setup fails, and the scratch directory it is checked in.",
  },
  {
    files: ["dashboard/remote/bridge.ts"],
    may: ["mkdirSync", "openSync"],
    why: "The single-instance lock file.",
  },
  {
    files: ["dashboard/build.ts"],
    may: ["mkdir", "writeFile"],
    why: "`writeShell` writes the bundle into the directory it is given, the remote dashboard's static output; the server only calls the in-memory `buildShell`.",
  },
  { files: ["dashboard/demo/build.ts"], may: ["copyFile"], why: "Developer tool: the built demo's `404.html`; Vite writes the rest of its folder." },
  {
    files: ["dashboard/site/scripts/shots.ts"],
    may: ["mkdirSync", "mkdtempSync", "rmSync"],
    why: "Developer tool: the pictures it takes, and a scratch directory for them.",
  },
  {
    files: ["dashboard/demo/shared-build.ts"],
    may: ["mkdirSync", "mkdtempSync", "writeFileSync"],
    why: "Test infrastructure: the demo's build in the test run's temp root, and the marks that say who builds it and how it went.",
  },
  { files: ["dashboard/adapter-script.ts"], may: ["mkdirSync", "writeFileSync"], why: "Test infrastructure: the scripted world's worktrees." },
  {
    files: ["dashboard/fixtures.ts"],
    may: ["appendFileSync", "chmodSync", "mkdirSync", "mkdtempSync", "renameSync", "writeFileSync"],
    why: "Test infrastructure: scratch harnesses and repositories.",
  },
  {
    files: ["dashboard/app-worker/worker.ts"],
    may: ["globalThis"],
    why: "The service worker gives its own scope, `self`, a typed name. It runs in the browser, where that scope holds no `Bun`.",
  },
  {
    files: ["dashboard/remote/e2e-supabase.ts"],
    may: ["Bun.plugin"],
    why: "Test infrastructure: puts a stand-in in the place of Supabase's client, in the process that loads it.",
  },
];

/**
 * The packages and builtins a module may take code from, by the part of the
 * dashboard they serve. The rules above cannot see into a package, and one that
 * runs commands (`execa`, `tinyexec`) needs no `child_process` in sight, so a
 * new package is a decision. What a listed builtin is used for is still under
 * the rules above.
 */
interface Shelf {
  /** Files, and folders ending in "/". */
  under: string[];
  may: string[];
  why: string;
}
const NODE_READS = ["node:crypto", "node:net", "node:os", "node:path", "node:timers/promises", "node:url", "node:util", "node:zlib"];
const PACKAGES: Shelf[] = [
  { under: ["dashboard/", "api/"], may: NODE_READS, why: "Node's own, and none starts a process or writes a file." },
  {
    under: ["dashboard/"],
    may: ["bun:ffi", "node:child_process", "node:fs", "node:fs/promises", "node:worker_threads", "playwright-core"],
    why: "`PROCESSES` and `WRITES` say which module may, and to do what.",
  },
  { under: ["dashboard/demo/built-demo.ts"], may: ["node:http"], why: "Test infrastructure: serves the built demo to a browser." },
  { under: ["dashboard/remote/bridge.ts", "api/index.ts"], may: ["postgres"], why: "The hosted store, from the bridge's side and from the function's." },
  { under: ["dashboard/remote/wake.ts"], may: ["@supabase/supabase-js"], why: "The store's wake channel." },
  { under: ["dashboard/remote/test-store.ts"], may: ["@electric-sql/pglite"], why: "Test infrastructure: the hosted store in memory." },
  { under: ["dashboard/remote/e2e-supabase.ts"], may: ["bun"], why: "Test infrastructure: puts a stand-in in the place of Supabase's client." },
  {
    under: ["dashboard/app-install.ts", "dashboard/build.ts", "dashboard/demo/", "dashboard/dev.ts", "dashboard/site/", "dashboard/vite-config.ts"],
    may: ["vite"],
    why: "The builds. Vite writes the folder it is told to and can start a process, so only they may load it.",
  },
  { under: ["dashboard/site/vite.config.ts", "dashboard/vite-config.ts"], may: ["@tailwindcss/vite", "@vitejs/plugin-react"], why: "Those builds' plugins." },
  { under: ["dashboard/demo/"], may: ["vitest"], why: "Test infrastructure: what the demo's browser suites share." },
  {
    under: ["dashboard/ui/", "dashboard/site/src/", "dashboard/demo/"],
    may: ["class-variance-authority", "clsx", "lucide-react", "radix-ui", "react", "react-dom", "react-dom/client", "tailwind-merge"],
    why: "What the pages are drawn with, in a browser.",
  },
  {
    under: ["dashboard/ui/"],
    may: [
      "@blobatar/react",
      "@blobatar/react/gaze",
      "@tanstack/query-core",
      "@tanstack/react-router",
      "@tanstack/react-table",
      "blobatar/expression",
      "react-resizable-panels",
      "streamdown",
      "use-stick-to-bottom",
    ],
    why: "The shell's own, in a browser.",
  },
];

/** The packages and builtins a module takes code from. */
const packageUses = (module: Module): string[] =>
  module.imports.flatMap(({ specifier, target, typeOnly }) => (target === null && !typeOnly ? [specifier] : []));

/** What is taken from a package nobody shelved there, and what is shelved and taken by nobody. */
function packageBreaches(modules: Module[], shelves: Shelf[]): string[] {
  const holds = ({ under }: Shelf, file: string): boolean => under.some((part) => (part.endsWith("/") ? file.startsWith(part) : file === part));
  return [
    ...modules.flatMap((module) =>
      packageUses(module)
        .filter((name) => !shelves.some((shelf) => shelf.may.includes(name) && holds(shelf, module.file)))
        .map((name) => `${module.file}: ${name}`),
    ),
    ...shelves.flatMap((shelf) => {
      const users = modules.filter(({ file }) => holds(shelf, file));
      return shelf.may
        .filter((name) => !users.some((module) => packageUses(module).includes(name)))
        .map((name) => `${shelf.under.join(", ")}: ${name} (listed, not used)`);
    }),
  ].sort();
}

/** An import no rule can follow, because its specifier is worked out at run time. */
const UNREADABLE: Limit[] = [
  {
    files: ["dashboard/demo/phone/screens.ts"],
    may: ["import(join(import.meta.dirname, file))"],
    why: "Test infrastructure: loads every `<screen>.screen.ts` of its own folder, each read by these rules itself.",
  },
];

/**
 * The modules of `dashboard/` that may hold and call an Executor, by their name
 * there. Each command path's adapter owns its exec (#633–#639) or asks through `cli-read.ts`'s harness (#1270); widening this
 * set is a visible decision.
 */
const isAdapter = (name: string): boolean =>
  name === "adapter.ts" ||
  name.endsWith("-adapter.ts") ||
  name === "cli-read.ts" ||
  name === "executor.ts" ||
  // Test infrastructure: the executor the suites record invocations with.
  name === "recording-executor.ts" ||
  // Test infrastructure too: the adapter suites' scripted world, which
  // answers invocations on top of the recording executor (#613).
  name === "adapter-script.ts" ||
  // `createReconcileAdapter` lives in the reconciler's own module (#637).
  name === "reconcile.ts";

/**
 * The modules reached from `entry`, itself included, by the imports `follows`
 * takes. `brings` leaves out what is imported for its types alone.
 */
function reachedFrom(modules: Module[], entry: string, follows: (target: string) => boolean, brings = false): Module[] {
  const byFile = new Map(modules.map((module) => [module.file, module]));
  const reached = new Map<string, Module>();
  const visit = (file: string): void => {
    const module = byFile.get(file);
    if (module === undefined || reached.has(file)) return;
    reached.set(file, module);
    for (const { target, typeOnly } of module.imports) {
      if (target !== null && follows(target) && !(brings && typeOnly)) visit(target);
    }
  };
  visit(entry);
  return [...reached.values()];
}

/** What leaves this machine: the Vercel function and its handler, and the route table the browser bundle imports too. */
const SHIPS = ["api/index.ts", "dashboard/remote/handler.ts", "dashboard/route-table.ts"];

/**
 * Follows the imports from what ships and names, as the chain that reached it,
 * each module that may not. An import for types alone is followed as well: it
 * brings no code today, and the next edit that drops the word `type` would.
 * Only the harness may be named for its types, and `HARNESS` says by whom.
 */
function shipped(modules: Module[], entries: string[]): { files: Set<string>; offences: string[] } {
  const byFile = new Map(modules.map((module) => [module.file, module]));
  const files = new Set<string>();
  const offences: string[] = [];
  const visit = (file: string, chain: string[]): void => {
    if (files.has(file)) return;
    files.add(file);
    const here = [...chain, file];
    const module = byFile.get(file);
    if (module === undefined) {
      offences.push(`${here.join(" -> ")} (not found)`);
      return;
    }
    if (isAdapter(file.slice(file.startsWith(DASHBOARD) ? DASHBOARD.length : 0))) offences.push(`${here.join(" -> ")} (adapter)`);
    for (const use of [...module.starts, ...module.signals, ...module.writes, ...module.unreadable]) {
      offences.push(`${here.join(" -> ")} (${use})`);
    }
    for (const { target, typeOnly } of module.imports) {
      if (target === null) continue;
      if (!isHarness(target)) visit(target, here);
      else if (!typeOnly) offences.push(`${here.join(" -> ")} -> ${target} (harness)`);
    }
  };
  for (const entry of entries) visit(entry, []);
  return { files, offences };
}

describe("the rules every module is under", () => {
  /** A made-up module that no list names. */
  const made = (text: string, name = "made-up.ts"): Module => readModule(`${DASHBOARD}${name}`, text, REPO);

  it("reads every part of the dashboard, from the folders", () => {
    const files = MODULES.map(({ file }) => file);
    for (const file of [
      "api/index.ts",
      "dashboard/app-worker/worker.ts",
      "dashboard/demo/router.ts",
      "dashboard/dev.ts",
      "dashboard/preview.ts",
      "dashboard/remote/bridge.ts",
      "dashboard/server.ts",
      "dashboard/site/src/numbers.tsx",
      "dashboard/ui/app.tsx",
    ]) {
      expect(files).toContain(file);
    }
    expect(files.filter((file) => file.includes(".test."))).toEqual([]);
  });

  const RULES: { rule: string; uses: (module: Module) => string[]; limits: Limit[]; broken: [text: string, use: string][] }[] = [
    {
      rule: "imports the harness only by the listed pairs",
      uses: harnessUses,
      limits: HARNESS,
      broken: [
        ['import { readControls } from "../loop/controls";', "loop/controls.ts"],
        ['import type { Lineup } from "../lineup/contracts";', "lineup/contracts.ts (types)"],
        ['const ids = await import("../loop/project-id");', "loop/project-id.ts"],
        ['export * from "../no/such-module";', "no/such-module"],
      ],
    },
    {
      rule: "starts a process only from the listed modules",
      uses: (module) => module.starts,
      limits: PROCESSES,
      broken: [
        ['import { execFile as run } from "node:child_process";', "node:child_process"],
        ['createRequire(import.meta.url)("child_process");', "node:child_process"],
        ['Bun.spawn(["ralph.sh"]);', "Bun.spawn"],
      ],
    },
    {
      rule: "signals only from the listed modules",
      uses: (module) => module.signals,
      limits: SIGNALS,
      broken: [
        ['process.kill(pid, "SIGTERM");', "process.kill"],
        ["child?.kill();", ".kill"],
      ],
    },
    {
      rule: "writes files only from the listed modules",
      uses: (module) => module.writes,
      limits: WRITES,
      broken: [
        ['import { writeFileSync as save } from "node:fs";', "writeFileSync"],
        ['import { cp } from "node:fs/promises";', "cp"],
        ['import * as fs from "node:fs";', "fs"],
        ['await Bun.write("state.json", "{}");', "Bun.write"],
      ],
    },
    {
      rule: "names every import in plain text but the listed ones",
      uses: (module) => module.unreadable,
      limits: UNREADABLE,
      broken: [["await import(name);", "import(name)"]],
    },
  ];

  describe.each(RULES)("$rule", ({ uses, limits, broken }) => {
    // A breach is a finding about the module, not a reason to widen the list.
    it("holds for every module", () => {
      expect(breaches(MODULES, uses, limits)).toEqual([]);
    });

    it.each(broken)("catches a new module that says %s", (text, use) => {
      expect(breaches([...MODULES, made(text)], uses, limits)).toEqual([`dashboard/made-up.ts: ${use}`]);
    });

    it("catches an entry nobody uses any more", () => {
      const gone: Limit = { files: ["dashboard/gone.ts"], may: ["anything"], why: "a made-up entry" };
      expect(breaches(MODULES, uses, [...limits, gone])).toEqual(["dashboard/gone.ts: anything (listed, not used)"]);
    });

    it("gives every entry a reason, and no pair twice", () => {
      expect(limits.filter(({ why }) => why.trim() === "")).toEqual([]);
      const pairs = limits.flatMap(({ files, may }) => files.flatMap((file) => may.map((use) => `${file}: ${use}`)));
      expect(pairs).toHaveLength(new Set(pairs).size);
    });
  });

  it("asks nothing of an import between two of the dashboard's own modules", () => {
    const module = made('import { foldHealth } from "./health";\nimport { readFileSync } from "node:fs";');
    expect(module.imports.map(({ target }) => target)).toContain("dashboard/health.ts");
    for (const { uses, limits } of RULES) expect(breaches([...MODULES, module], uses, limits)).toEqual([]);
  });

  describe("takes code only from the packages listed for its part of the dashboard", () => {
    it("holds for every module", () => {
      expect(packageBreaches(MODULES, PACKAGES)).toEqual([]);
    });

    it.each([
      ['import { x } from "tinyexec";', "made-up.ts", "tinyexec"],
      ['const { execa } = await import("execa");', "made-up.ts", "execa"],
      ['import { chromium } from "playwright";', "made-up.ts", "playwright"],
      ['import.meta.require("node:vm");', "made-up.ts", "node:vm"],
      // Listed, but for another part.
      ['import { build } from "vite";', "made-up.ts", "vite"],
      ['import postgres from "postgres";', "remote/made-up.ts", "postgres"],
    ])("catches a new module that says %s", (text, name, use) => {
      expect(packageBreaches([...MODULES, made(text, name)], PACKAGES)).toEqual([`dashboard/${name}: ${use}`]);
    });

    it("asks nothing of an import for its types, and catches an entry nobody uses any more", () => {
      expect(packageBreaches([...MODULES, made('import type { Plugin } from "vite";')], PACKAGES)).toEqual([]);
      const gone: Shelf = { under: ["dashboard/"], may: ["left-pad"], why: "a made-up entry" };
      expect(packageBreaches(MODULES, [...PACKAGES, gone])).toEqual(["dashboard/: left-pad (listed, not used)"]);
    });
  });

  // `check-reading.ts` and `loop-memory.ts` are server modules the page takes
  // too: one import of `node:fs` in either and the shell no longer loads.
  describe("brings nothing of Node's or Bun's into the page", () => {
    const ENTRY = "dashboard/ui/main.tsx";
    const offences = (modules: Module[]): string[] =>
      reachedFrom(modules, ENTRY, () => true, true).flatMap((module) =>
        packageUses(module)
          .filter((name) => /^(?:node:|bun(?::|$))/.test(name))
          .map((name) => `${module.file}: ${name}`),
      );

    it("holds for every module the page reaches", () => {
      const files = reachedFrom(MODULES, ENTRY, () => true, true).map(({ file }) => file);
      expect(files).toEqual(expect.arrayContaining(["dashboard/check-reading.ts", "dashboard/loop-memory.ts", "dashboard/ui/app.tsx"]));
      expect(offences(MODULES)).toEqual([]);
    });

    it("catches one that reads a file", () => {
      const broken = made('import { readFileSync } from "node:fs";', "loop-memory.ts");
      const world = MODULES.map((module) => (module.file === broken.file ? broken : module));
      expect(offences(world)).toEqual(["dashboard/loop-memory.ts: node:fs"]);
    });
  });

  it("ships no adapter, no executor and no harness code", () => {
    const { files, offences } = shipped(MODULES, SHIPS);
    expect(offences).toEqual([]);
    // Proof the walk followed the imports rather than stopping at the entries.
    expect(files).toContain("dashboard/overview.ts");
  });

  it.each([
    ['import { createHandler } from "./made-up-adapter";', "dashboard/made-up.ts -> dashboard/made-up-adapter.ts (adapter)"],
    ['import type { Executor } from "./executor";', "dashboard/made-up.ts -> dashboard/executor.ts (adapter)"],
    ['import { paths } from "../loop/paths";', "dashboard/made-up.ts -> loop/paths.ts (harness)"],
    // Two steps away, through a module that is itself allowed to signal and spawn.
    ['import { deeper } from "./made-up-between";', "dashboard/made-up.ts -> dashboard/made-up-between.ts -> dashboard/gate-run.ts (process.kill)"],
    ['import { gone } from "./made-up-gone";', "dashboard/made-up.ts -> dashboard/made-up-gone (not found)"],
  ])("catches a shipped module that says %s", (text, offence) => {
    const world = [...MODULES, made(text), made("", "made-up-adapter.ts"), made('export * from "./gate-run";', "made-up-between.ts")];
    // The two helpers are on no disk, so their specifiers come back without an extension.
    for (const { imports } of world.slice(-3)) {
      for (const entry of imports) if (/made-up-(adapter|between)$/.test(entry.target ?? "")) entry.target += ".ts";
    }
    expect(shipped(world, ["dashboard/made-up.ts"]).offences).toContain(offence);
  });
});

describe("the shell's build process", () => {
  const text = source("shell-build.ts");

  it("is one script beside the server, with no argument, and the only thing the module starts", () => {
    expect(SHELL_BUILD_COMMAND).toEqual({ script: "shell-build-child.ts", args: [] });
    expect(text.match(/\bspawn\(/g)).toEqual(["spawn("]);
    expect(text).not.toMatch(/execFile|exec\(|fork\(/);
  });

  it("signals only the child it started", () => {
    // When it gives up on it, and when it has the whole answer.
    expect(text.match(/\S*\bkill\([^)]*\)/g)).toEqual(['child.kill("SIGKILL")', 'child.kill("SIGKILL")']);
  });
});

describe("the leaves the dashboard shares with the harness", () => {
  /** What a module of the harness imports, types included. */
  const leafImports = (file: string): string[] =>
    readModule(file, readFileSync(join(REPO, file), "utf8"), REPO).imports.map(({ specifier }) => specifier);

  it("pins that the learnings format really imports nothing", () => {
    // `HARNESS` lets it in on the stated ground that it imports NOTHING, so no
    // loop code and no state sits behind it. The rule stops at the pair and
    // does not read the harness's own files, so one `import … from "./paths"`
    // added to this one later would hand the dashboard the whole harness
    // module graph with the rule still green. This is that assertion.
    expect(leafImports("records/learnings.ts")).toEqual([]);
  });

  it("pins that the gate and worktree setup rules import nothing", () => {
    // A rule leaf (house rule 3), and the page takes it into the browser: an
    // import added to it would open the harness to the dashboard unseen.
    expect(leafImports("loop/gate-rules.ts")).toEqual([]);
  });

  it.each(["loop/verifier-rules.ts", "loop/sentinel-rules.ts", "loop/reviewer-rules.ts"])("pins that %s imports nothing", (leaf) => {
    // For the same reason as the gates'.
    expect(leafImports(leaf)).toEqual([]);
  });

  it("pins that the lineup's contracts import nothing", () => {
    // Who may take it for its types only is `HARNESS`'s; one page takes code
    // from it, so the leaf itself must keep importing nothing (#299).
    expect(leafImports("lineup/contracts.ts")).toEqual([]);
  });

  it("pins that the route shapes import nothing", () => {
    // Not the harness's, but shared as widely: the Vercel function takes it, so
    // whatever it pulled in would go into that bundle (its own header says so).
    expect(leafImports("dashboard/routes.ts")).toEqual([]);
  });
});

describe("the remote bridge's surface", () => {
  /** A file's code with its comments dropped: prose may name a route, code may not. */
  const code = (file: string): string => source(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  // The bridge (#171) and the modules it is built from are a client of the
  // running dashboard over loopback, so they import no dashboard adapter and
  // no ralph module: the contracts and the route table (its snapshot and relay
  // lists) are their reach outside `remote/`.
  const REMOTE = ["remote/bridge.ts", "remote/collect.ts", "remote/local-stream.ts", "remote/scrub.ts", "remote/wake.ts"];
  /**
   * Spec #165 §3's local-only routes, which no remote path may reach: one
   * regex per distinct local-only path in the route table, so the fence grows
   * with the table. Each matches its path exactly (no further segment or word
   * character after it), so `/api/agents` (POST is local-only) does not match
   * the relayed `/api/agents/start`. The pin below keeps the derived fence
   * from silently shrinking.
   */
  const LOCAL_ONLY = [...new Set(LOCAL_ONLY_ROUTES.map((entry) => entry.path))].map(
    (path) => new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-])`),
  );

  // Spec #165 §3 by name: each of these is refused remotely or relayed, on
  // every method its path answers. Deriving LOCAL_ONLY from the table means a
  // row moved to a snapshot would quietly drop out of the fence; this is the
  // list it may not drop below.
  it("keeps every spec-named local-only path local-only or relayed in the route table", () => {
    // `/api/setup/*` by name, so dropping one of its rows fails here too; and
    // any further row under it must be local-only as well.
    const setup = ["/api/setup/defaults", "/api/setup/validate", "/api/setup/tracker/test", "/api/setup/tracker/save", "/api/setup/tracker/remove", "/api/setup/secrets/test"];
    for (const path of new Set(ROUTE_TABLE.map((entry) => entry.path).filter((path) => path.startsWith("/api/setup/")))) {
      expect(setup, `${path} is pinned`).toContain(path);
    }
    const pinned = [
      "/api/projects/remove",
      "/api/repos",
      "/api/repos/clone",
      ...setup,
      "/api/agents/delete",
      "/api/agents/start",
      "/api/agents/checkout",
      "/api/settings/worktrees/cleanup",
      "/api/agents/verifier",
      "/api/agents/sentinel",
      "/api/doctor",
      "/api/lineup/catalog",
      "/api/lineup/preview",
      "/api/lineup/edit",
      "/api/lineup/save",
      "/api/lineup/updates",
      "/api/lineup/updates/answer",
      "/api/jav/save",
      "/api/sleep",
      "/api/claude-accounts",
      "/api/ticket/openers",
      "/api/ticket/work",
      "/api/ticket/open",
      "/api/connectors",
      "/api/connectors/test",
      "/api/connectors/save",
      "/api/connectors/remove",
      "/api/settings/connector",
      "/api/github/repos",
    ];
    for (const path of pinned) {
      const rows = ROUTE_TABLE.filter((entry) => entry.path === path);
      expect(rows.length, `${path} is in the route table`).toBeGreaterThan(0);
      for (const entry of rows) expect(["local-only", "command"], `${entry.method} ${path}`).toContain(entry.kind);
    }
  });

  it("derives bridge lists that never reach a local-only row", () => {
    const localGets = new Set(LOCAL_ONLY_ROUTES.filter((entry) => entry.method === "GET").map((entry) => entry.path));
    const localPosts = new Set(LOCAL_ONLY_ROUTES.filter((entry) => entry.method === "POST").map((entry) => entry.path));
    for (const route of SNAPSHOT_ROUTES) expect(localGets.has(route.path.split("?")[0]!), route.key).toBe(false);
    // The old hand-written fence also refused anything under these: keep that,
    // so a new snapshot row there is a decision, not an accident.
    const SENSITIVE = /^\/api\/(setup\/|repos|github\/|doctor|jav\/|sleep|lineup\/|projects\/remove|agents\/(delete|start|checkout|verifier|sentinel))/;
    for (const route of SNAPSHOT_ROUTES) expect(route.path, route.key).not.toMatch(SENSITIVE);
    for (const [kind, path] of Object.entries(RELAY_ROUTES)) expect(localPosts.has(path), kind).toBe(false);
  });

  it("reaches the local server only through collect.ts's SNAPSHOT_ROUTES or the table's stream row, by GET", () => {
    // The bridge names no route of its own: every local read is a collect call.
    expect(code("remote/bridge.ts")).not.toMatch(/["'`]\/api\//);
    expect(code("remote/bridge.ts")).toMatch(/SNAPSHOT_ROUTES/);
    expect(code("remote/bridge.ts")).not.toMatch(/\bfetch\(/);
    // And the collector reads by GET and nothing else.
    expect(code("remote/collect.ts")).toMatch(/method: "GET"/);
    // And it names no path of its own: its routes are the table's (#629). Only
    // the scoped `/api/p/` prefix and the `"/api"` it slices off remain.
    const paths = code("remote/collect.ts").match(/["'`]\/api[^"'`$]*/g) ?? [];
    expect([...new Set(paths.map((path) => path.slice(1)))].sort()).toEqual(["/api", "/api/p/"]);
    for (const file of REMOTE) expect(code(file), file).not.toMatch(/["'](POST|PUT|PATCH|DELETE)["']/);
    // The change-stream client (#730) reads by GET too, and names no path at
    // all: its one route is the table's stream row, scoped by collect.ts.
    expect(code("remote/local-stream.ts")).toMatch(/method: "GET"/);
    expect(code("remote/local-stream.ts")).not.toMatch(/["'`]\/api/);
    expect(code("remote/local-stream.ts")).toMatch(/entry\.kind === "stream"/);
  });

  it("never names a local-only route", () => {
    for (const file of REMOTE) {
      for (const pattern of LOCAL_ONLY) expect(code(file), `${file} names ${pattern}`).not.toMatch(pattern);
    }
  });

  it("spawns nothing but the redactor", () => {
    for (const file of ["remote/bridge.ts", "remote/collect.ts", "remote/local-stream.ts", "remote/wake.ts"]) {
      expect(importsOf(source(file)), file).not.toContain("node:child_process");
      expect(code(file), file).not.toMatch(/Bun\.(spawn|spawnSync|\$)|\bexec(File)?(Sync)?\(/);
    }
    // The one spawn on the bridge's side is `processRedactor`'s `bun runners/runner-failure.ts redact`.
    const scrub = code("remote/scrub.ts");
    expect(scrub.match(/\bspawn\(/g)).toHaveLength(1);
    expect(scrub).toMatch(/const REDACT_SCRIPT = "runners\/runner-failure\.ts";/);
    expect(scrub).toMatch(/const REDACT_ARGS = \["redact"\] as const;/);
  });

  /** What the bridge's own modules take from outside `remote/`. Followed from the bridge, so a new module of it is read too. */
  const bridgeReach = (modules: Module[]): { files: string[]; outside: string[] } => {
    const inRemote = (target: string): boolean => target.startsWith("dashboard/remote/");
    const own = reachedFrom(modules, "dashboard/remote/bridge.ts", inRemote);
    const outside = own.flatMap((module) =>
      module.imports.flatMap(({ target }) => (target === null || inRemote(target) ? [] : [`${module.file}: ${target}`])),
    );
    return { files: own.map(({ file }) => file).sort(), outside };
  };
  const breaksBridge = (modules: Module[]): string[] =>
    bridgeReach(modules).outside.filter((use) => !/: dashboard\/(?:contracts|route-table)\.ts$/.test(use));

  it("imports no ralph module and no dashboard adapter", () => {
    expect(breaksBridge(MODULES)).toEqual([]);
    // A module the bridge gains is one the checks of this block must name.
    expect(bridgeReach(MODULES).files).toEqual([...REMOTE, "remote/relay.ts"].map((file) => `${DASHBOARD}${file}`).sort());
    // The names of three roles' modes, which the compiler erases (#1268): any
    // other import here, or one of these for its code, would run in the bridge.
    const contracts = MODULES.filter(({ file }) => file === "dashboard/contracts.ts");
    expect(contracts.flatMap(harnessUses)).toEqual(["loop/reviewer-rules.ts (types)", "loop/sentinel-rules.ts (types)", "loop/verifier-rules.ts (types)"]);
    expect(contracts.flatMap(({ imports }) => imports)).toHaveLength(3);
  });

  it.each([
    ['import { createProcessExecutor } from "../executor";', "dashboard/executor.ts"],
    ['import { controls } from "../control-adapter";', "dashboard/control-adapter.ts"],
    ['import type { Lifecycle } from "../lifecycle";', "dashboard/lifecycle.ts"],
  ])("catches a relay that says %s", (text, target) => {
    const relay = readModule("dashboard/remote/relay.ts", text, REPO);
    const world = MODULES.map((module) => (module.file === relay.file ? relay : module));
    expect(breaksBridge(world)).toEqual([`dashboard/remote/relay.ts: ${target}`]);
  });

  // The page follows a relay only on the routes its command table marks as
  // relayed, so that set and the bridge's map must be the same list (spec #607).
  // It lives here, not beside the model: the UI's tsconfig carries no node
  // types, and the bridge module behind RELAY_ROUTES needs them.
  it("relays from the page exactly the routes the bridge relays", () => {
    const relayed = Object.values(COMMAND_ROUTES).filter((route) => route.remote === "relay").map((route) => route.path);
    expect(new Set(relayed)).toEqual(new Set(Object.values(RELAY_ROUTES)));
  });

  // The command relay is the bridge's one POST surface, and its kind-to-route
  // map is the whole of it (spec §5 "Execute"). The map is the route table's
  // command rows, so relay.ts names none of their paths itself; Add agent's
  // start is a command row, not a local-only one, so the fence needs no
  // exception for it.
  it("POSTs only through the relay's closed kind-to-route map", () => {
    expect(RELAY_ROUTES).toEqual({
      control: "/api/control",
      start: "/api/start",
      restart: "/api/restart",
      "stop-now": "/api/stop-now",
      "resume-work": "/api/resume-work",
      "agent-start": "/api/agents/start",
      "mark-read": "/api/notifications/read",
      "eval-start": "/api/evals/start",
      "eval-stop": "/api/evals/stop",
      "eval-set-add": "/api/evals/set/add",
      "eval-set-edit": "/api/evals/set/edit",
      "eval-set-retire": "/api/evals/set/retire",
      "eval-set-check": "/api/evals/set/check",
      "eval-set-keep": "/api/evals/set/keep",
      "eval-inbox-add": "/api/evals/inbox/add",
      "eval-inbox-start": "/api/evals/inbox/start",
      "eval-inbox-dismiss": "/api/evals/inbox/dismiss",
      "eval-improve-propose": "/api/evals/improve/propose",
      "eval-set-calibrate": "/api/evals/set/calibrate",
      "eval-proposal-open-pr": "/api/evals/proposals/open-pr",
      "settings-propose": "/api/settings/project",
      "push-device": "/api/push/devices",
      "harness-update": "/api/harness-update",
    });
    const relay = code("remote/relay.ts");
    // One request with a method of its own, and it is the map's POST; the History read is a GET.
    expect(relay.match(/\bmethod:/g)).toHaveLength(2);
    expect(relay.match(/method: "POST"/g)).toHaveLength(1);
    expect(relay.match(/method: "GET"/g)).toHaveLength(1);
    expect(relay).toMatch(/fetchLocal\(localUrl\(row\), \{\s*method: "POST"/);
    // The one place that URL is made: the kind's own route, under the row's project unless it is the host's.
    expect(relay).toMatch(/const route = RELAY_ROUTES\[row\.kind\];\s*return GLOBAL_COMMANDS\.has\(row\.kind\) \? `\$\{base\}\$\{route\}` : scoped\(row\.project, route\);/);
    expect(relay.match(/\bfetchLocal\(/g)).toHaveLength(2);
    expect(relay).not.toMatch(/["'](PUT|PATCH|DELETE)["']/);
    // Every route it names: the scoped prefix and the History read.
    const named = new Set(relay.match(/\/api[^"'`$]*/g));
    expect([...named].sort()).toEqual(["/api", "/api/p/", "/api/loops/"].sort());
    expect(relay).toMatch(/`\/api\/loops\/\$\{encodeURIComponent\(loopOf\(row\)\)\}\/history`/);
    for (const pattern of LOCAL_ONLY) expect(relay, `relay names ${pattern}`).not.toMatch(pattern);
    // And it spawns nothing.
    expect(importsOf(source("remote/relay.ts"))).not.toContain("node:child_process");
    expect(relay).not.toMatch(/Bun\.(spawn|spawnSync|\$)|\bexec(File)?(Sync)?\(|\bspawn\(/);
  });
});

describe("the intake page's surface (#459)", () => {
  it("is two read-only argv shapes of clerk-intake.ts, served by GET alone", () => {
    expect(INTAKE_SURFACE).toEqual({
      tickets: { script: "clerk/clerk-intake.ts", args: ["--json"] },
      metrics: { script: "clerk/clerk-intake.ts", args: ["--metrics", "--json"] },
    });
    // Whether it can spawn is the import check in "spawns nothing itself"
    // below; this pins that it writes no file of its own.
    expect(source("intake-adapter.ts")).not.toMatch(/writeFile|appendFile/);
    expect(source("intake-group.ts")).not.toMatch(/["'](POST|PUT|PATCH|DELETE)["']/);
  });
});

describe("the declared read surfaces are a closed list", () => {
  type Argv = { script?: string; command?: string; args: readonly string[] };
  // Every argv the runtime, Jav, intake, UsageBar and sleep adapters may run, by name. The
  // guarantee is this list: a surface added to any of the three constants
  // fails the names check first, and the diff names it.
  const declared: Record<string, Argv> = Object.fromEntries([
    ...Object.entries(COMMAND_SURFACE).map(([key, value]) => [`runtime.${key}`, value] as const),
    ...Object.entries(JAV_SURFACE).map(([key, value]) => [`jav.${key}`, value] as const),
    ...Object.entries(INTAKE_SURFACE).map(([key, value]) => [`intake.${key}`, value] as const),
    ...Object.entries(USAGEBAR_SURFACE).map(([key, value]) => [`usagebar.${key}`, value] as const),
    ...Object.entries(PROJECT_SLEEP_SURFACE).map(([key, value]) => [`sleep.${key}`, value] as const),
    ...Object.entries(LEARNINGS_FILE_SURFACE).map(([key, value]) => [`findings.${key}`, value] as const),
    ...Object.entries(CLAUDE_ACCOUNTS_SURFACE).map(([key, value]) => [`accounts.${key}`, value] as const),
    ...Object.entries(PUSH_SURFACE).map(([key, value]) => [`push.${key}`, value] as const),
    ...Object.entries(HARNESS_VERSION_SURFACE).map(([key, value]) => [`harness.${key}`, value] as const),
    ...Object.entries(HARNESS_UPDATE_SURFACE).map(([key, value]) => [`harness.${key}`, value] as const),
    ...Object.entries(PROJECT_REPOS_SURFACE).map(([key, value]) => [`repos.${key}`, value] as const),
    ...Object.entries(AUTOMATIONS_SURFACE).map(([key, value]) => [`automations.${key}`, value] as const),
    ...Object.entries(CONNECTORS_SURFACE).map(([key, value]) => [`connectors.${key}`, value] as const),
    ...Object.entries(PULL_DETAIL_SURFACE).map(([key, value]) => [`pull.${key}`, value] as const),
    ...Object.entries(TICKET_DETAIL_SURFACE).map(([key, value]) => [`ticket.${key}`, value] as const),
    ...Object.entries(TICKET_OPEN_SURFACE).map(([key, value]) => [`ticketOpen.${key}`, value] as const),
  ]);
  const argvOf = ({ script, command, args }: Argv): Argv =>
    script === undefined ? { command, args: [...args] } : { script, args: [...args] };
  // The Jav page's one write: it saves the operator's edited config. It is
  // declared beside the reads so the list stays closed. The project's sleep
  // and wake are the other two: each sets or clears the one sleep marker
  // through `loop/project-sleep.ts`, and touches nothing else. Filing a learning is
  // the last: one named entry through `findings.ts file`, which publishes it.
  // The Claude accounts' five writes edit the host's account registry, an
  // account's limit mark or the project's override, each through one verb of
  // `runners/claude-account.ts`; its `login` writes nothing but opens a terminal on
  // this host, so it is declared with them, never among the reads. The
  // automations' five writes each edit the host's automation store through one
  // verb of `automations.ts`; `run` starts a run detached, which then does what
  // the automation says (a loop control or an agent prompt) — the same things
  // the page's own controls do, under the CLI's rules, never the page's. The
  // connector store's save and remove write or delete a Connector's token in
  // the host store through `connectors/store.ts` (#160). The push devices'
  // four edit the host's device files through `push/push.ts` (#871); its `test`
  // sends one push to each and records how it went. The harness reading's
  // `told` adds one episode to the host's file of what the operator was told
  // (#941), through `loop/harness-version.ts`; the Update button's `update`
  // brings one checkout to its newest merged code and asks the agents on older
  // code to reload, through the command inbox, by `loop/harness-reload.ts`. The repositories' six
  // (#926, #927) change the project file, a repository's marker or a ticket's
  // repository label through `projects/projects.ts`, which refuses what is not
  // safe; with `--dry-run` each only says what it would do.
  const WRITES = [
    "jav.save",
    "sleep.sleep",
    "sleep.wake",
    "findings.file",
    "accounts.add",
    "accounts.remove",
    "accounts.clear",
    "accounts.login",
    "accounts.assign",
    "accounts.unassign",
    "push.register",
    "push.rename",
    "push.choose",
    "push.remove",
    "push.test",
    "harness.told",
    "harness.update",
    "repos.rename",
    "repos.cap",
    "repos.tracker",
    "repos.add",
    "repos.remove",
    "repos.route",
    "repos.addLoop",
    "repos.removeLoop",
    "automations.save",
    "automations.remove",
    "automations.enable",
    "automations.disable",
    "automations.run",
    "connectors.save",
    "connectors.remove",
  ];

  it("names exactly these surfaces", () => {
    expect(Object.keys(declared).sort()).toEqual([
      "accounts.add",
      "accounts.assign",
      "accounts.clear",
      "accounts.login",
      "accounts.remove",
      "accounts.unassign",
      "accounts.view",
      "automations.disable",
      "automations.enable",
      "automations.list",
      "automations.remove",
      "automations.run",
      "automations.save",
      "connectors.remove",
      "connectors.save",
      "connectors.test",
      "connectors.view",
      "findings.file",
      "harness.follow",
      "harness.read",
      "harness.told",
      "harness.update",
      "intake.metrics",
      "intake.tickets",
      "jav.read",
      "jav.save",
      "pull.diff",
      "pull.reviewComments",
      "pull.timeline",
      "pull.view",
      "push.choose",
      "push.register",
      "push.remove",
      "push.rename",
      "push.test",
      "push.view",
      "repos.add",
      "repos.addLoop",
      "repos.cap",
      "repos.remove",
      "repos.removeLoop",
      "repos.rename",
      "repos.route",
      "repos.tracker",
      "runtime.backlogMark",
      "runtime.claims",
      "runtime.following",
      "runtime.frontier",
      "runtime.github",
      "runtime.githubQuota",
      "runtime.journalList",
      "runtime.journalRead",
      "runtime.learningsRemote",
      "runtime.learningsShow",
      "runtime.loopState",
      "runtime.observe",
      "runtime.projectConfig",
      "runtime.pullsMerged",
      "runtime.pullsOpen",
      "runtime.runnerFailure",
      "runtime.timeline",
      "runtime.trackerIssues",
      "runtime.usage",
      "sleep.sleep",
      "sleep.status",
      "sleep.wake",
      "ticket.view",
      "ticketOpen.list",
      "ticketOpen.open",
      "ticketOpen.work",
      "usagebar.cost",
      "usagebar.usage",
    ]);
  });

  it("pins every argv, written out rather than derived from the constants", () => {
    const argv = Object.fromEntries(Object.entries(declared).map(([name, value]) => [name, argvOf(value)]));
    expect(argv).toEqual({
      "runtime.loopState": { script: "loop/loop-state.ts", args: ["status", "--json"] },
      "runtime.observe": { script: "loop/observe.ts", args: ["--json"] },
      "runtime.claims": { script: "claims/claim-lease.ts", args: ["status", "--json"] },
      "runtime.github": {
        command: "gh",
        args: ["issue", "list", "--state", "open", "--limit", "1000", "--json", "number,title,labels,assignees"],
      },
      "runtime.trackerIssues": { script: "tracker/tracker.ts", args: ["list", "--json", "--limit", "1000"] },
      "runtime.pullsOpen": {
        command: "gh",
        args: ["pr", "list", "--state", "open", "--limit", "200", "--json", "number,title,isDraft,headRefName,author,reviewDecision,additions,deletions,updatedAt,closingIssuesReferences,statusCheckRollup,labels,headRefOid"],
      },
      "runtime.pullsMerged": {
        command: "gh",
        args: ["pr", "list", "--state", "merged", "--limit", "300", "--json", "number,closingIssuesReferences,mergedAt"],
      },
      "runtime.projectConfig": { script: "loop/project-config.ts", args: ["--json"] },
      "runtime.usage": { script: "usage/usage.py", args: ["--json", "--no-record"] },
      "runtime.journalList": { command: "git", args: ["ls-tree", "--name-only"] },
      "runtime.journalRead": { command: "git", args: ["cat-file", "--batch"] },
      "runtime.learningsShow": { command: "git", args: ["show"] },
      "runtime.learningsRemote": { command: "git", args: ["remote", "get-url", "origin"] },
      "runtime.timeline": { script: "loop/timeline.ts", args: ["--json"] },
      "runtime.runnerFailure": { script: "runners/runner-failure.ts", args: ["status", "--json"] },
      "runtime.frontier": { script: join("frontier", "next-tasks.ts"), args: ["--dry-run", "--json"] },
      "runtime.following": { script: join("verifier", "following.ts"), args: ["--json"] },
      "runtime.githubQuota": { script: join("frontier", "github-quota.ts"), args: ["--json"] },
      "runtime.backlogMark": { script: join("frontier", "backlog-mark.ts"), args: [] },
      "jav.read": { script: "models/jav.ts", args: ["--json"] },
      // The one write, pinned to its flag so it cannot grow a second verb.
      "jav.save": { script: "models/jav.ts", args: ["--save"] },
      "intake.tickets": { script: "clerk/clerk-intake.ts", args: ["--json"] },
      "intake.metrics": { script: "clerk/clerk-intake.ts", args: ["--metrics", "--json"] },
      "usagebar.usage": { command: "codexbar", args: ["usage", "--format", "json"] },
      "usagebar.cost": { command: "codexbar", args: ["cost", "--format", "json", "--days", "90"] },
      "push.view": { script: "push/push.ts", args: ["view"] },
      // A device and its choices go on stdin; rename, choose and remove add only the device's id.
      "push.register": { script: "push/push.ts", args: ["register"] },
      "push.rename": { script: "push/push.ts", args: ["rename"] },
      "push.choose": { script: "push/push.ts", args: ["choose"] },
      "push.remove": { script: "push/push.ts", args: ["remove"] },
      "push.test": { script: "push/push.ts", args: ["test"] },
      // The read adds only `--start <start.sh>` and one `--worktree <dir>` per loop.
      "harness.read": { script: "loop/harness-version.ts", args: ["--json"] },
      // The same reading with no fetch, while an update goes on.
      "harness.follow": { script: "loop/harness-version.ts", args: ["--json", "--no-fetch"] },
      // It adds only the path of a checkout the last reading named, never one a request does.
      "harness.update": { script: "loop/harness-reload.ts", args: ["--home"] },
      // It adds only `--checkout <path> --commit <sha>`.
      "harness.told": { script: "loop/harness-version.ts", args: ["told"] },
      // Each verb's values go after `--`, so none can be read as an option (`project-repos-adapter.test.ts`).
      "repos.rename": { script: "projects/projects.ts", args: ["rename"] },
      "repos.cap": { script: "projects/projects.ts", args: ["cap"] },
      "repos.tracker": { script: "projects/projects.ts", args: ["tracker"] },
      "repos.add": { script: "projects/projects.ts", args: ["add"] },
      "repos.remove": { script: "projects/projects.ts", args: ["remove"] },
      "repos.route": { script: "projects/projects.ts", args: ["route"] },
      // An agent on or off the project's roster (#927): the name after `--`, the role as one of the known ones.
      "repos.addLoop": { script: "projects/projects.ts", args: ["add-loop"] },
      "repos.removeLoop": { script: "projects/projects.ts", args: ["remove-loop"] },
      "sleep.status": { script: "loop/project-sleep.ts", args: ["status", "--json"] },
      // The two writes, each one verb; a sleep adds only `--why` and `--by dashboard`.
      "sleep.sleep": { script: "loop/project-sleep.ts", args: ["sleep", "--json"] },
      "sleep.wake": { script: "loop/project-sleep.ts", args: ["wake", "--json"] },
      // One entry by slug; the adapter adds only `<slug> --scope <scope>`.
      "findings.file": { script: "review/findings.ts", args: ["file"] },
      "accounts.view": { script: "runners/claude-account.ts", args: ["view", "--json"] },
      "accounts.add": { script: "runners/claude-account.ts", args: ["add"] },
      "accounts.remove": { script: "runners/claude-account.ts", args: ["remove"] },
      "accounts.clear": { script: "runners/claude-account.ts", args: ["clear"] },
      "accounts.login": { script: "runners/claude-account.ts", args: ["login"] },
      "accounts.assign": { script: "runners/claude-account.ts", args: ["assign"] },
      "accounts.unassign": { script: "runners/claude-account.ts", args: ["unassign"] },
      "automations.list": { script: "automations/automations.ts", args: ["list", "--json"] },
      // The five writes, each one verb; the adapter adds only `--id <id>`, and
      // a save's spec goes on stdin, never argv.
      "automations.save": { script: "automations/automations.ts", args: ["save", "--json"] },
      "automations.remove": { script: "automations/automations.ts", args: ["remove", "--json"] },
      "automations.enable": { script: "automations/automations.ts", args: ["enable", "--json"] },
      "automations.disable": { script: "automations/automations.ts", args: ["disable", "--json"] },
      "automations.run": { script: "automations/automations.ts", args: ["run", "--json"] },
      "connectors.view": { script: "connectors/connectors.ts", args: ["--json"] },
      // The host connector store (#160): the adapter adds only the connector
      // id and `--project <id>`; a token goes on stdin, never argv. `test`
      // writes nothing (it asks the vendor), so it stays out of the writes.
      "connectors.test": { script: "connectors/store.ts", args: ["test"] },
      "connectors.save": { script: "connectors/store.ts", args: ["save"] },
      "connectors.remove": { script: "connectors/store.ts", args: ["remove"] },
      // The side panel's PR tab: the adapter appends only the PR number, or
      // the REST path naming it; `gh api` is pinned to GET.
      "pull.view": {
        command: "gh",
        args: [
          "pr",
          "view",
          "--json",
          "number,title,body,url,state,isDraft,author,headRefName,baseRefName,createdAt,updatedAt,mergedAt,closedAt,additions,deletions,changedFiles,reviewDecision,mergeable,mergeStateStatus,labels,assignees,reviewRequests,reviews,latestReviews,comments,commits,files,statusCheckRollup,closingIssuesReferences",
        ],
      },
      "pull.diff": { command: "gh", args: ["pr", "diff", "--color", "never"] },
      "pull.timeline": { command: "gh", args: ["api", "--method", "GET", "--paginate", "--slurp"] },
      "pull.reviewComments": { command: "gh", args: ["api", "--method", "GET", "--paginate", "--slurp"] },
      // The ticket tab: the project's tracker reads one ticket; the adapter appends only its number.
      "ticket.view": { script: "tracker/tracker.ts", args: ["view", "--json", "--history"] },
      // Asks each plugin, then has one open a ticket in the operator's own app; the adapter adds only that plugin's name.
      "ticketOpen.list": { script: "plugins/ticket-openers.ts", args: ["list"] },
      "ticketOpen.open": { script: "plugins/ticket-openers.ts", args: ["open", "--plugin"] },
      // Asks each plugin what is open in its app; it takes no argument.
      "ticketOpen.work": { script: "plugins/ticket-work.ts", args: ["list"] },
    });
    expect(AUTOMATIONS_ID_FLAG).toBe("--id");
    expect(CONNECTOR_STORE_PROJECT_FLAG).toBe("--project");
    expect(PROJECT_SLEEP_FLAGS).toEqual({ why: "--why", until: "--until", by: "--by", byPage: "dashboard" });
    expect(LEARNINGS_FILE_FLAGS).toEqual({ scope: "--scope" });
  });

  it("keeps the Jav save, the sleep, the wake and filing a learning the only entries outside the read set", () => {
    const writes = Object.keys(declared).filter(
      (name) =>
        declared[name]!.args.includes("--save") ||
        ["sleep", "wake", "file", "add", "remove", "clear", "login", "assign", "unassign", "save", "enable", "disable", "run", "register", "rename", "choose", "told", "route", "cap", "tracker", "add-loop", "remove-loop"].includes(
          declared[name]!.args[0]!,
        ) ||
        // By name: a Connector's `test` only reads, and the update's verb is its script.
        name === "push.test" || name === "harness.update",
    );
    expect(writes).toEqual(WRITES);
  });

  it("gives no read surface a mutating verb or flag", () => {
    const MUTATING = [
      "record",
      "claim",
      "renew",
      "abandon",
      "pause",
      "resume",
      "approve",
      "deny",
      "--stop",
      "--event",
      "--stage",
      "--why",
      "--record",
      "--record-external",
      "push",
      "commit",
      "redact",
      "--exit",
      // The frontier's claim, and the tracker's writes.
      "--take-one",
      "edit",
      "create",
      "close",
      "comment",
      "--add-label",
      "--remove-label",
    ];
    for (const [name, { args }] of Object.entries(declared)) {
      if (WRITES.includes(name)) continue;
      for (const verb of MUTATING) {
        expect(args, `${name} names ${verb}`).not.toContain(verb);
      }
    }
  });
});

describe("the adapter's command surface is read-only", () => {
  it("names no mutating ralph command or flag", () => {
    const text = source("adapter.ts");
    for (const literal of [
      '"record"',
      '"claim"',
      '"renew"',
      '"abandon"',
      '"pause"',
      '"resume"',
      '"approve"',
      '"deny"',
      '"--stop"',
      '"--event"',
      '"--stage"',
      '"--why"',
      // usage.py records unless told not to; the adapter only ever reads it.
      '"--record"',
      '"--record-external"',
      '"push"',
      '"commit"',
      // runner-failure's verbs that write or classify; the adapter only ever asks
      // it for status. `redact` runs elsewhere, in the live pane, and only as a
      // filter without `--done` — pinned below.
      '"redact"',
      '"--exit"',
    ]) {
      expect(text).not.toContain(literal);
    }
  });

  it("spawns nothing itself: the runtime, Jav and intake CLIs all run through the executor", () => {
    // Node's spawning needs `node:child_process` by import or `require` (both
    // read by `importsOf`), so pinning that it is absent cannot be out-grown
    // the way a count of call sites can (an aliased or destructured
    // `execFile`). Bun's globals need no import, so they are the one thing
    // still matched by name. The executor is the one module of the read path
    // that may reach `node:child_process`; the CLI reader only drives the port
    // it is handed.
    for (const file of ["adapter.ts", "jav-adapter.ts", "intake-adapter.ts", "project-sleep-adapter.ts", "claude-accounts-adapter.ts", "push-adapter.ts", "project-repos-adapter.ts", "harness-version-adapter.ts", "harness-version.ts", "harness-update-adapter.ts", "connectors-adapter.ts", "pull-detail-adapter.ts", "ticket-detail-adapter.ts", "ticket-open-adapter.ts"]) {
      expect(importsOf(source(file)), file).not.toContain("node:child_process");
      expect(source(file), file).not.toMatch(/Bun\.(spawn|spawnSync|\$)/);
    }
    const spawning = ["adapter.ts", "jav-adapter.ts", "intake-adapter.ts", "project-sleep-adapter.ts", "executor.ts", "cli-read.ts"].filter((file) =>
      importsOf(source(file)).includes("node:child_process"),
    );
    expect(spawning).toEqual(["executor.ts"]);
    expect(source("adapter.ts")).not.toMatch(/writeFileSync|appendFileSync/);
  });

  it("reads the ci-health store and never writes it", () => {
    // The write rule already refuses a write here; this says it for the one
    // store where a write does harm. The store is the
    // doctor's, written under `withStore`'s lock by `ci-doctor/store.ts`; a
    // dashboard write would corrupt a 72-hour window nothing else can rebuild
    // without a full Buildkite scan. Same pin as `usage.ts` above.
    // Pinned as the import line rather than as a list of forbidden symbols:
    // a deny-list
    // cannot be complete — `promises.writeFile`, `createWriteStream`,
    // `copyFileSync` and `truncateSync` are all writes a named-symbol regex
    // would miss. Three read symbols is the whole of what this file may reach,
    // so stating that cannot be out-grown by a new fs API. `readdirSync`
    // joined them for #163: the wait medians come from listing each coder
    // worktree's `.ralph/logs`.
    const text = source("ci-health.ts");
    expect(text).toMatch(/^import \{ readFileSync, readdirSync, statSync \} from "node:fs";$/m);
    expect(text.match(/from "node:fs"/g) ?? []).toHaveLength(1);
  });

  it("reads the speed ledger and the wait results and never writes them", () => {
    // The ledger is every loop's append-only record and the wait results are
    // the supervisor's: the same three read symbols as `ci-health.ts` above,
    // and `realpathSync`, so a worktree reached by a symlink is read once.
    const text = source("ticket-trails.ts");
    expect(text).toMatch(/^import \{ readdirSync, readFileSync, realpathSync, statSync \} from "node:fs";$/m);
    expect(text.match(/from "node:fs"/g) ?? []).toHaveLength(1);
  });

  it("reads claims only: the lease status projection and gh issue list", () => {
    expect(COMMAND_SURFACE.claims.args).toEqual(["status", "--json"]);
    expect(COMMAND_SURFACE.github.args.slice(0, 2)).toEqual(["issue", "list"]);
    for (const verb of ["edit", "create", "close", "comment", "--add-label", "--remove-label", "--add-assignee"]) {
      expect(COMMAND_SURFACE.github.args).not.toContain(verb);
    }
  });

  it("reads the frontier only as a dry run: the flag parser refuses --json without it", () => {
    expect(COMMAND_SURFACE.frontier.args).toEqual(["--dry-run", "--json"]);
    expect(COMMAND_SURFACE.frontier.args).not.toContain("--take-one");
  });

  it("reads the verifier's watch store only as the Following projection", () => {
    expect(COMMAND_SURFACE.following.args).toEqual(["--json"]);
    expect(COMMAND_SURFACE.following.script).toBe(join("verifier", "following.ts"));
  });

  it("reads the timeline and runner failures only as JSON projections", () => {
    expect(COMMAND_SURFACE.timeline.args).toEqual(["--json"]);
    expect(COMMAND_SURFACE.runnerFailure.args).toEqual(["status", "--json"]);
  });

  it("gives the server and the bundling itself no subprocess surface at all", () => {
    expect(source("server.ts")).not.toMatch(/child_process|execFile|spawn/);
    expect(source("build.ts")).not.toMatch(/child_process|execFile|spawn/);
  });

  it("keeps the agent surface to a closed list, with no force: the base branch only ever fast-forwards", () => {
    expect(AGENT_SURFACE.git).toEqual({
      command: "git",
      fetch: ["fetch", "--quiet", "origin"],
      worktreeList: ["worktree", "list", "--porcelain"],
      worktreeAdd: ["worktree", "add"],
      worktreeRemove: ["worktree", "remove"],
      readTree: ["read-tree"],
      hashObject: ["hash-object", "-w", "--"],
      updateIndex: ["update-index", "--add", "--cacheinfo"],
      writeTree: ["write-tree"],
      commitTree: ["commit-tree"],
      push: ["push", "--no-verify", "origin"],
      remoteBranch: ["ls-remote", "--exit-code", "--heads", "origin"],
      status: ["status", "--porcelain"],
      untrackedEnv: ["ls-files", "--others", "-z", "--", ":(glob).env*"],
      isAncestor: ["merge-base", "--is-ancestor", "HEAD"],
      advance: ["checkout", "--detach", "--quiet"],
      // Two of these, HEAD and the base ref, are how a new agent's worktree
      // item compares exactly — `isAncestor` passes a worktree that is merely
      // behind, which is the stale checkout the item exists to catch.
      revParse: ["rev-parse"],
    });
    expect(AGENT_SURFACE.gh).toEqual({
      command: "gh",
      prCreate: ["pr", "create"],
      // A hundred, with the head's repository: a fork's same-named branch is never the roster's.
      prList: ["pr", "list", "--state", "all", "--limit", "100", "--json", "url,state,headRefName,mergeable,statusCheckRollup,isCrossRepository,baseRefName"],
      // A new agent's card merges its roster PR: squash, never `--admin`, so
      // branch protection and the required checks still decide.
      prMerge: ["pr", "merge", "--squash"],
      // Cancelling a new agent closes the roster PR the dashboard opened.
      prClose: ["pr", "close", "--delete-branch"],
      openPrList: ["pr", "list", "--state", "open", "--limit", "100", "--json", "url,state,headRefName"],
      settingsOpenPrList: ["pr", "list", "--state", "open", "--limit", "50", "--json", "number,title,url,state,headRefName,baseRefName,mergedAt", "--search"],
      settingsPrList: ["pr", "list", "--state", "all", "--limit", "20", "--json", "number,title,url,state,headRefName,baseRefName,mergedAt", "--search"],
      // Add agent creates a new loop's labels; cancelling a new agent may
      // delete its own `<name>-*` ones, on request. There is still no
      // `label edit`: an existing label's colour or text is never changed.
      labelList: ["label", "list", "--limit", "200", "--json", "name,color,description"],
      labelCreate: ["label", "create"],
      labelDelete: ["label", "delete", "--yes"],
      // Settings lists the check names a repo reported. `gh api` is pinned to
      // the bare verb: no `--method` or `-f`, so it only ever GETs.
      recentPrHeads: ["pr", "list", "--state", "all", "--limit", "5", "--json", "headRefOid"],
      api: ["api"],
    });
    expect(AGENT_SURFACE.preflight).toEqual({
      script: "loop/preflight.ts",
      labels: "--labels",
      loop: "--loop",
      role: "--role",
      json: "--json",
    });
    // `project-config`'s flags: the roster, verifier, sentinel and project settings
    // edits, each printing the edited file for a PR, never writing it.
    expect(AGENT_SURFACE.config).toEqual({
      script: "loop/project-config.ts",
      json: "--json",
      at: "--at",
      add: "--add-loop",
      remove: "--remove-loop",
      role: "--role",
      setVerifier: "--set-verifier",
      setSentinel: "--set-sentinel",
      setReviewer: "--set-reviewer",
      setProject: "--set-project",
      setConnector: "--set-connector",
      // Sets up a missing verifier or sentinel block (and its roster entry):
      // printed for a PR like every edit here, and refused over a block that exists.
      connectVerifier: "--connect-verifier",
      connectSentinel: "--connect-sentinel",
      // Switches a sentinel off (`enabled: false`), printed for a PR the same way.
      disconnectSentinel: "--disconnect-sentinel",
      loop: "--loop",
    });
    // The sentinel's issue store, read for its panel: `--json` is the CLI's
    // only flag, and the store's writer (`withStore`) is no CLI at all.
    expect(AGENT_SURFACE.sentinel).toEqual({ script: join("sentinel", "issues.ts"), json: "--json" });
    // The reviewer's pull store, read the same way (#293): `--json` is the only flag there too.
    expect(AGENT_SURFACE.reviewer).toEqual({ script: join("reviewer", "pulls.ts"), json: "--json" });
    // Two more read-only JSON projections, for a new agent's readiness: which
    // lineup it would resolve, and whether Jav routes it. Neither flag writes
    // anything — `models.ts --save`/`--validate` and `jav.ts --save` are the
    // write verbs, and neither is in this surface. `--render-prompt` prints
    // the filled prompt to stdout and writes nothing either.
    expect(AGENT_SURFACE.models).toEqual({ script: "models/models.ts", json: "--json", role: "--role", render: "--render-prompt" });
    expect(AGENT_SURFACE.jav).toEqual({ script: "models/jav.ts", json: "--json" });
    // The guide is served as the harness file's own bytes, never as a copy.
    expect(AGENT_SURFACE.guide).toBe("docs/adding-an-agent.md");
    expect(AGENT_SURFACE.nodeModules).toBe("node_modules");
    // The setup record is written only into an agent's own worktree logs (#694).
    expect(AGENT_SURFACE.worktreeSetupRecord).toBe(`${AGENT_SURFACE.logsDir}/worktree-setup.json`);
    // And the list is CLOSED, which per-group pins alone would not say: a new
    // top-level entry is a new thing the dashboard runs or reads, and it has to
    // arrive with a pin of its own rather than inside this one's blind spot.
    expect(Object.keys(AGENT_SURFACE).sort()).toEqual([
      "branchPrefix",
      "config",
      "gh",
      "git",
      "guide",
      "jav",
      "logsDir",
      "loopName",
      "models",
      "nodeModules",
      "preflight",
      "reviewer",
      "sentinel",
      "supervisors",
      "workspaces",
      "worktreeSuffix",
      "worktreeSetupRecord",
      "configPath",
    ].sort());
    // `gh label delete` is the one delete it may name: a new agent's own
    // labels, on request (`labelDelete` above), spelled exactly once. Any
    // other — a branch, a ref, `push --delete` — is still refused by the scan.
    const allowed = 'labelDelete: ["label", "delete", "--yes"]';
    expect(source("agents-adapter.ts").split(allowed)).toHaveLength(2);
    const text = source("agents-adapter.ts").replace(allowed, "");
    for (const literal of ['"--force"', '"-f"', '"reset"', '"clean"', '"stash"', '"-D"', '"delete"']) {
      expect(text).not.toContain(literal);
    }
    // The only directory it deletes is its own scratch dir for a roster commit;
    // the only file, the setup record's temp file a failed write left (#694).
    expect(text.match(/rmSync\(/g)).toEqual(["rmSync(", "rmSync("]);
    expect(text).toContain("rmSync(dir, { recursive: true, force: true })");
    expect(text).toContain("rmSync(temp, { force: true })");
    for (const file of ["agents.ts", "settings-group.ts", "agents-roster-group.ts"]) {
      expect(source(file)).not.toMatch(/child_process|execFile|spawn|node:fs/);
    }
  });

  it("keeps the project registry to its own file, with no subprocess", () => {
    const text = source("projects.ts");
    expect(text).not.toMatch(/child_process|execFile|spawn|appendFileSync|rmSync|process\.kill/);
    // The list is written by the atomic writer alone; the only other file touched is the lock.
    // A dead writer's is moved aside before it is deleted (#1256).
    expect(text.match(/writeSync\(|renameSync\([^)]*\)/g)).toEqual(["writeSync(", "renameSync(temp, file)", "renameSync(lock, moved)"]);
    expect(text.match(/unlinkSync\([^)]*\)/g)).toEqual(["unlinkSync(temp)", "unlinkSync(lock)", "unlinkSync(moved)", "unlinkSync(lock)"]);
    expect(text.match(/writeWhole\([^)]*\)/g)).toEqual(["writeWhole(fd: number, text: string)", "writeWhole(fd, text)", "writeWhole(fd, token)"]);
    expect(text.match(/openSync\([^)]*\)/g)).toEqual(['openSync(temp, "w", 0o644)', 'openSync(lock, "wx")']);
  });

  it("keeps the host settings to their own file, with no subprocess", () => {
    const text = source("host-settings.ts");
    expect(text).not.toMatch(/child_process|execFile|spawn|appendFileSync|rmSync|process\.kill/);
    // One temp file beside the settings, renamed over them; a failed write unlinks only that temp.
    expect(text.match(/writeFileSync\(|renameSync\(|unlinkSync\(/g)).toEqual(["writeFileSync(", "renameSync(", "unlinkSync("]);
    expect(text).toContain('join(base, "ralph", "host-settings.json")');
    expect(text).toContain("writeFileSync(temp,");
    expect(text).toContain("renameSync(temp, file)");
    expect(text).toContain("unlinkSync(temp)");
    expect(source("host-settings-group.ts")).not.toMatch(/node:fs|child_process|spawn/);
  });

  it("lets the usage reader open logs for reading and nothing more", () => {
    const text = source("usage.ts");
    for (const file of ["usage.ts", "usage-worker.ts"]) {
      expect(source(file)).not.toMatch(/child_process|execFile|spawn|writeFileSync|appendFileSync|writeSync|mkdirSync|renameSync|unlinkSync|rmSync/);
    }
    expect(text.match(/openSync\(/g)).toEqual(["openSync("]);
    expect(text).toContain('openSync(path, "r")');
    expect(text.match(/new Worker\(/g)).toEqual(["new Worker("]);
    expect(text).toContain('new Worker(new URL("./usage-worker.ts", import.meta.url))');
  });
});

describe("the feed and the history read records and write only the read mark", () => {
  it("open the loop's records for reading, and write one file in the control directory", () => {
    const text = source("records-adapter.ts");
    expect(text).not.toMatch(/child_process|execFile|spawn|appendFileSync|unlinkSync|rmSync|process\.kill/);
    expect(text.match(/openSync\(\s*path,\s*"r"\s*\)/g)).toEqual(['openSync(path, "r")']);
    // Every write is in markRead: the read mark, and the control directory's own .gitignore.
    const writes = text.slice(text.indexOf("markRead: (through)"));
    expect(text.match(/writeFileSync\(|renameSync\(|mkdirSync\(/g)?.length).toBe(writes.match(/writeFileSync\(|renameSync\(|mkdirSync\(/g)?.length);
    expect(RECORDS_SURFACE.readMark.path.startsWith(`${RECORDS_SURFACE.readMark.dir}/`)).toBe(true);
    expect(RECORDS_SURFACE.readMark.dir).toBe(CONTROL_SURFACE.inbox.dir);
  });

  it("keep the projection and the routes free of any file, process or CLI", () => {
    expect(source("records.ts")).not.toMatch(/node:|child_process|spawn|readFileSync/);
    expect(source("records-group.ts")).not.toMatch(/node:|child_process|spawn|RALPH_|\.ts["']/);
  });
});

describe("the loop reconciler's command surface", () => {
  const text = source("reconcile.ts");
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

  it("is one command: push-notification's push, with the four variables that attribute it", async () => {
    expect(RECONCILE_SURFACE).toEqual({
      push: {
        script: "loop/push-notification.ts",
        args: ["push"],
        kinds: {
          restarted: "loop-restarted",
          capped: "loop-restart-capped",
          retried: "loop-retried",
          retryCapped: "loop-retry-capped",
          migrationStalled: "migration-applied-stalled",
          harnessBehind: "harness-behind",
        },
        env: { root: "RALPH_STATE_ROOT", project: "RALPH_PROJECT_ID", loop: "RALPH_LOOP_NAME", run: "RALPH_RUN_ID" },
      },
      // The migration watchdog's two reads (#434): read-only `gh`, nothing that writes.
      gh: {
        command: "gh",
        label: "migration-applied",
        list: ["pr", "list", "--state", "open", "--label", "migration-applied", "--json", "number,title,url"],
        events: [
          "api",
          "--paginate",
          "repos/{owner}/{repo}/issues/{number}/events",
          "--jq",
          '.[] | select(.event == "labeled" and .label.name == "migration-applied") | .created_at',
        ],
      },
      watchdog: { run: "migration-watchdog" },
      harness: { run: "harness-version" },
    });
    expect(NOTIFICATION_KINDS as readonly string[]).toContain("migration-applied-stalled");
    // Every kind is the harness's own, so the feed and the page know them.
    for (const kind of Object.values(RECONCILE_SURFACE.push.kinds)) {
      expect(NOTIFICATION_KINDS as readonly string[]).toContain(kind);
    }
    const recorder = createRecordingExecutor({ fallback: { status: 0, stdout: "", stderr: "" } });
    await createReconcileAdapter({ cliDir: "/h", bunPath: "bun", env: {}, exec: recorder.exec }).push({
      kind: RECONCILE_SURFACE.push.kinds.restarted,
      occurrence: "loop-restarted:p:ralph:2026-10-20T12:00:00.000Z",
      subject: "s",
      body: "b",
      priority: "normal",
      worktree: "/w/loop",
      project: "p",
      loop: "ralph",
      run: "ralph-run-dead",
    });
    expect(recorder.calls).toHaveLength(1);
    const { invocation } = recorder.calls[0]!;
    expect(invocation.args.slice(0, 2)).toEqual(["/h/loop/push-notification.ts", "push"]);
    expect(invocation.cwd).toBe("/w/loop");
    expect(invocation.env[RECONCILE_SURFACE.push.env.root]).toBe("/w/loop");
    expect(invocation.env[RECONCILE_SURFACE.push.env.run]).toBe("ralph-run-dead");
    // The one `push-notification` verb it may ever name. `record`, `claim`,
    // `finalize` and `reserve` are the loop's own.
    expect(code.match(/"loop\/push-notification\.ts"/g)).toHaveLength(1);
    for (const verb of ['"record"', '"claim"', '"finalize"', '"reserve"', '"observation"']) {
      expect(code).not.toContain(verb);
    }
  });

  it("spawns nothing, writes nothing, and signals nothing of its own", () => {
    // The restart is `start.sh` through the start route's own path; the
    // reconciler itself may not reach a process or the disk.
    expect(code).not.toMatch(/child_process|spawn|execFile|(?<![.\w])exec\(|process\.kill/);
    expect(code).not.toMatch(/node:fs|readFileSync|writeFileSync|appendFileSync|mkdirSync|rmSync|unlinkSync/);
    // And it names no start of its own: `start.sh` is the lifecycle adapter's,
    // and `gatedStart` is the ONE way in. `./lifecycle` is imported for
    // `readRecord`, so without these a later edit could call `start`,
    // `resumeWork`, `restartToApply` or the lifecycle adapter's own `start()`
    // directly and step around the new-agent gate with this file still green
    // — the same pin `chat-fix.ts` carries below.
    expect(code).not.toContain("start.sh");
    expect(code.match(/gatedStart\(/g)).toHaveLength(1);
    expect(code).not.toMatch(/(?<![.\w])start\(|lifecycle\.start\(|resumeWork|restartToApply|startAgent/);
    // `readRecord` is the one other thing it may take from `./lifecycle`: the
    // unconfirmed stop a new supervisor would adopt.
    expect(code.match(/readRecord\(/g)).toHaveLength(1);
  });
});

describe("the Create with agent chat's adapter (#167)", () => {
  it("runs exactly a fetch of main, a mkdir of the clones' root, a shared clone on a new branch from origin/main, bun install, and the lineup read", () => {
    expect(CONNECTOR_CHAT_SURFACE).toEqual({
      git: {
        command: "git",
        fetch: ["fetch", "--quiet", "origin", "main"],
        clone: ["clone", "--quiet", "--shared", "--no-checkout"],
        fetchBase: ["fetch", "--quiet"],
        base: "refs/remotes/origin/main",
        checkout: ["checkout", "--quiet", "--no-track", "-b"],
        head: "FETCH_HEAD",
        originUrl: ["remote", "get-url", "origin"],
        setOrigin: ["remote", "set-url", "origin"],
      },
      mkdir: { command: "mkdir", args: ["-p"] },
      install: ["install", "--frozen-lockfile"],
      models: { script: "models/models.ts", json: "--json" },
    });
  });

  it("writes no file of its own and spawns nothing but through its executor", () => {
    const code = source("connector-chat-adapter.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    // `config.exec(` is the executor; a bare `exec(` would be its own process.
    expect(code).not.toMatch(/(?<![.\w])(writeFile|appendFile|mkdir|rm|rmdir|unlink|rename|copyFile|spawn|execFile|exec)(Sync)?\s*\(/);
    expect(code).not.toMatch(/node:(fs|child_process)/);
  });
});

describe("the unblocker chat's command surface", () => {
  const text = source("chat.ts");
  // The prose says what the module refuses to do, so it names the very flags
  // and APIs the assertions below forbid; they judge the code.
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

  /** A linked loop worktree, as the sandbox is drawn around one. */
  const ROOTS: SandboxRoots = {
    worktree: "/w/loop",
    harness: "/h",
    gitDirs: { own: "/r/.git/worktrees/loop", common: "/r/.git" },
    tmp: "/tmp/ralph-chat-c1",
    tools: ["/home/u/.bun"],
  };

  it("pins Ask's OS sandbox: fail closed, reads only its roots, no writes, no network", () => {
    const settings = JSON.parse(askSettings(["Read(~/.ssh/**)"], ROOTS)) as { sandbox: unknown };
    expect(settings.sandbox).toEqual({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: ["gh issue view *", "gh pr view *", "gh pr checks *", "bun /h/ci/bk-log.ts *", "bun /h/tracker/tracker.ts view *"],
      filesystem: {
        denyRead: ["/tmp", "/var/tmp", "/dev/shm", "/run/user"],
        allowRead: ["/w/loop", "/h", "/r/.git", "/r/.git/worktrees/loop", "/tmp/ralph-chat-c1"],
        allowWrite: ["/tmp/ralph-chat-c1"],
        // Not the worktree root: bwrap writes its mask files there (probed).
        denyWrite: ["/h", "/r/.git", "/r/.git/worktrees/loop", "/w/loop/.git"],
      },
      network: { allowedDomains: [] },
    });
    // The commands that leave the sandbox are exactly the allowlist's gh and
    // bk-log reads: never a git command, never anything the allowlist lacks.
    expect(ASK_UNSANDBOXED("/h").map((pattern) => `Bash(${pattern.replace(/ \*$/, ":*")})`)).toEqual(
      ASK_MODE.allowed("/h").filter((rule) => !rule.startsWith("Bash(git ")),
    );
    // The deny lists are still there under it, as the second layer.
    const both = JSON.parse(askSettings(["Read(~/.ssh/**)"], ROOTS)) as { permissions: { deny: string[]; blockReadsOutsideWorkingDirectories: boolean } };
    expect(both.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    expect(both.permissions.deny).toEqual(expect.arrayContaining(["Read(~/.ssh/**)", "Read(**/.env*)", "Bash(grep *)"]));
    // And the allowlist's one write — `git log --output=<file>`, probed to
    // write into the worktree — is denied, since the sandbox cannot make the
    // worktree root read-only.
    expect(ASK_WRITE_FLAGS).toEqual(["Bash(*--output*)"]);
    expect(both.permissions.deny).toContain("Bash(*--output*)");
  });

  it("pins Fix's OS sandbox: fail closed, writes only the worktree, its git dir and temp, no network", () => {
    const settings = JSON.parse(fixSettings(["Read(~/.ssh/**)", "Bash(git push *)"], ROOTS)) as {
      sandbox: unknown;
      permissions: { deny: string[] };
    };
    expect(settings.sandbox).toEqual({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      filesystem: {
        denyRead: ["/tmp", "/var/tmp", "/dev/shm", "/run/user"],
        // The harness too: the executor guard's shims lead a Fix turn's PATH.
        allowRead: ["/w/loop", "/h", "/r/.git", "/r/.git/worktrees/loop", "/tmp/ralph-chat-c1", "/home/u/.bun"],
        allowWrite: ["/r/.git/worktrees/loop", "/tmp/ralph-chat-c1"],
      },
      network: { allowedDomains: [] },
    });
    // No command leaves a Fix turn's sandbox.
    expect(settings.sandbox).not.toHaveProperty("excludedCommands");
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Bash(git push *)", "Read(**/.env*)", "Bash(cat *)"]));
  });

  it("runs every turn with the sandbox's shell and private temp dir, and withholds a turn the CLI would not sandbox", () => {
    expect(sandboxEnv(ROOTS)).toEqual({
      CLAUDE_CODE_SHELL: "/bin/bash",
      CLAUDE_CODE_TMPDIR: "/tmp/ralph-chat-c1",
      BUN_TMPDIR: "/tmp/ralph-chat-c1",
    });
    expect(chatTmpDir("c1")).toBe("/tmp/ralph-chat-c1");
    expect(code).toContain("this.deps.claude(args, chat.loop.worktree, mode, sandboxEnv(roots))");
    expect(SANDBOX.unavailable.test("Error: sandbox required but unavailable: sandbox is enabled but dependencies are missing")).toBe(true);
  });

  it("finds a linked worktree's git dirs, and bun's install root", () => {
    const files: Record<string, string> = {
      "/w/loop/.git": "gitdir: /r/.git/worktrees/loop\n",
      "/r/.git/worktrees/loop/commondir": "../..\n",
    };
    const io = {
      readFileSync: (path: string) => {
        if (path in files) return files[path]!;
        throw new Error("ENOENT");
      },
      readdirSync: () => [],
    } as unknown as Parameters<typeof gitDirsOf>[1];
    expect(gitDirsOf("/w/loop", io)).toEqual({ own: "/r/.git/worktrees/loop", common: "/r/.git" });
    // A main checkout's `.git` is a directory, inside the worktree already.
    expect(gitDirsOf("/elsewhere", io)).toEqual({ own: null, common: null });
    expect(toolRootsOf("/home/u/.bun/bin/bun")).toEqual(["/home/u/.bun"]);
    expect(toolRootsOf("/usr/bin/bun")).toEqual(["/usr"]);
    expect(toolRootsOf("bun")).toEqual([]);
  });

  it("runs `claude` and the live pane's redactor, and nothing else", () => {
    // Two spawns: `claude` here, and `createRedactor`'s inside
    // `iteration-output.ts` — reached by import rather than re-declared, so
    // there is one definition of the filter the dashboard trusts.
    expect(code.match(/\bspawn\(/g)).toEqual(["spawn("]);
    expect(CHAT_COMMAND.bin).toBe("claude");
    expect(code).not.toContain('"--done"');
  });

  it("pins the argv that refuses rather than prompts", () => {
    // Probed against the CLI: `dontAsk` denies whatever no allow rule names,
    // `--permission-prompts none` denies whatever would still have prompted,
    // and `--setting-sources ""` stops the loop worktree's own
    // `.claude/settings.json` being loaded over the mode's rules. Drop any
    // one of them and an Ask turn either hangs on a prompt nobody can answer
    // or takes the loop's settings, so all are pinned by value.
    expect(CHAT_COMMAND.args).toEqual([
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "dontAsk",
      "--permission-prompts",
      "none",
      "--strict-mcp-config",
      "--setting-sources",
      "",
    ]);
    expect(commandArgs("ask")).toEqual(CHAT_COMMAND.args);
    // The executor's bypass has no business in Ask: a chat is a conversation.
    // It is spelt exactly once, in Fix's flags (#254), which only
    // `commandArgs("fix")` reaches and the routes gate on a stopped loop.
    expect(CHAT_COMMAND.args.join(" ")).not.toContain("dangerously");
    // Twice since #167: Fix's flags, and a Create with agent chat's, which are
    // a loop orchestrator's and only `createArgs` reaches.
    expect(code.match(/dangerously/g)).toEqual(["dangerously", "dangerously"]);
    expect(code).toMatch(/fix: \[\s*"--output-format",\s*"stream-json",\s*"--verbose",\s*"--dangerously-skip-permissions"/);
    expect(code).toMatch(/create: \[\s*"--output-format",\s*"stream-json",\s*"--verbose",\s*"--dangerously-skip-permissions",\s*"--strict-mcp-config"/);
    expect(code.match(/CHAT_COMMAND\.create/g)).toHaveLength(1);
    expect(code).not.toContain("bypassPermissions");
    expect(code).not.toContain("acceptEdits");
  });

  it("pins Fix mode to the loop's claude executor's own flags, settings and environment", () => {
    // The flags `runners/delegate.sh` gives the executor, by value, and read off the
    // script itself so the two cannot drift: one more flag here is a reach the
    // loop's own executor does not have.
    expect(commandArgs("fix")).toEqual(CHAT_COMMAND.fix);
    expect(CHAT_COMMAND.fix).toEqual([
      "--output-format",
      "stream-json",
      "--verbose",
      "--dangerously-skip-permissions",
      "--strict-mcp-config",
      "--setting-sources",
      "project",
    ]);
    const delegate = readFileSync(join(HERE, "..", "runners/delegate.sh"), "utf8");
    const invocation = delegate.slice(delegate.indexOf("    claude -p \\"), delegate.indexOf('"${SESSION_ARGS[@]}"'));
    for (const flag of [
      '--settings "${RALPH_HOME}/runners/claude-executor-settings.json" \\',
      "--dangerously-skip-permissions \\",
      "--strict-mcp-config \\",
      "--setting-sources project \\",
      "--output-format stream-json --verbose \\",
    ]) {
      expect(invocation).toContain(flag);
    }
    // And the executor is given no other permission flag the chat lacks.
    expect(invocation).not.toMatch(/--permission-mode|--allowedTools|--add-dir|--tools/);
    // Nothing but the settings: no mounted-tool list, no allowlist, no second root.
    const executor = executorDenies(readFileSync(join(HERE, "..", EXECUTOR_SETTINGS), "utf8"));
    expect(modeArgs("fix", "/h", executor, ROOTS)).toEqual(["--settings", fixSettings(executor, ROOTS)]);
    // The environment is the executor's allowlist, as `runners/delegate.sh` builds it.
    for (const name of EXECUTOR_ENV.passthrough) expect(delegate).toMatch(new RegExp(`for passthrough in [^\\n]*\\b${name}\\b`));
    expect(delegate).toContain('EXECUTOR_PATH="${RALPH_HOME}/executor-guard/bin:${PATH}"');
    expect(EXECUTOR_ENV.guard).toBe("executor-guard/bin");
  });

  it("denies, in a Fix turn, everything the executor denies, and Ask's secret paths and shell readers too", () => {
    const text = readFileSync(join(HERE, "..", EXECUTOR_SETTINGS), "utf8");
    const all = (JSON.parse(text) as { permissions: { deny: string[] } }).permissions.deny;
    expect(executorDenies(text)).toEqual(all);
    const settings = JSON.parse(fixSettings(all, ROOTS)) as { permissions: { deny: string[]; blockReadsOutsideWorkingDirectories: boolean } };
    expect(settings.permissions.deny).toEqual(expect.arrayContaining([...all, ...CHAT_READ_DENY]));
    for (const rule of ["Bash(git push *)", "Bash(gh *)", "Bash(curl *)", "Agent", "WebFetch", "Read(~/.ssh/**)"]) {
      expect(settings.permissions.deny).toContain(rule);
    }
    // The executor's rails deny no shell reader, and a Fix turn's output goes
    // to a browser: Ask's `grep -r SECRET .` hole stays closed here too.
    for (const reader of SHELL_READERS) expect(settings.permissions.deny).toContain(`Bash(${reader} *)`);
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    // And it refuses a file it cannot vouch for, as Ask's reader does.
    expect(() => executorDenies("{}")).toThrow(/no permissions.deny/);
    expect(() => executorDenies('{"permissions":{"deny":["Bash(gh *)"]}}')).toThrow(/denies no Read/);
  });

  it("pins Ask mode to #253's command allowlist, file tools confined to two roots, and every edit refused", () => {
    // The command allowlist is the ticket's, verbatim, with `$RALPH_HOME`
    // expanded. Read, Grep and Glob are deliberately NOT on it: a bare allow
    // rule lets them read anywhere (probed: `/etc/hostname`), while without
    // one `dontAsk` confines them to the cwd and `--add-dir`. One more rule
    // here is one more thing an operator's chat can do in a loop's checkout,
    // so a change to it has to change this test too.
    const args = modeArgs("ask", "/h", ["Read(~/.ssh/**)"], ROOTS);
    expect(args.slice(0, -1)).toEqual([
      "--tools",
      "Read,Grep,Glob,Bash",
      "--add-dir",
      "/h",
      "--allowedTools",
      "Bash(gh issue view:*)",
      "Bash(gh pr view:*)",
      "Bash(gh pr checks:*)",
      "Bash(git log:*)",
      "Bash(git diff:*)",
      "Bash(git show:*)",
      "Bash(bun /h/ci/bk-log.ts:*)",
      // A Linear or Jira ticket's read, through the project's tracker (#339).
      "Bash(bun /h/tracker/tracker.ts view:*)",
      "--disallowedTools",
      "Edit,Write,NotebookEdit",
      "--settings",
    ]);
    expect(args.at(-1)).toBe(askSettings(["Read(~/.ssh/**)"], ROOTS));
    // No editing tool is even mounted.
    for (const tool of ["Edit", "Write", "NotebookEdit"]) expect(ASK_MODE.tools.split(",")).not.toContain(tool);
    // Every turn runs a mode: the argv is built from the pinned flags and the
    // mode's, with nothing between them.
    expect(text).toContain("const args = [\"-p\", ...commandArgs(mode), ...modeArgs(mode, this.harness, executor, roots)]");
  });

  it("denies, in an Ask turn, every Read path the executor denies, and more", () => {
    // Read at run time from the executor's own file, so the two cannot drift;
    // this pins that the reading really yields that file's whole Read list.
    const executor = JSON.parse(readFileSync(join(HERE, "..", EXECUTOR_SETTINGS), "utf8")) as { permissions: { deny: string[] } };
    const executorReads = executor.permissions.deny.filter((rule) => rule.startsWith("Read("));
    expect(executorReadDenies(readFileSync(join(HERE, "..", EXECUTOR_SETTINGS), "utf8"))).toEqual(executorReads);
    for (const rule of ["Read(~/.ssh/**)", "Read(~/.config/**)", "Read(~/.doppler/**)", "Read(~/.claude/**)", "Read(~/.netrc)"]) {
      expect(executorReads).toContain(rule);
    }

    const settings = JSON.parse(askSettings(executorReads, ROOTS)) as {
      permissions: { deny: string[]; blockReadsOutsideWorkingDirectories: boolean };
    };
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    expect(settings.permissions.deny).toEqual(expect.arrayContaining([...executorReads, ...CHAT_READ_DENY]));
    // The secrets the coordinator named: dotenv files, and the aws, gcloud,
    // gh and doppler config dirs (the last three under the executor's
    // `~/.config/**` and `~/.doppler/**`).
    for (const rule of ["Read(**/.env*)", "Read(~/.aws/**)"]) expect(settings.permissions.deny).toContain(rule);
    // Every shell reader the CLI would otherwise approve on its own, in all
    // three spellings, and none of the ticket's allowed prefixes among them.
    for (const reader of ["cat", "grep", "rg", "sed", "awk", "xargs", "find", "git grep", "git cat-file"]) {
      for (const spelling of [`Bash(${reader} *)`, `Bash(${reader}:*)`, `Bash(${reader})`]) {
        expect(settings.permissions.deny).toContain(spelling);
      }
    }
    for (const allowed of ASK_MODE.allowed("/h")) expect(settings.permissions.deny).not.toContain(allowed);
    expect(SHELL_READERS).not.toContain("git log");
    expect(SHELL_READERS).not.toContain("git show");
    expect(SHELL_READERS).not.toContain("git diff");
    expect(SHELL_READERS).not.toContain("gh");
  });

  it("refuses to read the executor's rails it cannot vouch for", () => {
    expect(() => executorReadDenies("{not json")).toThrow();
    expect(() => executorReadDenies("{}")).toThrow(/no permissions.deny/);
    expect(() => executorReadDenies('{"permissions":{"deny":["Bash(gh *)"]}}')).toThrow(/denies no Read/);
  });

  it("keeps the operator's text out of the argv", () => {
    // `-p` takes its prompt from stdin, so a message beginning with a dash is
    // a message and not an option. The `-p` the module passes is the LAST
    // argv element before the pinned flags, with no text beside it.
    expect(text).toContain('const args = ["-p", ...commandArgs(mode)');
    expect(CHAT_COMMAND.args).not.toContain("-p");
    expect(CHAT_COMMAND.fix).not.toContain("-p");
  });

  it("bounds the handback's draft turn, on top of the mode's rails and never in their place", () => {
    // One reply with no tool loop, and a spend cap: the draft (#255) is a
    // summary, and nothing in its flags may widen what the mode allows.
    expect(CHAT_DRAFT.args).toEqual(["--max-turns", "1", "--max-budget-usd", "1"]);
    expect(code).toContain("if (draft) args.push(...CHAT_DRAFT.args);");
    expect(code.indexOf("if (draft) args.push(...CHAT_DRAFT.args);")).toBeGreaterThan(
      code.indexOf('const args = ["-p", ...commandArgs(mode), ...modeArgs(mode, this.harness, executor, roots)]'),
    );
  });

  it("writes only the transcript, and only by appending", () => {
    // A chat writes one file in a loop's checkout — `chat-<id>.jsonl`, its own
    // — and the module may reach no other write API.
    expect(code.match(/appendFileSync/g)?.length).toBeGreaterThan(0);
    // `exec(` is spelt with a negative lookbehind: this module matches
    // regexes with `RegExp.exec`, and only a BARE `exec(` is a subprocess.
    expect(code).not.toMatch(/writeFileSync|writeSync|mkdirSync|renameSync|unlinkSync|rmSync|truncateSync|ftruncate|execFile|(?<![.\w])exec\(/);
    expect(code).toMatch(/chat-\$\{id\}\.jsonl/);
  });

  it("names no mutating ralph command", () => {
    for (const literal of ['"record"', '"claim"', '"push"', '"commit"', '"--event"', '"--stop"', '"redact"']) {
      expect(code).not.toContain(literal);
    }
  });

  it("builds the turn's end marker from a nonce, never from anything on disk", () => {
    // #253 gives an agent Read over the loop's worktree, where the chat id is
    // a filename. A marker derived from it would be a marker an agent could
    // forge, ending a turn early with a second then accepted over the first's
    // still-running process.
    expect(text).toMatch(/nonce = `\\u0001ralph-chat-\$\{process\.pid\}-\$\{Date\.now\(\)\}-\$\{Math\.random/);
    expect(text).toContain("line === chat.endMarker");
  });
});

describe("Unblock & resume's command surface", () => {
  const text = source("chat-handback-adapter.ts");
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

  it("is a closed list: one ticket read, one comment, one label removal, and the journal publisher", async () => {
    expect(HANDBACK_SURFACE).toEqual({
      gh: { command: "gh", view: ["issue", "view"], fields: "comments,labels", comment: ["issue", "comment"], unlabel: ["issue", "edit"] },
      tracker: { script: "tracker/tracker.ts", view: ["view"], comment: ["comment"], unlabel: ["label", "remove"] },
      publish: { script: "records/publish-journal.ts" },
      drafts: ".ralph/logs",
    });
    const recorder = createRecordingExecutor({ fallback: { status: 0, stdout: "", stderr: "" } });
    const adapter = createHandbackAdapter({ cliDir: "/h", root: "/w", loop: "ralph", bunPath: "bun", env: {}, exec: recorder.exec });
    await adapter.readIssue(7);
    // The body and the label each travel as ONE `--flag=value` argument.
    await adapter.comment(7, "-- not a flag");
    await adapter.unlabel(7, "ralph-blocked");
    await adapter.publish("/w/.ralph/logs/journal-draft-x.md", null);
    expect(recorder.calls).toHaveLength(4);
    const [view, comment, unlabel, publish] = recorder.calls.map((call) => call.invocation);
    expect(view!.args).toEqual(["issue", "view", "7", "--json", "comments,labels"]);
    expect(comment!.args).toEqual(["issue", "comment", "7", "--body=-- not a flag"]);
    expect(unlabel!.args).toEqual(["issue", "edit", "7", "--remove-label=ralph-blocked"]);
    expect(publish!.args).toEqual(["/h/records/publish-journal.ts", "--draft", "/w/.ralph/logs/journal-draft-x.md", "--issue", "none"]);
    // The harness is named, never left to the script's own location.
    expect(publish!.env[PUBLISH_ENV.home]).toBe("/h");
  });

  it("reads and writes a Linear or Jira ticket through tracker.ts, the comment on stdin (#339)", async () => {
    const root = mkdtempSync(join(tmpdir(), "handback-keyed-"));
    try {
      mkdirSync(join(root, ".ralph"));
      writeFileSync(join(root, ".ralph", "config.json"), JSON.stringify({ tracker: { kind: "linear", team: "AND", workspace: "acme" } }));
      const recorder = createRecordingExecutor({ fallback: { status: 0, stdout: "", stderr: "" } });
      const adapter = createHandbackAdapter({ cliDir: "/h", root, loop: "ralph", bunPath: "bun", env: {}, exec: recorder.exec });
      await adapter.readIssue(7);
      await adapter.comment(7, "-- not a flag");
      await adapter.unlabel(7, "ralph-blocked");
      expect(recorder.calls).toHaveLength(3);
      const [view, comment, unlabel] = recorder.calls.map((call) => call.invocation);
      expect(view).toMatchObject({ command: "bun", args: ["/h/tracker/tracker.ts", "view", "7", "--json"] });
      expect(comment!.args).toEqual(["/h/tracker/tracker.ts", "comment", "7", "--body-file", "-"]);
      expect(comment!.input).toBe("-- not a flag");
      expect(unlabel!.args).toEqual(["/h/tracker/tracker.ts", "label", "remove", "7", "ralph-blocked"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("spawns nothing itself, writes only the draft, and labels nothing but by removal", () => {
    expect(code).not.toMatch(/child_process|spawn|execFile|(?<![.\w])exec\(/);
    expect(code.match(/writeFileSync/g)).toEqual(["writeFileSync", "writeFileSync"]);
    expect(code).not.toMatch(/rmSync|unlinkSync|renameSync|appendFileSync/);
    expect(code).not.toMatch(/--add-label|"close"|"delete"|"lock"|"pr"/);
    // The sequence names no command of its own: only the adapter does.
    const sequence = source("chat-handback.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(sequence).not.toMatch(/node:|child_process|spawn|"gh"|publish-journal/);
  });
});

describe("the live output pane is read-only", () => {
  const text = source("iteration-output.ts");

  it("runs only the harness's redactor, as a filter that writes no file", () => {
    expect(REDACT_COMMAND).toEqual({ script: "runners/runner-failure.ts", args: ["redact"] });
    expect(text.match(/\bspawn\(/g)).toEqual(["spawn("]);
    // `--done` is the one flag that makes the filter touch the disk.
    expect(text).not.toContain('"--done"');
    expect(text).not.toMatch(/execFile|exec\(|writeFileSync|appendFileSync|writeSync|mkdirSync|renameSync|unlinkSync|rmSync|truncateSync|ftruncate/);
  });

  it("opens logs for reading only, and feeds the filter from nothing but them", () => {
    expect(text.match(/openSync\(/g)).toEqual(["openSync("]);
    expect(text).toContain('io.openSync(path, "r")');
    // The one write is into the filter's stdin, through `feed`.
    expect(text.match(/stdin\.write\(/g)).toEqual(["stdin.write("]);
    expect(text).not.toMatch(/\bRequest\b|\brequest\.|\.json\(\)|\.text\(\)/);
  });

  it("signals only the filter it started", () => {
    expect(text.match(/\.kill\(/g)).toEqual([".kill("]);
    expect(text).toContain('child.kill("SIGTERM")');
    expect(text).not.toMatch(/process\.kill|pkill|SIGKILL/);
  });

  it("serves the pane over GET only, starting no follower for any other method", async () => {
    const read = vi.fn(async () => runtimeFor("ralph"));
    const output = vi.fn(() => ({ stop: () => undefined }));
    const handler = createHandler({ adapter: { read }, shell: "", clock: () => ({ nowMs: 0 }), output });
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await handler(
        new Request("http://127.0.0.1/api/loops/ralph/output", { method, body: "echo hi\n" }),
      );
      expect(response.status).toBe(405);
    }
    expect(read).not.toHaveBeenCalled();
    expect(output).not.toHaveBeenCalled();
  });
});

describe("the shell polls without overlapping", () => {
  it("leaves every shell read to the Query layer, which never polls on an interval", () => {
    // `setInterval` would stack a second adapter read on top of a slow one,
    // multiplying subprocesses and letting responses render out of order. The
    // rule lives in query-reads.ts, the only read layer since #738, and is
    // tested there ("never overlaps a slow read with the next one"). This
    // pins that the shell keeps no poll loop or GET of its own that could
    // route around it, and that the layer polls on no interval.
    const shell = readFileSync(join(HERE, "ui", "app.tsx"), "utf8");
    expect(shell).not.toContain("setInterval(");
    expect(shell).not.toContain("usePolled");
    expect(shell).not.toContain("fetch(");
    const queryReads = readFileSync(join(HERE, "ui", "query-reads.ts"), "utf8");
    expect(queryReads).not.toContain("setInterval(");
    // The deleted store must not come back beside it as a second layer.
    expect(existsSync(join(HERE, "ui", "read-store.ts")), "ui/read-store.ts is back").toBe(false);
  });

  it("leaves every view's GET to the Query layer, keeping only its writes (#614)", () => {
    // The GETs belong to the read layer (#614, the Query layer since #738): a
    // view that fetched one of its own would route around the layer's sharing (one read per URL however
    // many panels show it) and its no-overlap rule. A view keeps its POSTs,
    // so every `fetch(` left in one must name a write method. Comments are dropped
    // so a docstring that mentions a read does not count as one.
    const views = ["factory.tsx", "lineup.tsx", "verifier.tsx", "jav.tsx", "agent-guide.tsx", "setup.tsx", "add-project.tsx"];
    for (const view of views) {
      const code = readFileSync(join(HERE, "ui", view), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      const calls = code.split("fetch(").slice(1);
      for (const call of calls) expect(call.slice(0, 300), `a GET left in ui/${view}`).toMatch(/method:\s*"(POST|PUT|PATCH|DELETE)"/);
    }
    // The factory floor polls through the Query layer alone: no fetch and no timer of its own.
    const factory = readFileSync(join(HERE, "ui", "factory.tsx"), "utf8");
    expect(factory).not.toContain("fetch(");
    expect(factory).not.toContain("setTimeout(");
  });
});

describe("the control surface is the documented one", () => {
  it("writes commands only into the loop's local inbox, and names no Orca verb", () => {
    expect(CONTROL_SURFACE.inbox.path).toBe(".ralph/control/inbox");
    expect([...DISPATCH_ACTIONS]).toEqual([
      "pause",
      "resume",
      "stop",
      "approve",
      "deny",
      "arm-gate",
      "disarm-gate",
      "retry",
      "abandon",
      "release",
      "retry-phase",
    ]);
    // The one poll the page runs: an operator's, recovery commands only, never `--supervised`.
    expect(CONTROL_SURFACE.recoveryPoll.args).toEqual(["poll", "--only", "retry,abandon,release"]);
    expect(CONTROL_SURFACE.recoveryPoll.env.plugins).toBe("RALPH_PLUGINS");
    expect(CONTROL_SURFACE.recoveryPoll.lock).toEqual({ command: "flock", path: ".ralph/logs/supervisor.lock" });
    expect(CONTROL_SURFACE.recoveryPoll.busy).toBe(75);
    // The write path no longer depends on Orca: no `orca` binary, no verb.
    for (const file of ["control-adapter.ts", "dispatch.ts"]) {
      const text = source(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      for (const literal of ['"orca"', '"orchestration"', "RALPH_ORCA_CLI", "orchestration send"]) {
        expect(text, `${file} names ${literal}`).not.toContain(literal);
      }
    }
  });

  it("never signals a process", () => {
    for (const file of ["control-adapter.ts", "executor.ts", "dispatch.ts", "control-group.ts", "lifecycle-group.ts", "doctor-adapter.ts", "doctor-group.ts", "server.ts"]) {
      const text = source(file);
      for (const dangerous of ["process.kill", "SIGTERM", "SIGKILL", "SIGINT", "worker-stop", "pkill"]) {
        expect(text, file).not.toContain(dangerous);
      }
    }
  });

  it("records a Stop now through the loop's own CLI, under the supervisor lock, with no plugin", () => {
    expect(CONTROL_SURFACE.interruptRecord.args).toEqual(["interrupted"]);
    expect(CONTROL_SURFACE.interruptRecord.lock).toEqual(CONTROL_SURFACE.recoveryPoll.lock);
    expect(CONTROL_SURFACE.interruptRecord.busy).toBe(75);
    expect(CONTROL_SURFACE.interruptRecord.env.plugins).toBe("RALPH_PLUGINS");
  });
});

describe("onboarding writes only onto what it creates", () => {
  /** Every argv a surface names, its builders called with placeholder arguments. */
  const argvsOf = (surface: Record<string, unknown>): string[][] =>
    Object.values(surface).flatMap((value) =>
      typeof value === "function"
        ? [(value as (...args: string[]) => string[])("main", "x", "y")]
        : Array.isArray(value)
          ? [value as string[]]
          : [],
    );

  it("never resets, cleans, stashes or force-pushes, and deletes only its own setup branch, at the commit it made it", () => {
    for (const argv of [...argvsOf(ONBOARDING_SURFACE.git), ...argvsOf(ONBOARDING_SURFACE.gh)]) {
      expect(["reset", "clean", "stash", "rm", "branch", "merge", "rebase"]).not.toContain(argv[0]);
      for (const flag of ["--force", "-f", "--force-with-lease", "-D", "--delete", "--hard"]) expect(argv).not.toContain(flag);
    }
    const deletes = argvsOf(ONBOARDING_SURFACE.git).filter((argv) => argv[0] === "update-ref");
    // With its old value, the delete fails if the branch moved since.
    expect(deletes).toEqual([["update-ref", "-d", "refs/heads/ralph-setup", "main"]]);
  });

  it("runs gh only to list, clone, view, read the login and the base branch's checks, list PRs, read the setup PR's checks and create it", () => {
    const verbs = argvsOf(ONBOARDING_SURFACE.gh).map((argv) => `${argv[0]} ${argv[1]}`);
    expect(verbs.sort()).toEqual([
      "api repos/main/commits/x/check-runs?per_page=100",
      "api repos/main/commits/x/status",
      "api user",
      "pr create",
      "pr list",
      "pr list",
      "pr view",
      "repo clone",
      "repo list",
      "repo view",
    ]);
    // `gh api` only ever reads: no method, no fields.
    for (const argv of argvsOf(ONBOARDING_SURFACE.gh).filter((argv) => argv[0] === "api")) {
      for (const flag of ["-X", "--method", "-f", "-F", "--field", "--raw-field", "--input"]) expect(argv).not.toContain(flag);
    }
  });

  it("asks Doppler only who it is signed in as and what it lists, never for a secret", () => {
    const argvs = argvsOf(ONBOARDING_SURFACE.doppler);
    expect(argvs.map((argv) => argv[0]).sort()).toEqual(["configs", "me", "projects"]);
    for (const argv of argvs) {
      for (const verb of ["secrets", "run", "setup", "login", "logout", "configure", "import"]) expect(argv).not.toContain(verb);
    }
  });

  it("asks op only who it is signed in as and which vaults it sees, never for an item or a value", () => {
    const argvs = argvsOf(ONBOARDING_SURFACE.onepassword);
    expect(argvs.map((argv) => argv[0]).sort()).toEqual(["vault", "whoami"]);
    for (const argv of argvs) {
      for (const verb of ["read", "item", "inject", "run", "signin", "signout", "--reveal"]) expect(argv).not.toContain(verb);
      expect(argv.join(" ")).not.toContain("account add");
    }
  });

  it("runs no subprocess outside the executor it is handed", () => {
    expect(source("onboarding.ts")).not.toMatch(/child_process|execFile|spawn|process\.kill/);
    expect(source("onboarding-group.ts")).not.toMatch(/child_process|execFile|spawn|node:fs/);
  });
});

describe("the one module that may signal", () => {
  const text = source("interrupt-adapter.ts");
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

  it("signals only a process group, through one call, with the two signals Stop now sends", () => {
    expect(SIGNAL_SURFACE.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(SIGNAL_SURFACE.pidFile).toBe(".ralph/logs/supervisor.pid");
    // One signalling call, to a negated group, and one probe of the same group.
    expect(code.match(/process\.kill\(/g)).toEqual(["process.kill(", "process.kill("]);
    expect(code).toContain("process.kill(-group, signal)");
    expect(code).toContain("process.kill(-group, 0)");
    expect(code).not.toMatch(/child_process|execFile|spawn|pkill|killall|SIGINT|SIGHUP/);
  });

  it("finds its target in the checkout's pid file, never by pattern", () => {
    expect(code).not.toMatch(/readdirSync|pgrep/);
    expect(code).toContain("SIGNAL_SURFACE.pidFile");
  });

  it("is reached only through Stop now", () => {
    // Who else signals at all, and whom, is the `SIGNALS` list's.
    const importers = MODULES.filter(({ imports }) => imports.some(({ target }) => target === "dashboard/interrupt-adapter.ts")).map(({ file }) =>
      file.slice(DASHBOARD.length),
    );
    expect(importers.sort()).toEqual(["compose.ts", "interrupt.ts"]);
  });
});

describe("the gate runner signals only its own child", () => {
  const code = source("gate-run.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

  it("kills only the process group of the gate it spawned, never a loop found by pid file or pattern", () => {
    expect(code.match(/process\.kill\(/g)).toEqual(["process.kill("]);
    expect(code).toContain("process.kill(-pid, signal)");
    // The pid it signals is the child it spawned itself, at every call site.
    expect(code.match(/signalGroup\(([^,]+),/g)?.map((call) => call.replace(/\s+/g, ""))).toEqual([
      "signalGroup(spawned.pid,",
      "signalGroup(spawned.pid,",
      "signalGroup(spawned.pid,",
    ]);
    expect(code).not.toMatch(/pgrep|pkill|killall|pidFile|supervisor\.pid|readFileSync|readdirSync|node:fs/);
  });
});

describe("Stop & fix sends the ordinary soft stop and nothing else", () => {
  it("dispatches one stop, at iteration scope, and signals nothing", () => {
    const code = source("chat-fix.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code.match(/\bdispatch\(/g)).toEqual(["dispatch("]);
    expect(code.match(/action: "[\w-]+"/g)).toEqual(['action: "stop"']);
    expect(code).toContain('scope: "iteration"');
    expect(code).not.toMatch(/process\.kill|stopNow|interrupt|deliver\(|spawn|execFile|lifecycle\.start\(|restartToApply|resumeWork/);
  });
});

describe("the control route stays thin", () => {
  it("names no CLI, flag or environment variable, and sends only through dispatch", () => {
    const text = source("control-group.ts");
    for (const literal of ["loop/controls.ts", "orchestration", "--payload", "--run", "RALPH_", "process.env"]) {
      expect(text).not.toContain(literal);
    }
    expect(text).toMatch(/\bdispatch\(/);
    expect(text).not.toMatch(/deliver\(|execFile|spawn/);
  });

  it("keeps the lifecycle routes as thin: no CLI, flag or environment variable, only lifecycle dispatch", () => {
    const text = source("lifecycle-group.ts");
    for (const literal of ["start.sh", "loop-state", "loop/controls.ts", "orchestration", "git", "RALPH_", "process.env"]) {
      expect(text).not.toContain(literal);
    }
    expect(text).toMatch(/\bstart\(/);
    expect(text).toMatch(/\brestartToApply\(/);
    expect(text).not.toMatch(/Invocation\(\)|execFile|spawn/);
  });
});

describe("the loop controls", () => {
  // All three: the controls live in controls.tsx, their rules and routes in
  // control-model.ts, but a control POST or a confirmation added back to the
  // shell must still be counted here.
  const controls = ["controls.tsx", "control-model.ts", "app.tsx"].map((file) => readFileSync(join(HERE, "ui", file), "utf8")).join("\n");

  it("posts every control to the one write route with its loop and action", () => {
    expect(controls).toContain('"/api/control"');
    expect(controls).toMatch(/\{ loop: entry\.loop, action, \.\.\.run, \.\.\.body \}/);
  });

  it("sends stop's, Stop now's, restart's and a give-back's confirmation only from the confirmation dialog", () => {
    // Exactly one place per destructive action sets the field: the dialog's
    // confirm handler. Abandon and release share the give-back's.
    expect(controls.match(/confirm:\s*true/g) ?? []).toHaveLength(4);
    const confirmed = /const confirmed = \(subject: Confirm\) => \{[\s\S]*?\n  \};/.exec(controls)?.[0] ?? "";
    expect(confirmed).toMatch(/case "stop":\s*return void send\("stop", \{[^}]*confirm: true \}\)/);
    expect(confirmed).toMatch(/case "stop-now":\s*return void send\("stop-now", \{[^}]*confirm: true \}\)/);
    expect(confirmed).toMatch(/case "restart":\s*return void send\("restart", \{[^}]*confirm: true \}\)/);
    expect(confirmed).toMatch(/case "claim":\s*return void send\(subject\.action, \{ issue: subject\.issue, [^}]*confirm: true \}\)/);
    // And that handler runs only from the dialog's destructive button.
    expect(controls).toMatch(/onConfirm=\{confirmed\}/);
    expect(controls).toMatch(/<Button variant="destructive" disabled=\{busy\} onClick=\{\(\) => onConfirm\(confirm\)\}>/);
  });

  it("posts start and restart to their routes, start without a confirmation", () => {
    expect(controls).toContain('"/api/restart"');
    expect(controls).toMatch(/\["\/api\/start", \{ loop: entry\.loop \}\]/);
  });

  it("warns about a dirty or mid-ticket checkout before a restart, from the checkout report", () => {
    expect(controls).toContain("/checkout`");
    expect(controls).toMatch(/checkout\.dirty/);
    expect(controls).toMatch(/checkout\.midTicket/);
  });

  it("surfaces restart's stop confirmation and start result", () => {
    expect(controls).toMatch(/last\.confirmation/);
    expect(controls).toMatch(/last\.start/);
    expect(controls).toMatch(/last\.halt/);
  });

  it("offers approve and deny only for a pending approval hold", () => {
    expect(controls).toMatch(/hold\?\.kind\s*===\s*"approval"/);
  });

  it("asks for a re-issue on needs-reconfirmation rather than resending", () => {
    expect(controls).toContain('"needs-reconfirmation"');
    expect(controls).toMatch(/Send to the new run/);
    // A reconfirm flag would send the command to the run the operator named;
    // the page re-issues against the current run instead.
    expect(controls).not.toMatch(/reconfirm:\s*true/);
  });
});

describe("the control view is read-only", () => {
  it("reaches the control record only through the status read", () => {
    const text = source("control-view.ts");
    // The adapter is narrowed to its status read by type, and that is the one call made on it.
    expect(text).toContain('Pick<ControlAdapter, "readControlStatus">');
    expect(text).toContain("adapter.readControlStatus()");
    for (const write of ["deliver(", "dispatch(", "writeFileSync", "child_process"]) {
      expect(text).not.toContain(write);
    }
  });

  it("serves the control view over GET only, without reading the runtime for other methods", async () => {
    const read = vi.fn(async () => runtimeFor("ralph"));
    const controlStatus = vi.fn(async () => ({ kind: "none" as const }));
    const handler = createHandler({ adapter: { read }, shell: "", clock: () => ({ nowMs: 0 }), controlStatus });
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await handler(new Request("http://127.0.0.1/api/loops/ralph/control", { method }));
      expect(response.status).toBe(405);
    }
    expect(read).not.toHaveBeenCalled();
    expect(controlStatus).not.toHaveBeenCalled();
  });

  it("serves every loop's control view from one runtime read", async () => {
    const read = vi.fn(async () => runtimeFor("ralph", "rafa", "remo"));
    const controlStatus = vi.fn(async () => ({ kind: "none" as const }));
    const handler = createHandler({ adapter: { read }, shell: "", clock: () => ({ nowMs: 0 }), controlStatus });
    const response = await handler(new Request("http://127.0.0.1/api/controls"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { loops: Record<string, { loop: string }> };
    expect(Object.keys(body.loops).sort()).toEqual(["rafa", "ralph", "remo"]);
    expect(body.loops.rafa?.loop).toBe("rafa");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("answers a non-GET to the batched control view 405 without reading the runtime", async () => {
    const read = vi.fn(async () => runtimeFor("ralph"));
    const controlStatus = vi.fn(async () => ({ kind: "none" as const }));
    const handler = createHandler({ adapter: { read }, shell: "", clock: () => ({ nowMs: 0 }), controlStatus });
    const response = await handler(new Request("http://127.0.0.1/api/controls", { method: "POST" }));
    expect(response.status).toBe(405);
    expect(read).not.toHaveBeenCalled();
    expect(controlStatus).not.toHaveBeenCalled();
  });
});

const runtimeFor = (...names: string[]): RuntimeSnapshot => ({
  roster: coderRoster(...names),
  loops: [],
  reconciliation: { orphaned: [], prunable: [] },
});

describe("handlers never invoke a write path", () => {
  const runtime: RuntimeSnapshot = { roster: coderRoster("ralph"), loops: [], reconciliation: { orphaned: [], prunable: [] } };
  const clock = (): Clock => ({ nowMs: 0 });

  const handlerWith = () => {
    const read = vi.fn(async () => runtime);
    return { read, handler: createHandler({ adapter: { read }, shell: "<html></html>", clock }) };
  };

  it("refuses every non-GET without reading the runtime", async () => {
    const { read, handler } = handlerWith();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await handler(new Request("http://127.0.0.1/api/loops", { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("serves the shell without reading the runtime", async () => {
    const { read, handler } = handlerWith();
    const response = await handler(new Request("http://127.0.0.1/"));
    expect(response.status).toBe(200);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps the project list and every project-scoped observation route GET-only", async () => {
    const { read, handler } = handlerWith();
    for (const path of ["/api/projects", "/api/p/default/loops", "/api/p/default/loops/ralph", "/api/p/default/usage", "/api/p/default/frontier"]) {
      for (const method of ["POST", "PUT", "DELETE"]) {
        expect((await handler(new Request(`http://127.0.0.1${path}`, { method }))).status).toBe(405);
      }
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("reads other projects' health without their full snapshot, over GET only", async () => {
    const project = (id: string) => {
      const read = vi.fn(async () => runtime);
      const health = vi.fn(async () => ({
        project: id,
        readAt: "2026-09-23T00:00:00.000Z",
        health: "idle" as const,
        needsYou: 0,
        needs: [],
        loops: 0,
        running: 0,
        problem: null,
      }));
      return { read, health, scope: { project: { id, path: `/${id}`, addedAt: "", source: "local" as const }, adapter: { read }, health } };
    };
    const alpha = project("alpha");
    const beta = project("beta");
    const handler = createHandler({ projects: () => [alpha.scope, beta.scope], shell: "", clock });
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await handler(new Request("http://127.0.0.1/api/projects/health", { method }))).status).toBe(405);
    }
    expect(beta.health).not.toHaveBeenCalled();
    const response = await handler(new Request("http://127.0.0.1/api/projects/health?selected=alpha"));
    expect(((await response.json()) as { projects: { project: string }[] }).projects.map((view) => view.project)).toEqual(["beta"]);
    // The selected project is not read at all; the other only through its health read.
    expect(alpha.health).not.toHaveBeenCalled();
    expect(beta.health).toHaveBeenCalledTimes(1);
    expect(alpha.read).not.toHaveBeenCalled();
    expect(beta.read).not.toHaveBeenCalled();
  });

  it("keeps the health fold free of any process, file or gh", () => {
    expect(source("health.ts")).not.toMatch(/child_process|execFile|spawn|node:fs|"gh"/);
  });

  it("reads once for the roster", async () => {
    const { read, handler } = handlerWith();
    const response = await handler(new Request("http://127.0.0.1/api/loops"));
    expect(response.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("hands lineup paths to the mounted editor and nothing else", async () => {
    const read = vi.fn(async () => runtime);
    const lineup = vi.fn(async () => new Response("lineup"));
    const handler = createHandler({ adapter: { read }, shell: "<html></html>", clock, lineup });
    for (const path of ["/api/lineup", "/api/lineup/preview", "/api/lineup/save", "/api/roots"]) {
      const response = await handler(new Request(`http://127.0.0.1${path}`, { method: "POST" }));
      expect(await response.text()).toBe("lineup");
    }
    expect(lineup).toHaveBeenCalledTimes(4);
    expect(read).not.toHaveBeenCalled();
    // The observer's own routes are still GET-only with the editor mounted.
    expect((await handler(new Request("http://127.0.0.1/api/loops", { method: "POST" }))).status).toBe(405);
    expect((await handler(new Request("http://127.0.0.1/api/lineups", { method: "POST" }))).status).toBe(405);
  });

  it("refuses lineup writes outright when no editor is mounted", async () => {
    const { read, handler } = handlerWith();
    const response = await handler(new Request("http://127.0.0.1/api/lineup/save", { method: "POST" }));
    expect(response.status).toBe(405);
    expect(read).not.toHaveBeenCalled();
  });

  it("hands the control route to the mounted controls and refuses it otherwise", async () => {
    const read = vi.fn(async () => runtime);
    const controls = vi.fn();
    const mounted = createHandler({ adapter: { read }, shell: "<html></html>", clock, controls });
    // A malformed command is answered by the route itself, before any loop is resolved or sent to.
    const malformed = await mounted(new Request("http://127.0.0.1/api/control", { method: "POST", body: "{}" }));
    expect(malformed.status).toBe(400);
    expect(controls).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    // The observer's own loop and control-view routes stay GET-only beside the mounted controls.
    expect((await mounted(new Request("http://127.0.0.1/api/loops/ralph", { method: "POST" }))).status).toBe(405);
    expect((await mounted(new Request("http://127.0.0.1/api/loops/ralph/control", { method: "POST" }))).status).toBe(405);

    const { read: bare, handler } = handlerWith();
    const refused = await handler(new Request("http://127.0.0.1/api/control", { method: "POST", body: "{}" }));
    expect(refused.status).toBe(405);
    expect(bare).not.toHaveBeenCalled();
  });
});

describe("a harness command is asked through the harness (#1244)", () => {
  // The adapters that still handle the bun path or read the error output
  // themselves. A new one asks through `createHarness` (`cli-read.ts`), which
  // does both once; an entry is only for work that is not one command with one
  // answer, or whose raw output the page must not show.
  const BY_ITSELF: Record<string, string> = {
    "adapter-script.ts": "test support: the answers a fake executor gives, error output included",
    "adapter.ts": "the runtime read: many commands behind caches, degraded one by one through the CLI reader",
    "agents-adapter.ts": "runs git and gh in sequences around the harness's commands",
    "chat-handback-adapter.ts": "a sequence: the ticket's comment and labels, then the journal",
    "cli-read.ts": "the module that does these steps for the others",
    "connector-chat-adapter.ts": "makes a git worktree, then reads the lineup",
    "control-adapter.ts": "controls a running loop, under the supervisor's lock",
    "harness-update-adapter.ts": "a failure shows a fixed sentence or the command's own reason, never its raw output",
    "harness-version-adapter.ts": "a failure shows the command's own refusal or a fixed sentence, never its raw output",
    "intake-adapter.ts": "two cached reads through the CLI reader, which takes the bun path",
    "jav-adapter.ts": "reads through the CLI reader, whose errors its save shares",
    "lifecycle-adapter.ts": "starts a loop",
    "onboarding-adapter.ts": "sets a project up with git and gh in sequences",
    "push-adapter.ts": "a failure shows the command's own refusal or a fixed sentence, never its raw output",
    "reconcile.ts": "restarts loops and lists pull requests with gh",
  };
  // Strings are matched first and kept, so a glob or a URL in one cannot open a "comment".
  const codeOf = (text: string): string =>
    text.replace(/("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (_match, string?: string) => string ?? "");
  // Bun is only ever wanted to run a harness script.
  const TAKES_BUN = /\b(?:bunPath|defaultBunPath|process\.execPath|Bun\.which)\b|command:\s*["'`]bun["'`]/;
  const NAMES_SCRIPT = /["'`][\w-]+\/[\w-]+\.(?:ts|py|sh)["'`]|\bcliDir\b/;
  const repeats = (text: string): boolean => {
    const code = codeOf(text);
    return TAKES_BUN.test(code) || (NAMES_SCRIPT.test(code) && /\bstderr\b/.test(code));
  };

  it("lets only these adapters handle the bun path or read the error output", () => {
    const adapters = readdirSync(HERE).filter((name) => name.endsWith(".ts") && !/\.(test|d)\.ts$/.test(name) && isAdapter(name));
    // Exact both ways: an entry for an adapter that has moved must go.
    expect(adapters.filter((name) => repeats(source(name))).sort()).toEqual(Object.keys(BY_ITSELF).sort());
    for (const [name, reason] of Object.entries(BY_ITSELF)) expect(reason.trim(), name).not.toBe("");
  });

  it.each([
    ["defaults the bun path", 'const bun = config.bunPath ?? defaultBunPath();\nexec({ command: bun, args: ["loop/new.ts"] });'],
    ["defaults it to a name", 'const bun = config.bunPath ?? "bun";\nexec({ command: bun, args: [join(config.cliDir, "loop/new.ts")] });'],
    ["is handed the bun path and reads only stdout", 'const { status, stdout } = await config.exec({ command: config.bunPath, args: [join(config.cliDir, "loop/new.ts")] });'],
    ["names bun itself", 'const { stdout } = await exec({ command: "bun", args: [script] });'],
    ["hides behind a glob in a string", 'const GLOB = "src/**";\nexec({ command: config.bunPath });\n/* a comment */'],
    ["takes this process's bun", 'exec({ command: process.execPath, args: [join(home, "loop/new.ts")] });'],
    ["reads the error output", 'const why = result.stderr.trim(); // of "loop/new.ts"\nconst SCRIPT = "loop/new.ts";'],
    ["takes the error output apart", 'const { status, stderr } = await exec(invocationOf("usage/new.py"));'],
  ])("catches a new adapter that %s", (_name, text) => {
    expect(repeats(text)).toBe(true);
  });

  it.each([
    ["asks through the harness", 'const SURFACE = { script: "loop/new.ts", args: ["list"] };\nawait harness.at({ root }).ask(SURFACE);'],
    ["runs no harness command", 'const { stderr } = await exec({ command: "gh", args: ["pr", "view"] });'],
    ["only says so in a comment", '/* bunPath, stderr */\nconst SURFACE = { script: "loop/new.ts" }; // never stderr'],
  ])("passes an adapter that %s", (_name, text) => {
    expect(repeats(text)).toBe(false);
  });
});

describe("only adapters call an Executor (#640)", () => {
  // Every non-test module of the dashboard, read off the directory so a new
  // one is classified the moment it lands instead of when someone lists it.
  const modules = readdirSync(HERE)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts"))
    .sort();

  // The composition root: it constructs executors and hands them to the
  // composition, which hands each to an adapter factory (#624).
  const ROOT = "server.ts";
  const COMPOSITION = "compose.ts";
  const others = modules.filter((name) => !isAdapter(name) && name !== ROOT && name !== COMPOSITION);

  const EXEC_NAMES = ["guarded", "Executor", "Invocation", "ExecResult", "createProcessExecutor"];
  // Double-quoted strings are blanked before comments are stripped, so a glob
  // like "src/**" or a URL cannot open a "comment" that hides code after it.
  const codeOf = (text: string): string =>
    text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  // `allowImportingTsExtensions` is on, so "./executor.ts" is the same module.
  const specifier = (raw: string): string => raw.replace(/\.ts$/, "");
  const PORT = ["./executor", "./control-adapter"];
  // Every import of the two specifiers that carry the executor, as written.
  const portImportsOf = (text: string): string[] =>
    [...text.matchAll(/^import\s+([^;]*?)\s+from\s*["']([^"']+)["']/gm)]
      .filter((match) => PORT.includes(specifier(match[2]!)))
      .map((match) => match[1]!);
  // The names those imports bind, with any `type` modifier and alias dropped.
  const execImportsOf = (text: string): string[] =>
    portImportsOf(text)
      .flatMap((clause) => (/\{([^}]*)\}/.exec(clause)?.[1] ?? "").split(","))
      .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim())
      .filter((name) => name.length > 0);
  // A `*Invocation(` call builds an argv for an executor; `RegExp.prototype.exec`
  // and a local `guarded` helper are not, which is why the rules are name-based.
  const INVOCATION_CALL = /\b\w+Invocation\s*\(/;

  it("classifies every command-path module as a non-adapter", () => {
    // Named, so renaming one into the `-adapter.ts` exemption fails here.
    for (const name of [
      "dispatch.ts",
      "lifecycle.ts",
      "interrupt.ts",
      "agents.ts",
      "crew.ts",
      "chat-handback.ts",
      "chat-fix.ts",
      "onboarding.ts",
      "control-group.ts",
      "lifecycle-group.ts",
      "chat-group.ts",
      "doctor-group.ts",
      "settings-group.ts",
      "onboarding-group.ts",
      "project-repos-group.ts",
      "automations-group.ts",
      "agents-roster-group.ts",
    ]) {
      expect(modules, name).toContain(name);
      expect(others, name).toContain(name);
    }
  });

  it("parses real port imports, so the patterns cannot pass by matching nothing", () => {
    const importers = modules.filter(isAdapter).filter((name) => execImportsOf(source(name)).includes("guarded"));
    expect(importers.length).toBeGreaterThan(0);
    expect(execImportsOf('import { guarded, type Executor as E } from "./executor.ts";')).toEqual(["guarded", "Executor"]);
    expect(portImportsOf('import * as port from "./control-adapter";')).toEqual(["* as port"]);
  });

  it("lets the composition root construct executors only for the composition's `executor:`", () => {
    const text = source(ROOT);
    expect(execImportsOf(text).sort(), ROOT).toEqual(["ControlStatusRead", "createProcessExecutor"]);
    expect(portImportsOf(text).every((clause) => clause.startsWith("{")), ROOT).toBe(true);
    const code = codeOf(text);
    expect(code, ROOT).not.toMatch(INVOCATION_CALL);
    // The root builds executors in one place: the `executor:` dependency it
    // hands `composeServer`, which returns each without calling it.
    expect(code.match(/createProcessExecutor\s*\(/g), ROOT).toHaveLength(1);
    const factory = /executor:\s*\(timeoutMs\)\s*=>\s*\{([\s\S]*?)\n\s*\},/.exec(code)?.[1];
    expect(factory, ROOT).toMatch(/createProcessExecutor\s*\(/);
    expect(factory, ROOT).toMatch(/return built;\s*$/);
    expect(code, ROOT).not.toMatch(/\bbuilt\s*\(/);
  });

  it("lets the composition hand each executor it is given to an adapter as `exec:`, and nothing else", () => {
    const text = source(COMPOSITION);
    // The port for its type alone; the control adapter for its factory.
    expect(execImportsOf(text).sort(), COMPOSITION).toEqual(["Executor", "createRalphControlAdapter"]);
    expect(
      portImportsOf(text).filter((clause) => /\bExecutor\b/.test(clause)),
      COMPOSITION,
    ).toEqual(["type { Executor }"]);
    const code = codeOf(text);
    expect(code, COMPOSITION).not.toMatch(INVOCATION_CALL);
    // Its own `guarded` is the passes' try/catch, not the port's; the import
    // check above is what keeps the port's out.
    expect(code, COMPOSITION).not.toMatch(/\bcreateProcessExecutor\b/);
    // Every executor comes from `deps.executor(...)`, bound once, and is named
    // after that only as an `exec:`, an adapter factory's or `createHarness`'s.
    const built = [...code.matchAll(/\bconst\s+(\w+)\s*=\s*deps\.executor\s*\(/g)].map((match) => match[1]!);
    expect(built.length, COMPOSITION).toBeGreaterThan(0);
    expect(code.match(/deps\.executor\s*\(/g)!.length, COMPOSITION).toBe(built.length);
    for (const binding of built) {
      const uses = [...code.matchAll(new RegExp(String.raw`(.{0,6})\b${binding}\b(?!\s*=)`, "g"))].map((match) => match[1]!);
      expect(uses.filter((before) => !/exec:\s*$/.test(before)), `${COMPOSITION}: ${binding}`).toEqual([]);
    }
  });

  it("keeps the executor out of every other module", () => {
    for (const name of others) {
      const text = source(name);
      // The port itself is an adapter's to take, in any import form.
      expect(
        [...text.matchAll(IMPORTS)].map((match) => specifier(match[1]!)),
        name,
      ).not.toContain("./executor");
      // control-adapter is imported for its types; a namespace import would
      // reach its re-exported `guarded` and `createProcessExecutor` unnamed.
      expect(portImportsOf(text).filter((clause) => !clause.replace(/^type\s+/, "").startsWith("{")), name).toEqual([]);
      expect(execImportsOf(text).filter((imported) => EXEC_NAMES.includes(imported)), name).toEqual([]);
      const code = codeOf(text);
      expect(code, name).not.toMatch(INVOCATION_CALL);
      expect(code, name).not.toMatch(/\b(?:Executor|createProcessExecutor)\b/);
    }
  });
});
