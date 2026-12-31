/**
 * The demo's settings pages: the Settings overview with its prompts,
 * suggestions, gate run and worktrees-folder check, the Labels page, the
 * Add-agent guide and progress, the verifier's, sentinel's and reviewer's
 * rules, and the host's Claude accounts. Fixed facts laid out beside the clock
 * from a `DemoPageContext`, as `automations.ts` lays out the schedule: the simulation
 * drives none of them.
 *
 * The showcase project (`SHOWCASE_ID`) draws every state a page can hold in
 * one answer; a state that excludes another on the live page (labels the
 * repository could not list, no package manager, a config that asks for PRs)
 * goes to one of the other projects instead, picked by `variantOf`. Two reads
 * cannot hold every state at once however they are laid out, a gate run and
 * an Add agent run: on the showcase both loop with the clock, so a visitor who
 * stays sees a run start, advance and end each way it can.
 *
 * Browser-safe: values come from `../contracts`, `./page-context` and the rule
 * leaf `loop/sentinel-rules.ts` only.
 */
import {
  ADD_STEPS,
  CODER_FRONTIER_LABELS,
  type MergeRuleView,
  type AddProgressView,
  type AddStepKey,
  type AddStepState,
  type AddStepView,
  type ClaudeAccountChoiceView,
  type ClaudeAccountDetectedView,
  type ClaudeAccountView,
  type ClaudeAccountsLoopView,
  type ClaudeAccountsRuleView,
  type ClaudeAccountsTargetView,
  type ClaudeAccountsView,
  type ConfigChanges,
  type GateRunAnswer,
  type GateRunState,
  type GateRunStepView,
  type GateRunView,
  type GuideView,
  type LabelUserView,
  type LabelsView,
  type LoopRole,
  type ProjectLabelView,
  type ProjectPromptsView,
  type ProjectSettingsView,
  type PromptFragmentView,
  type PromptRenderView,
  type RosterPrView,
  type SentinelRulesView,
  type SentinelView,
  type ReviewerRules,
  type ReviewerRulesView,
  type ReviewerView,
  type SettingsPrView,
  type SettingsSuggestionsView,
  type SettingsWorktreeView,
  type VerifierRulesView,
  type VerifierView,
  type WorktreeSetupStepConfig,
  type WorktreesFolderCheck,
} from "../contracts";
import { SENTINEL_RULE_DEFAULTS } from "../../loop/sentinel-rules";
import { SHOWCASE_ID, agoOf, variantOf, type DemoPageContext } from "./page-context";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const isShowcase = (context: DemoPageContext): boolean => context.id === SHOWCASE_ID;
// A salt below carries a letter where the plain word put most of the demo's projects in one state: `variantOf` spreads
// a handful of short ids unevenly over a small modulus, and the point of a variant is that the projects differ.
const iso = (ms: number): string => new Date(ms).toISOString();

/** The demo host's home: the folder the project's checkout sits in. */
const homeOf = (context: DemoPageContext): string => context.path.split("/").slice(0, -1).join("/") || "/home/demo";
/** Where the dashboard puts a project's agent worktrees when it names no folder: where `crew.ts` runs every loop. */
const defaultWorktreesDirOf = (context: DemoPageContext): string => `${homeOf(context)}/worktrees/${context.id}`;
/** The folder in effect. The showcase names its own, so the page shows a folder that is not the default. */
const worktreesDirOf = (context: DemoPageContext): string =>
  isShowcase(context) ? `${homeOf(context)}/agents/${context.id}` : defaultWorktreesDirOf(context);
/** A roster loop's worktree, as the router's `demoWorktree` spells it: a folder change never moves an existing one. */
const loopWorktreeOf = (context: DemoPageContext, loop: string): string => `${defaultWorktreesDirOf(context)}/${loop}-loop`;
const repoNameOf = (context: DemoPageContext): string => context.repo.split("/").at(-1) ?? context.id;
const prUrlOf = (context: DemoPageContext, n: number): string => `https://github.com/${context.repo}/pull/${n}`;
/** A PR number that is the project's own, so two projects never show the same one. */
const prNumberOf = (context: DemoPageContext, salt: string): number => 200 + variantOf(context, `pr:${salt}`, 700);

/* ------------------------------------------------------------ the config */

type PackageManager = SettingsSuggestionsView["packageManager"];
type SettingsConfig = NonNullable<ProjectSettingsView["config"]>;
type Gate = SettingsConfig["gates"][number];

const MANAGERS: readonly PackageManager[] = ["bun", "pnpm", "yarn", "npm", null];
const INSTALL: Record<NonNullable<PackageManager>, string> = {
  bun: "bun install --frozen-lockfile",
  pnpm: "pnpm install --frozen-lockfile",
  yarn: "yarn install --immutable",
  npm: "npm ci",
};

/** One in five projects has no lockfile: a project built with `make`, which Settings offers nothing for. */
const managerOf = (context: DemoPageContext): PackageManager =>
  isShowcase(context) ? "bun" : MANAGERS[variantOf(context, "package-manager-h", MANAGERS.length)]!;
const scriptOf = (manager: PackageManager, script: string): string => (manager === null ? `make ${script}` : `${manager} run ${script}`);

function gatesOf(context: DemoPageContext): Gate[] {
  const manager = managerOf(context);
  if (isShowcase(context)) {
    return [
      { name: "typecheck", command: "bun run typecheck" },
      { name: "lint", command: "bun run lint" },
      { name: "test", command: "bun run test" },
      // A command longer than its row: the page must wrap it, not push the Run button off the card.
      {
        name: "test-e2e",
        command: 'bun run test:e2e -- --project=chromium --reporter=line --retries=2 --workers=2 --grep-invert "@slow|@flaky|@needs-seeded-orders"',
      },
      { name: "build", command: "bun run build" },
    ];
  }
  const every = ["test", "typecheck", "lint", "build"];
  return every.slice(0, 2 + variantOf(context, "gates", 3)).map((name) => ({ name, command: scriptOf(manager, name) }));
}

/** The repository's CI check, named after it as the demo's Buildkite connector would report it. */
const pipelineCheckOf = (context: DemoPageContext): string => `buildkite/${repoNameOf(context)}`;

/** The limits of one project add up to less than the 150 s the harness allows: over it, every edit would be refused. */
function setupStepsOf(context: DemoPageContext): WorktreeSetupStepConfig[] {
  const manager = managerOf(context);
  const copy: WorktreeSetupStepConfig = { name: "copy-env", command: 'cp "$RALPH_MAIN_CHECKOUT/.env" .env', timeoutSeconds: 10, installsDependencies: false };
  if (isShowcase(context)) {
    return [
      copy,
      { name: "install", command: INSTALL.bun, timeoutSeconds: 80, installsDependencies: true },
      { name: "codegen", command: "bun run codegen", timeoutSeconds: 20, installsDependencies: false },
      {
        name: "seed-test-database",
        command: 'bun run db:reset -- --database "kitchen_sink_test_$(basename "$PWD")" && bun run db:seed -- --fixtures test-support/fixtures/orders.json --quiet',
        timeoutSeconds: 30,
        installsDependencies: false,
      },
    ];
  }
  if (manager === null) return [];
  const install: WorktreeSetupStepConfig = { name: "install", command: INSTALL[manager], timeoutSeconds: 120, installsDependencies: true };
  return [[], [install], [copy, install]][variantOf(context, "setup", 3)]!;
}

function configOf(context: DemoPageContext): SettingsConfig {
  const showcase = isShowcase(context);
  const pipeline = pipelineCheckOf(context);
  return {
    repo: context.repo,
    // A config may leave the owner out; the page then says "unknown".
    owner: !showcase && variantOf(context, "owner", 5) === 0 ? null : "example-bot",
    baseBranch: context.baseBranch,
    displayName: showcase ? "Kitchen Sink (every state, on purpose)" : variantOf(context, "display-name", 3) === 0 ? null : context.id,
    gates: gatesOf(context),
    // `deploy-preview` is required and reported by nothing: the form warns about exactly that.
    requiredChecks: showcase ? [pipeline, "test", "lint", "deploy-preview"] : [["test"], [pipeline], [pipeline, "test"]][variantOf(context, "checks", 3)]!,
    refuseFiles: showcase ? [".env.local", ".env.development.local", "config/credentials.local.json"] : variantOf(context, "refuse", 2) === 0 ? [] : [".env.local"],
    worktreeSetup: setupStepsOf(context),
  };
}

/* ---------------------------------------------------------- GET /api/settings */

/** Branch slugs a loop's worktree may be on: made-up work, as everywhere in the demo. */
const BRANCH_SLUGS = ["keep-cart-on-sign-in", "round-tax-per-line", "retry-webhook-once", "page-order-history", "accept-spaced-postcodes", "lazy-load-images"] as const;

/**
 * The project's worktrees, or null on the one project in five whose list git
 * could not produce. Shared with the folder check, whose `staying` counts the
 * same list.
 */
function worktreesOf(context: DemoPageContext): SettingsWorktreeView[] | null {
  const showcase = isShowcase(context);
  if (!showcase && variantOf(context, "worktrees-c", 5) === 0) return null;
  // No loop owns the main checkout in the demo: every loop has a worktree of its own.
  const main: SettingsWorktreeView = { path: context.path, branch: context.baseBranch, main: true, loop: null, use: "unowned", reconciliation: null };
  const idleAt = showcase ? -1 : variantOf(context, "idle", context.roster.length + 2);
  const loops = context.roster.map(({ name }, index): SettingsWorktreeView => {
    // On the showcase every third loop's supervisor is dead, and the last loop sits on a detached HEAD.
    const idle = showcase ? index % 3 === 2 : index === idleAt;
    const detached = showcase && index === context.roster.length - 1;
    const ticket = 100 + variantOf(context, `ticket:${name}`, 800);
    return {
      path: loopWorktreeOf(context, name),
      branch: detached ? null : `${name}/${ticket}-${BRANCH_SLUGS[(index + variantOf(context, "slug", BRANCH_SLUGS.length)) % BRANCH_SLUGS.length]}`,
      main: false,
      loop: name,
      use: idle ? "idle" : "in-use",
      reconciliation: null,
    };
  });
  const dir = worktreesDirOf(context);
  const fallback = defaultWorktreesDirOf(context);
  const extras: SettingsWorktreeView[] = showcase
    ? [
        // A loop the roster dropped, whose record still names it.
        { path: `${dir}/olaf-loop`, branch: "olaf/388-export-orders-as-csv", main: false, loop: "olaf", use: "unowned", reconciliation: "unattributed" },
        // Somebody's hand-made worktree: no loop name, no record.
        { path: `${dir}/scratch-router-spike`, branch: "spike/try-the-new-router", main: false, loop: null, use: "unowned", reconciliation: null },
        { path: `${fallback}/remo-loop`, branch: "remo/402-show-stock-left", main: false, loop: "remo", use: "unowned", reconciliation: "orphaned" },
        // Its folder was deleted by hand; git still lists it.
        { path: `${fallback}/rulo-loop`, branch: null, main: false, loop: null, use: "unowned", reconciliation: "prunable" },
      ]
    : variantOf(context, "stale-worktree", 3) === 0
      ? [{ path: `${fallback}/old-loop`, branch: null, main: false, loop: null, use: "unowned", reconciliation: "prunable" }]
      : [];
  return [main, ...loops, ...extras];
}

const settingsPrOf = (context: DemoPageContext, salt: string, title: string, mergedAgoMs: number | null): SettingsPrView => {
  const number = prNumberOf(context, salt);
  return {
    number,
    title: `Ralph settings: ${title}`,
    url: prUrlOf(context, number),
    state: mergedAgoMs === null ? "open" : "merged",
    mergedAt: mergedAgoMs === null ? null : agoOf(context, mergedAgoMs),
  };
};

/**
 * The strip's PRs as the live read keeps them: every open one, and those
 * merged in the last day (a closed or older one is never listed).
 */
function settingsPrsOf(context: DemoPageContext): SettingsPrView[] | null {
  if (isShowcase(context)) {
    return [
      settingsPrOf(context, "setup", "worktree setup steps", null),
      settingsPrOf(context, "gates", "gates, required checks and refused files", null),
      settingsPrOf(context, "name", "display name", 3 * HOUR),
      settingsPrOf(context, "base", "base branch and gates", 22 * HOUR),
    ];
  }
  switch (variantOf(context, "settings-prs-a", 5)) {
    case 0:
      // gh failed: no strip, rather than a wrong one.
      return null;
    case 1:
      return [settingsPrOf(context, "gates", "gates", 5 * HOUR)];
    case 2:
      return [settingsPrOf(context, "checks", "required checks", null)];
    default:
      return [];
  }
}

/** The showcase's repositories as Settings lists them (#928); the demo's other projects have one each. */
const repositoriesOf = (context: DemoPageContext): { key: string; home: boolean }[] =>
  isShowcase(context) ? ["api", "web", "docs"].map((key, index) => ({ key, home: index === 0 })) : [];

/** The page's context in the repository `?repo=` names, or in the home one; null when the project has none by that name. */
export function demoRepository(context: DemoPageContext, key: string | null): DemoPageContext | null {
  const found = repositoriesOf(context).find((repo) => repo.key === key);
  if (key === null || found?.home) return context;
  return found === undefined ? null : { ...context, repo: `${context.repo}-${key}`, path: `${context.path}-${key}` };
}

/** Who merges: the home repository hands its pull requests to a queue, `web` keeps the harness's own rule. */
const mergeOf = (context: DemoPageContext, key: string | null): MergeRuleView =>
  key === "web" ? { by: "loop", method: null, handoff: false } : { by: "loop", method: "squash", handoff: isShowcase(context) };

/** `GET /api/settings`: the checkout, config and worktrees of the project, or of the repository `key` names. */
export function demoSettings(project: DemoPageContext, key: string | null = null): ProjectSettingsView {
  const repos = repositoriesOf(project);
  const context = demoRepository(project, key) ?? project;
  const repo = key ?? repos[0]?.key;
  const several = repo === undefined ? {} : { repos, repo };
  // `docs`'s checkout is gone (`repositories.ts`), so nothing of it can be read.
  if (key === "docs") {
    const problem = `no directory at ${context.path}`;
    return { ...demoSettings(project), ...several, checkout: { path: context.path, addedAt: null }, config: null, problems: [problem], worktrees: null, worktreesProblem: problem, settingsPrs: null };
  }
  const worktrees = worktreesOf(context);
  return {
    project: context.id,
    ...several,
    checkout: {
      path: context.path,
      // A registry entry written before it kept dates has none.
      addedAt: !isShowcase(context) && variantOf(context, "added-b", 6) === 0 ? null : agoOf(context, (9 + variantOf(context, "added-days", 80)) * DAY + 5 * HOUR),
    },
    worktreesDir: worktreesDirOf(context),
    worktreesDefault: worktreesDirOf(context) === defaultWorktreesDirOf(context),
    defaultWorktreesDir: defaultWorktreesDirOf(context),
    config: { ...configOf(context), merge: mergeOf(context, key) },
    problems: [],
    worktrees,
    worktreesProblem: worktrees === null ? "cannot list the project's worktrees: git worktree list exited 128: fatal: unable to read the worktree registry" : null,
    settingsPrs: settingsPrsOf(context),
  };
}

/* -------------------------------------------------- GET /api/settings/prompts */

const FRAGMENT_PATHS: Record<PromptFragmentView["kind"], string> = { prompt: ".ralph/prompt.md", coder: ".ralph/coder.md", plan: ".ralph/plan.md" };

function fragmentText(context: DemoPageContext, kind: PromptFragmentView["kind"]): string {
  const gates = gatesOf(context)
    .map((gate) => `- \`${gate.command}\``)
    .join("\n");
  const name = repoNameOf(context);
  if (kind === "prompt") {
    return [
      `# ${name}`,
      "",
      `You are working on ${context.repo}. The base branch is \`${context.baseBranch}\`; never push to it.`,
      `Tickets are written \`${context.tracker.prefix}123\`. Read the ticket and every comment before touching code.`,
      "",
      "## Before you hand off",
      "",
      "Every gate must pass in your worktree:",
      "",
      gates,
      "",
      "## What not to touch",
      "",
      "- `migrations/` once a migration has merged: write a new one.",
      "- Anything under `vendor/`. It is copied in, and an edit is lost at the next sync.",
      "- The public API's response shapes without a ticket that says so: three clients parse them.",
      "",
      "## How this project reads",
      "",
      "Prices are integers of the smallest currency unit, everywhere. A float in a price is a bug, however small the sum looks.",
      "Dates cross the wire as ISO strings in UTC and are shown in the shopper's own timezone, never the server's.",
      "A page that cannot load its data says why and offers a retry; it never shows an empty list as if there were nothing.",
    ].join("\n");
  }
  if (kind === "coder") {
    return [
      "# Coding notes",
      "",
      "- Tests sit beside their sources as `*.test.ts`. A change without a test that fails before it is not done.",
      "- No fixed sleeps in tests: wait on the thing the test is about.",
      "- Match the file you are in: its quotes, its naming, its error handling. Do not reformat lines you did not change.",
      "- Comments say why. The code already says what.",
      `- Keep a PR to one ticket. A second problem found on the way is a new ticket (\`${context.tracker.prefix}\`), not a bigger diff.`,
    ].join("\n");
  }
  return [
    "# Plan",
    "",
    "1. Checkout: one page instead of three, behind the `single-page-checkout` flag.",
    "2. Search: accent-insensitive matching, then typo tolerance.",
    "3. Orders: history past 50, CSV export, receipts by email.",
    "",
    "Work the list top down. A ticket outside it is welcome when it is labelled `priority:urgent`.",
  ].join("\n");
}

function fragmentsOf(context: DemoPageContext): PromptFragmentView[] {
  const read = (kind: PromptFragmentView["kind"]): PromptFragmentView => ({ kind, path: FRAGMENT_PATHS[kind], text: fragmentText(context, kind), missing: false, problem: null });
  if (isShowcase(context)) {
    return [
      read("prompt"),
      // Named by the config and there, but not readable: told apart from a missing file.
      { kind: "coder", path: FRAGMENT_PATHS.coder, text: null, missing: false, problem: `EACCES: permission denied, open '${context.path}/${FRAGMENT_PATHS.coder}'` },
      { kind: "plan", path: FRAGMENT_PATHS.plan, text: null, missing: true, problem: null },
    ];
  }
  // A fragment the config does not name is left out, never drawn as missing; naming none is a choice.
  return [[read("prompt"), read("coder"), read("plan")], [read("prompt"), read("coder")], [read("prompt")], []][variantOf(context, "fragments", 4)]!;
}

/** What each role is told to do, in the harness's voice: the part of a prompt no project fragment changes. */
const ROLE_BRIEFS: Record<LoopRole, readonly string[]> = {
  coder: [
    "Take the next ready ticket, claim it with your `-wip` label, and carry it to a merged pull request.",
    "Phases: plan, implement, test, review, ship. End each phase with its checkpoint line so the supervisor can follow.",
    "A ticket you cannot finish is released with your `-blocked` label and one comment that says what is in the way.",
  ],
  triager: [
    "Read every ticket labelled `needs-triage` and give it exactly one outcome: `ready-for-agent`, `ready-for-human`, `needs-info`, `duplicate` or `wontfix`.",
    "A ticket a coder can finish alone, with a testable outcome, is `ready-for-agent`. Anything that needs a decision is `ready-for-human`.",
    "Never write code. Your product is a label and one comment that says why.",
  ],
  "ci-doctor": [
    "Watch the base branch's required checks. When one goes red, read its log and decide: a flaky test, a broken base, or an outage.",
    "File one `ci-health` ticket per cause, labelled `priority:urgent` when the base branch is red for everyone.",
    "Rerun a check once. A second red is a cause to find, not a rerun to repeat.",
  ],
  "pr-medic": [
    "Look after open pull requests that stopped moving: red checks, merge conflicts, unanswered review threads.",
    "Fix what the PR's own change broke. A failure the base branch shares belongs to the ci-doctor.",
    "Never widen a PR's scope to make it pass.",
  ],
  clerk: [
    "Turn each report from the intake channel into one ticket: a title a stranger understands, steps to reproduce, and what was expected.",
    "A report of work already tracked is linked to its ticket, not filed twice.",
    "Ask one question when a report cannot be acted on, then wait for the answer.",
  ],
  verifier: [
    "Follow each merged pull request into production for its watch window and say how it went: `verified`, `unexercised`, `inconclusive` or `needs-human`.",
    "Compare the error rate after the deploy with the rate before it. A change nobody has used yet is `unexercised`, not `verified`.",
    "In `act` mode, open a revert only when every revert threshold is crossed. Otherwise report.",
  ],
  sentinel: [
    "Read the error reporter for issues new or regressed inside the lookback window.",
    "File one ticket per issue that clears the bar for events and users, with the stack trace's first project frame and a link back.",
    "Stop at the daily cap and say that you stopped: a flood of tickets is an outage of its own.",
  ],
  reviewer: [
    "Review one open pull request at its current head with every reviewer on the panel, each a runner and a model of its own.",
    "Merge the findings two reviewers agree on into one, tag each P1–P3, and sign it with the reviewers that made it.",
    "Advise only: never fail a check, and never let a failed reviewer stop the others.",
  ],
};

function renderedPrompt(context: DemoPageContext, role: LoopRole, loop: string): string {
  const fragments = fragmentsOf(context);
  const fragment = (kind: PromptFragmentView["kind"]): string => fragments.find((entry) => entry.kind === kind)?.text ?? "";
  const gates = gatesOf(context);
  const sections = [
    `# Ralph: ${role}`,
    "",
    `You are \`${loop}\`, a ${role} loop on ${context.repo}. This is one iteration: do one piece of work, record it, and stop.`,
    "",
    "## Your job",
    "",
    ...ROLE_BRIEFS[role].map((line) => `- ${line}`),
    "",
    "## Where you are",
    "",
    `- Worktree: \`${loopWorktreeOf(context, loop)}\``,
    `- Base branch: \`origin/${context.baseBranch}\``,
    `- Tickets: \`${context.tracker.prefix}<n>\` on the project's ${context.tracker.kind} tracker, always through \`tracker/tracker.ts\``,
    `- Labels: \`${loop}-wip\`, \`${loop}-blocked\`, \`${loop}-done\``,
    "",
    "## Gates",
    "",
    ...(gates.length === 0 ? ["The project declares no gates."] : gates.map((gate) => `- ${gate.name}: \`${gate.command}\``)),
    "",
    "## Rules that do not bend",
    "",
    "- Nothing here may hang. A wait that fails falls back to what the loop did before; it never stops the loop.",
    "- Every ticket read and write goes through the tracker CLI, never the forge's own.",
    "- Never force-push a branch you did not create in this iteration.",
    "- Write your journal entry before the last checkpoint: an iteration nobody can read back did not happen.",
    "",
    "## The project",
    "",
    fragment("prompt") === "" ? "(The project's config names no prompt fragment.)" : fragment("prompt"),
  ];
  if (role === "coder" && fragment("coder") !== "") sections.push("", "## For coders", "", fragment("coder"));
  if (fragment("plan") !== "") sections.push("", "## The plan", "", fragment("plan"));
  return sections.join("\n");
}

/** `GET /api/settings/prompts`: the fragments the config names and one rendered prompt per roster role. */
export function demoSettingsPrompts(context: DemoPageContext): ProjectPromptsView {
  // As live: each role is rendered as the first roster loop holding it.
  const firsts = new Map<LoopRole, string>();
  for (const loop of context.roster) if (!firsts.has(loop.role)) firsts.set(loop.role, loop.name);
  const roles = [...firsts];
  const renders = roles.map(([role, loop], index): PromptRenderView => {
    // The showcase's last role fails to render, so the tab that says why is there to open.
    if (isShowcase(context) && roles.length > 1 && index === roles.length - 1) {
      return {
        role,
        loop,
        prompt: null,
        error: `models.ts --render-prompt exited 1: prompts/${role}.md names {{PROJECT_ESCALATION_CONTACT}}, and no fragment under ${context.path}/.ralph defines it`,
      };
    }
    return { role, loop, prompt: renderedPrompt(context, role, loop), error: null };
  });
  return { fragments: fragmentsOf(context), renders, problems: [] };
}

/* ---------------------------------------------- GET /api/settings/suggestions */

/** `GET /api/settings/suggestions`: what Settings offers to add. */
export function demoSettingsSuggestions(context: DemoPageContext): SettingsSuggestionsView {
  const manager = managerOf(context);
  const showcase = isShowcase(context);
  const has = new Set(gatesOf(context).map((gate) => gate.name));
  // Scripts a `package.json` could hold, in the live offer's order; a gate the config already has is never offered again.
  const scripts = showcase ? ["lint:css", "test:unit", "test:integration", "check", "e2e", "tsc"] : ["lint", "typecheck", "test", "test:unit", "build"];
  const gates =
    manager === null
      ? []
      : scripts
          .map((script) => ({ name: script.replace(/:/g, "-"), command: `${manager} run ${script}` }))
          .filter((gate) => !has.has(gate.name))
          .slice(0, showcase ? scripts.length : 1 + variantOf(context, "offers", 3));
  // One project in five could not ask the repository which checks it reports.
  const unread = !showcase && variantOf(context, "reported-checks-c", 5) === 0;
  const pipeline = pipelineCheckOf(context);
  const checks = showcase ? [pipeline, "codeql", "lint", "preview-build", "test", "test-e2e", "typecheck"] : [pipeline, "test", ...(variantOf(context, "lint-check", 2) === 0 ? ["lint"] : [])];
  return {
    packageManager: manager,
    install: manager === null ? null : INSTALL[manager],
    gates,
    envFiles: showcase ? [".env", ".env.local", ".env.test.local"] : [[], [".env"], [".env", ".env.local"]][variantOf(context, "env-files", 3)]!,
    checks: unread ? [] : [...checks].sort(),
    checksProblem: unread ? "gh api exited 1: API rate limit exceeded; the check names are read again in a few minutes" : null,
  };
}

/* ------------------------------------------------ GET /api/settings/gates/run */

/** The live runner's limit and tail (`DEFAULT_LIMIT_MS`, `DEFAULT_TAIL_LINES` in `gate-run.ts`). */
const GATE_LIMIT_MS = 20 * MINUTE;
const GATE_TAIL_LINES = 40;

/** How long each gate of a demo run takes, by its place: short enough to watch a Run all through. */
const GATE_SECONDS = [12, 8, 30, 20, 10] as const;
const gateMs = (index: number): number => GATE_SECONDS[index % GATE_SECONDS.length]! * SECOND;

/** How a run ends: on which gate, how, and how far into that gate. */
interface GateEnding {
  at: number;
  state: Exclude<GateRunState, "running">;
  /** How long the last gate ran before it ended. */
  afterMs: number;
  exitCode: number | null;
  /** A spawn failure: the gate never ran, so it printed nothing. */
  error: string | null;
}

const TEST_AREAS = ["cart", "checkout", "search", "orders", "account", "catalog"] as const;
const TEST_UNITS = ["totals", "discounts", "shipping", "tax", "filters", "pagination", "receipts", "sessions"] as const;
/** 48 made-up test files: more than the tail keeps, so a full test gate's output is truncated as a real one's is. */
const TEST_FILES: readonly string[] = TEST_AREAS.flatMap((area) => TEST_UNITS.map((unit) => `src/${area}/${unit}.test.ts`));

/** What a gate prints when it ends in `state`, whole; a gate still running has printed the start of it. */
function gateLines(gate: Gate, state: Exclude<GateRunState, "running">): string[] {
  if (gate.name.startsWith("test") || gate.name === "e2e") {
    const ok = (file: string, index: number): string => ` ok   ${file} (${3 + (index % 7)} tests) ${40 + ((index * 37) % 400)}ms`;
    if (state === "passed") {
      return [...TEST_FILES.map(ok), "", ` Test Files  ${TEST_FILES.length} passed (${TEST_FILES.length})`, "      Tests  271 passed (271)", "   Duration  18.42s"];
    }
    if (state === "failed") {
      return [
        ...TEST_FILES.map((file, index) => (index === 9 || index === 30 ? ` FAIL ${file} (${3 + (index % 7)} tests | 1 failed) ${900 + index}ms` : ok(file, index))),
        "",
        ` FAIL  ${TEST_FILES[9]} > applies the discount once`,
        "AssertionError: expected 1800 to be 1620 // Object.is equality",
        "  - Expected: 1620",
        "  + Received: 1800",
        ` FAIL  ${TEST_FILES[30]} > pages past 50 orders`,
        "Error: expected the second page to hold 12 orders, got 0",
        "",
        ` Test Files  2 failed | ${TEST_FILES.length - 2} passed (${TEST_FILES.length})`,
        "      Tests  2 failed | 269 passed (271)",
        `error: script "${gate.name}" exited with code 1`,
      ];
    }
    // Stopped by the limit or by the operator: the files it got through, and the one it was on.
    return [...TEST_FILES.slice(0, state === "timeout" ? 31 : 11).map(ok), ` RUN  ${TEST_FILES[state === "timeout" ? 31 : 11]}`];
  }
  if (state === "passed") return [`$ ${gate.command}`, `${gate.name}: no problems found`, "Done in 4.1s"];
  if (state === "failed") {
    return [
      `$ ${gate.command}`,
      "src/cart/totals.ts:41:9  error  'subtotal' is assigned a value but never used",
      "src/checkout/payment.ts:118:27  error  Argument of type 'string | undefined' is not assignable to parameter of type 'string'",
      "",
      "Found 2 errors in 2 files.",
      `error: script "${gate.name}" exited with code 1`,
    ];
  }
  return [`$ ${gate.command}`, `${gate.name}: checking 214 files`];
}

/**
 * A run of `gates` that started at `startMs`, as it stands at `nowMs`: the
 * live runner's own view, gate by gate, with the one tail a Run all keeps.
 * `all` says whether the view carries the sequence, as the live `launch` does.
 */
function gateRunAt(gates: readonly Gate[], startMs: number, nowMs: number, ending: GateEnding, all: boolean): GateRunView {
  const elapsed = nowMs - startMs;
  const steps: GateRunStepView[] = [];
  const lines: string[] = [];
  let cursor = 0;
  let current = 0;
  let running = false;
  let over = false;
  for (const [index, gate] of gates.entries()) {
    const step = { gate: gate.name, command: gate.command };
    if (over || running) {
      // Never reached: still queued behind the gate in flight, or skipped because the run ended first.
      steps.push({ ...step, state: over ? "skipped" : "queued", startedAt: null, durationMs: null, exitCode: null });
      continue;
    }
    current = index;
    const last = index === ending.at;
    const lasts = last ? ending.afterMs : gateMs(index);
    const state = last ? ending.state : "passed";
    const printed = last && ending.error !== null ? [] : gateLines(gate, state);
    if (all) lines.push(`--- ${gate.name}: ${gate.command}`);
    if (elapsed < cursor + lasts) {
      running = true;
      steps.push({ ...step, state: "running", startedAt: iso(startMs + cursor), durationMs: null, exitCode: null });
      lines.push(...printed.slice(0, Math.floor((printed.length * (elapsed - cursor)) / lasts)));
      continue;
    }
    steps.push({ ...step, state, startedAt: iso(startMs + cursor), durationMs: lasts, exitCode: last ? ending.exitCode : 0 });
    lines.push(...printed);
    cursor += lasts;
    over = last;
  }
  const kept = lines.slice(-GATE_TAIL_LINES);
  const on = gates[current]!;
  return {
    gate: on.name,
    command: on.command,
    state: running ? "running" : ending.state,
    startedAt: iso(startMs),
    durationMs: running ? null : cursor,
    exitCode: running ? null : ending.exitCode,
    output: kept.join("\n"),
    truncated: kept.length < lines.length,
    limitMs: GATE_LIMIT_MS,
    error: running ? null : ending.error,
    ...(all ? { sequence: steps } : {}),
  };
}

/** How long a run takes from its start to `ending`. */
const runMs = (ending: GateEnding): number => Array.from({ length: ending.at }, (_, index) => gateMs(index)).reduce((sum, ms) => sum + ms, 0) + ending.afterMs;

const passedAt = (gates: readonly Gate[]): GateEnding => ({ at: gates.length - 1, state: "passed", afterMs: gateMs(gates.length - 1), exitCode: 0, error: null });
const failedAt = (at: number): GateEnding => ({ at, state: "failed", afterMs: Math.round(gateMs(at) * 0.7), exitCode: 1, error: null });

/** How often the showcase starts a new Run all: long enough to read how the last one ended. */
export const DEMO_GATE_CYCLE_MS = 3 * MINUTE;

/**
 * The showcase's run: a Run all that starts again every `DEMO_GATE_CYCLE_MS`
 * and ends a different way each time, in this order: failed, passed, timed
 * out, stopped, never started. The page polls a run in flight, so a visitor
 * watches the gates go by; the two ends nobody could wait for (the 20 minute
 * limit, a spawn failure) are shown already over, ended at the cycle's start.
 */
function showcaseGateRun(context: DemoPageContext): GateRunView {
  const gates = gatesOf(context);
  const cycle = Math.floor(context.nowMs / DEMO_GATE_CYCLE_MS);
  const cycleStart = cycle * DEMO_GATE_CYCLE_MS;
  const test = Math.min(2, gates.length - 1);
  const endings: readonly { ending: GateEnding; watched: boolean }[] = [
    { ending: failedAt(test), watched: true },
    { ending: passedAt(gates), watched: true },
    { ending: { at: test, state: "timeout", afterMs: GATE_LIMIT_MS, exitCode: null, error: null }, watched: false },
    { ending: { at: Math.min(3, gates.length - 1), state: "stopped", afterMs: 9 * SECOND, exitCode: null, error: null }, watched: true },
    {
      ending: { at: 0, state: "failed", afterMs: 40, exitCode: null, error: `could not start gate '${gates[0]!.name}': spawn bash ENOENT` },
      watched: false,
    },
  ];
  const { ending, watched } = endings[cycle % endings.length]!;
  return gateRunAt(gates, watched ? cycleStart : cycleStart - runMs(ending), context.nowMs, ending, true);
}

/** `GET /api/settings/gates/run`: the project's latest gate run, or null when none has run. */
export function demoGateRun(context: DemoPageContext): GateRunAnswer {
  if (isShowcase(context)) return { run: showcaseGateRun(context) };
  const gates = gatesOf(context);
  const one = (gate: Gate, agoMs: number, ending: GateEnding): GateRunView => gateRunAt([gate], context.nowMs - agoMs, context.nowMs, ending, false);
  const lastGate = gates[gates.length - 1]!;
  switch (variantOf(context, "gate-run-h", 6)) {
    case 0:
      // Nobody has pressed Run on this project since the dashboard started.
      return { run: null };
    case 1:
      return { run: one(gates[0]!, 2 * HOUR + 14 * MINUTE, passedAt([gates[0]!])) };
    case 2:
      return { run: one(gates[0]!, 35 * MINUTE, failedAt(0)) };
    case 3:
      return { run: gateRunAt(gates, context.nowMs - 26 * HOUR, context.nowMs, passedAt(gates), true) };
    case 4:
      return { run: gateRunAt(gates, context.nowMs - 50 * MINUTE, context.nowMs, failedAt(1), true) };
    default:
      return { run: one(lastGate, 4 * DAY, passedAt([lastGate])) };
  }
}

/* -------------------------------------- GET /api/settings/worktrees/check?folder= */

const trimmed = (folder: string): string => folder.replace(/\/+$/, "") || "/";
const within = (parent: string, path: string): boolean => path === parent || path.startsWith(`${parent}/`);

/**
 * `GET /api/settings/worktrees/check?folder=`: whether `folder` may hold the
 * project's agent worktrees, in the live registry's words. The demo host has
 * one writable place, its home; a folder anywhere else is refused as one that
 * cannot be created.
 */
export function demoWorktreesCheck(context: DemoPageContext, folder: string): WorktreesFolderCheck {
  const home = homeOf(context);
  const path = trimmed(folder);
  const listed = worktreesOf(context);
  const inEffect = worktreesDirOf(context);
  // As live: the worktrees in the folder in effect now, whatever folder is asked about.
  const staying = listed === null ? null : listed.filter((entry) => !entry.main && within(inEffect, entry.path) && entry.path !== inEffect).length;
  const answer = (problem: string | null, willCreate: boolean): WorktreesFolderCheck => ({ folder, problem, willCreate, staying });
  if (!folder.startsWith("/")) return answer(`must be an absolute path; got '${folder}'`, false);
  if (!within(home, path) && !within("/tmp", path)) {
    const root = `/${path.split("/")[1] ?? ""}`;
    return answer(`${root} is not writable, so ${folder} cannot be created there`, false);
  }
  if (within(context.path, path)) return answer(`${folder} is inside this project's own checkout at ${context.path}`, false);
  // The folders the demo host already has; any other is created by the next Add agent.
  const exists = [home, "/tmp", `${home}/worktrees`, `${home}/agents`, inEffect, defaultWorktreesDirOf(context)].includes(path);
  return answer(null, !exists);
}

/* ------------------------------------------------------------ GET /api/labels */

/** What each role needs beyond its loop's own triple: the vocabularies `roles/roles.ts` declares, plus a coder's frontier labels. */
const ROLE_LABELS: Record<LoopRole, readonly string[]> = {
  coder: ["migration-applied", ...CODER_FRONTIER_LABELS],
  triager: ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human", "wontfix", "spec", "duplicate"],
  "ci-doctor": ["ci-health", "priority:urgent"],
  "pr-medic": [],
  clerk: [],
  verifier: ["following", "verified", "unexercised", "inconclusive", "needs-human"],
  sentinel: ["ready-for-human"],
  reviewer: [],
};

/** How the repository shows a label a loop needs: its colour, and a description where someone wrote one. */
const LABEL_LOOKS: Record<string, { color: string; description: string | null }> = {
  "migration-applied": { color: "5319e7", description: "The migration this ticket ships has been applied to production" },
  "ready-for-agent": { color: "0e8a16", description: "A coder loop may take this" },
  "priority:urgent": { color: "b60205", description: "Taken before everything else on the frontier" },
  "needs-triage": { color: "fbca04", description: "Nobody has looked at this yet" },
  "needs-info": { color: "d4c5f9", description: "Waiting on the reporter" },
  "ready-for-human": { color: "1d76db", description: "Needs a decision a loop may not make" },
  wontfix: { color: "ffffff", description: null },
  spec: { color: "c5def5", description: "A written spec: its tickets link back here" },
  duplicate: { color: "cfd3d7", description: null },
  "ci-health": { color: "e99695", description: "A red or flaky check on the base branch" },
  following: { color: "bfdadc", description: "The verifier is watching this change in production" },
  verified: { color: "0e8a16", description: "Watched for its whole window without a regression" },
  unexercised: { color: "fef2c0", description: "Nobody used the change during its window" },
  inconclusive: { color: "d4c5f9", description: null },
  "needs-human": { color: "b60205", description: "The verifier saw something it will not judge alone" },
};

const tripleLook = (loop: string, suffix: string): { color: string; description: string | null } =>
  suffix === "wip"
    ? { color: "fbca04", description: `Claimed by the ${loop} loop` }
    : suffix === "blocked"
      ? { color: "d93f0b", description: `The ${loop} loop gave this up, and said why in a comment` }
      : // Nobody describes a done label.
        { color: "0e8a16", description: null };

/** Labels the repository carries that no loop needs. */
const OTHER_LABELS: readonly Pick<ProjectLabelView, "name" | "color" | "description">[] = [
  { name: "bug", color: "d73a4a", description: "Something isn't working" },
  { name: "enhancement", color: "a2eeef", description: "New feature or request" },
  { name: "documentation", color: "0075ca", description: null },
  { name: "good first issue", color: "7057ff", description: "Good for newcomers" },
  { name: "question", color: "d876e3", description: null },
  { name: "area:checkout", color: "c2e0c6", description: "Cart, payment and order confirmation" },
  { name: "area:search", color: "c2e0c6", description: null },
  { name: "dependencies", color: "0366d6", description: "Pull requests that update a dependency file" },
  {
    name: "customer-reported-and-waiting-on-a-reply-from-support",
    color: "f9d0c4",
    description:
      "Reported by a customer through support, who is waiting to hear back: say something on the ticket within two working days, even when the answer is that nothing has changed yet",
  },
];

/** `GET /api/labels`: every label the roster's loops need, then the repository's other labels. */
export function demoLabels(context: DemoPageContext): LabelsView {
  const showcase = isShowcase(context);
  const problems: string[] = [];
  // One project in four could not list the repository's labels: every label then reads unknown, never missing.
  const unlisted = !showcase && variantOf(context, "labels-a", 4) === 3;
  if (unlisted) problems.push(`cannot read ${context.repo}'s labels: gh label list exited 1: HTTP 502 from api.github.com`);
  // The showcase's last loop is the one whose labels could not be worked out, so the page has a problem to show beside its rows.
  const unreadLoop = showcase && context.roster.length > 2 ? context.roster[context.roster.length - 1]!.name : null;
  if (unreadLoop !== null) problems.push(`cannot work out ${unreadLoop}'s labels: preflight --labels exited 1: its worktree is on a detached HEAD`);

  const needed = new Map<string, { name: string; usedBy: LabelUserView[]; look: { color: string; description: string | null } }>();
  for (const { name: loop, role } of context.roster) {
    if (loop === unreadLoop) continue;
    const add = (name: string, look: { color: string; description: string | null }): void => {
      // Compared case-insensitively, as GitHub compares labels.
      const known = needed.get(name.toLowerCase());
      if (known === undefined) needed.set(name.toLowerCase(), { name, usedBy: [{ loop, role }], look });
      else if (!known.usedBy.some((user) => user.loop === loop)) known.usedBy.push({ loop, role });
    };
    for (const suffix of ["wip", "blocked", "done"]) add(`${loop}-${suffix}`, tripleLook(loop, suffix));
    for (const name of ROLE_LABELS[role]) add(name, LABEL_LOOKS[name] ?? { color: "ededed", description: null });
  }

  // What the repository lacks: on the showcase the second loop's triple was never finished and two role labels are
  // gone; elsewhere at most one label, on one project in four.
  const missing = new Set<string>();
  const second = context.roster[1]?.name ?? context.roster[0]?.name;
  if (showcase && second !== undefined) for (const name of [`${second}-blocked`, `${second}-done`, "migration-applied", "inconclusive"]) missing.add(name);
  if (!showcase && variantOf(context, "labels-a", 4) === 2 && second !== undefined) missing.add(`${second}-blocked`);

  const labels: ProjectLabelView[] = [...needed.values()].map(({ name, usedBy, look }) => {
    if (unlisted) return { name, usedBy, onRepo: null, color: null, description: null };
    if (missing.has(name)) return { name, usedBy, onRepo: false, color: null, description: null };
    return { name, usedBy, onRepo: true, ...look };
  });
  // The repository's leftovers are known only when its labels were listed.
  const others = unlisted ? [] : OTHER_LABELS.slice(0, showcase ? OTHER_LABELS.length : 2 + variantOf(context, "other-labels", 4)).filter((label) => !needed.has(label.name));
  return {
    project: context.id,
    repo: context.repo,
    labels: [...labels, ...others.map((label): ProjectLabelView => ({ ...label, usedBy: [], onRepo: true }))],
    problems,
  };
}

/* ------------------------------------------------------ GET /api/agents/guide */

/**
 * The demo's own short guide, in the shape the panel parses (an opening note
 * that declares the examples, a checklist table, twelve numbered steps, a
 * troubleshooting table). The live route sends `docs/adding-an-agent.md` from
 * the harness checkout, which a browser cannot read, and the dashboard may
 * hold no copy of that file's tables (`guide-model.test.ts`): so this is
 * written fresh, shorter, and says so in its first line.
 */
const GUIDE_MARKDOWN = [
  "# Adding a new agent (demo edition)",
  "",
  "A short version of the harness's guide, written for the demo: the real one is read from the",
  "machine's harness checkout and is several times longer.",
  "",
  "The examples use the values of a project called acme-app: repo `example-org/acme-app`, base branch `main`,",
  "main checkout `/home/demo/acme-app`, loop worktrees under",
  "`/home/demo/worktrees/acme-app/<name>-loop`, harness at `~/ralph`. Replace",
  "`nova` with the new name throughout.",
  "",
  "## Checklist",
  "",
  "| # | Step | Where | If you skip it |",
  "|---|------|-------|----------------|",
  "| 1 | Pick a name | nowhere yet | the config check turns the roster PR down |",
  "| 2 | Pick its role | nowhere yet | it gets another role's labels and lineup |",
  "| 3 | Add it to the roster by PR, and merge | `.ralph/config.json` in the project | Start stays locked while the card reads `pending-merge` |",
  "| 4 | Create the worktree | the dashboard's **Add agent** | the loop has nowhere to run |",
  "| 5 | Refresh the worktree once the PR merged | the loop's worktree | it starts from a config that does not list it |",
  "| 6 | Create its labels | the project's tracker | startup is refused over a label that is not there |",
  "| 7 | Give it a lineup | the harness's `models.json` | it runs on the project's default models |",
  "| 8 | Route it (only with difficulty routing on) | the harness's `jav.json` | it finds no work and waits |",
  "| 9 | Install dependencies | the loop's worktree | the first iteration's gates fail on missing modules |",
  "| 10 | Check secrets and refused files | the loop's worktree | startup is refused, or a secret is silently absent |",
  "| 11 | Run preflight by hand | the loop's worktree | you find all of the above overnight instead |",
  "| 12 | Start it | the dashboard | nothing: this is the last step |",
  "",
  "## 1. Pick a name",
  "",
  "One lowercase word, unique among the project's loops. It becomes the label prefix (`nova-wip`),",
  "the branch prefix (`nova/123-short-title`) and the name in every log line.",
  "",
  "## 2. Pick its role",
  "",
  "`coder`, `triager`, `ci-doctor`, `pr-medic`, `clerk`, `verifier` or `sentinel`. The role decides",
  "which labels the loop needs, which prompt it runs and what its gate waits for. Changing it later",
  "is a second roster PR.",
  "",
  "## 3. Add it to the roster, by pull request",
  "",
  "The roster is the `loops` list in the project's config on `origin/main`:",
  "",
  "```json",
  '{ "loops": ["ralph", "nova"], "roles": { "nova": "coder" } }',
  "```",
  "",
  "Add agent opens this PR for you against `example-org/acme-app`. Merge it: until then the new agent's",
  "card reads `pending-merge` and Start is refused.",
  "",
  "## 4. Create the worktree",
  "",
  "```sh",
  "git -C /home/demo/acme-app worktree add /home/demo/worktrees/acme-app/nova-loop origin/main",
  "echo nova > /home/demo/worktrees/acme-app/nova-loop/.ralph/loop-name",
  "```",
  "",
  "Add agent does both. The `loop-name` file is what makes the loop claim work as `nova`.",
  "",
  "## 5. Refresh the worktree after the roster PR merges",
  "",
  "```sh",
  "git -C /home/demo/worktrees/acme-app/nova-loop fetch origin",
  "git -C /home/demo/worktrees/acme-app/nova-loop reset --hard origin/main",
  "```",
  "",
  "Start does this too; by hand it is only needed when you run preflight first.",
  "",
  "## 6. Create the labels",
  "",
  "Every loop needs `nova-wip`, `nova-blocked` and `nova-done`; its role may need more (the Labels",
  "page lists them, and marks the ones the repository lacks). Add agent creates the three.",
  "",
  "## 7. Give it a lineup (`models.json`)",
  "",
  "Without a block of its own the loop uses the project's default lineup, which is a fine place to",
  "start. Add one in the harness's `models.json` under `acme-app` when it should run other models.",
  "",
  "## 8. Route it in `jav.json` (only if Jav is on)",
  "",
  "With difficulty routing on, a loop takes only the difficulties routed to it. One with no route",
  "takes nothing, and looks idle rather than broken.",
  "",
  "## 9. Install dependencies",
  "",
  "```sh",
  "cd /home/demo/worktrees/acme-app/nova-loop && bun install --frozen-lockfile",
  "```",
  "",
  "A project with worktree setup steps (Settings) runs them when the worktree is created, and",
  "this step is then already done.",
  "",
  "## 10. Secrets and refused files",
  "",
  "The loop gets its secrets from the project's secrets source at startup, never from a file in",
  "the worktree. A file the project's config refuses (an `.env.local`, say) stops the start: it",
  "would shadow what the harness injects.",
  "",
  "## 11. Preflight and frontier gate, by hand",
  "",
  "```sh",
  "cd /home/demo/worktrees/acme-app/nova-loop && bun ~/ralph/loop/preflight.ts",
  "```",
  "",
  "Every line should read ready. The new agent's card runs the same check and shows its verdict.",
  "",
  "## 12. Start and verify",
  "",
  "Press Start on the card. Within a minute the loop's page shows its first iteration, and its",
  "log lines begin `Nova:`.",
  "",
  "## Troubleshooting",
  "",
  "| What you see | Why | What to do |",
  "|---|---|---|",
  "| the card stays on `pending-merge` | the roster PR is still open | merge it (step 3) |",
  "| startup refused, naming a `nova-...` label | one of its labels was never created | step 6, or Retry labels on the card |",
  "| the loop claims work under another loop's name | its worktree has no `loop-name` file | step 4 |",
  "| it runs, and never picks a ticket | routing is on and nothing is routed to it | step 8 |",
  "| the first iteration fails every gate | dependencies were never installed | step 9 |",
  "| startup refused over a file in the worktree | a refused file is present | delete it (step 10) |",
  "",
  "## Removing an agent",
  "",
  "Stop it, then delete its worktree from the dashboard: that opens the PR taking it off the roster.",
].join("\n");

/** `GET /api/agents/guide`: the guide, and the project's values for its examples. */
export function demoAgentGuide(context: DemoPageContext): GuideView {
  return {
    markdown: GUIDE_MARKDOWN,
    values: { project: context.id, repo: context.repo, baseBranch: context.baseBranch, root: context.path, worktrees: worktreesDirOf(context) },
    problem: null,
  };
}

/* ------------------------------------------- GET /api/agents/progress?name= */

/** When each step of a demo Add agent run begins, and when the run answers. */
const ADD_STEP_STARTS: Record<AddStepKey, number> = { worktree: 0, setup: 6 * SECOND, labels: 20 * SECOND, pr: 26 * SECOND };
const ADD_RUN_MS = 32 * SECOND;
/** How often the showcase starts a new Add agent run: the run, then long enough to read how it ended. */
export const DEMO_ADD_CYCLE_MS = 48 * SECOND;

/** How one step ends, and what it then says. */
type AddEnd = { state: Exclude<AddStepState, "waiting" | "running">; detail: string };

/**
 * An Add agent run that began at `startMs`, as it stands at `nowMs`. A step
 * that fails where the live run stops (the worktree, its setup) ends the run:
 * every later step is then skipped, as the live `finish` leaves them.
 */
function addRunAt(name: string, startMs: number, nowMs: number, ends: Record<AddStepKey, AddEnd>, stopsAt: AddStepKey | null): AddProgressView {
  const elapsed = nowMs - startMs;
  const stopIndex = stopsAt === null ? ADD_STEPS.length : ADD_STEPS.indexOf(stopsAt);
  const stopMs = stopsAt === null ? ADD_RUN_MS : (ADD_STEPS[stopIndex + 1] === undefined ? ADD_RUN_MS : ADD_STEP_STARTS[ADD_STEPS[stopIndex + 1]!]);
  const finished = elapsed >= stopMs;
  const steps = ADD_STEPS.map((key, index): AddStepView => {
    const next = ADD_STEPS[index + 1];
    const endsAt = next === undefined ? ADD_RUN_MS : ADD_STEP_STARTS[next];
    if (index > stopIndex) return { key, state: finished ? "skipped" : "waiting", detail: "" };
    if (elapsed >= endsAt) return { key, ...ends[key] };
    return { key, state: elapsed >= ADD_STEP_STARTS[key] ? "running" : "waiting", detail: "" };
  });
  return { name, startedAt: iso(startMs), steps, finished };
}

/**
 * `GET /api/agents/progress?name=`: the latest Add agent run for `name`.
 *
 * On the showcase every name has a run in flight that starts again every
 * `DEMO_ADD_CYCLE_MS` and ends one of three ways in turn: everything done, the
 * setup failed (labels and PR skipped), or the labels and the PR both failed.
 * Elsewhere a roster loop's run is the one that added it, long finished, and
 * any other name has none.
 */
export function demoAddProgress(context: DemoPageContext, name: string): { progress: AddProgressView | null } {
  const worktree = `${worktreesDirOf(context)}/${name}-loop`;
  const setup = setupStepsOf(context);
  const done: Record<AddStepKey, AddEnd> = {
    worktree: { state: "done", detail: worktree },
    setup: setup.length === 0 ? { state: "skipped", detail: "the project has no setup steps" } : { state: "done", detail: `${setup.length} step(s) passed` },
    labels: { state: "done", detail: "every label it needs is there" },
    pr: { state: "done", detail: prUrlOf(context, prNumberOf(context, `roster:${name}`)) },
  };
  if (!isShowcase(context)) {
    const at = context.roster.findIndex((loop) => loop.name === name);
    if (at === -1) return { progress: null };
    const startMs = context.nowMs - (2 + at) * DAY - variantOf(context, `added:${name}`, 20) * HOUR;
    return { progress: addRunAt(name, startMs, context.nowMs, done, null) };
  }
  const cycle = Math.floor(context.nowMs / DEMO_ADD_CYCLE_MS);
  const runs: readonly { ends: Record<AddStepKey, AddEnd>; stopsAt: AddStepKey | null }[] = [
    { ends: done, stopsAt: null },
    { ends: { ...done, setup: { state: "failed", detail: "setup step 'install' failed: exit 1 (error: lockfile had changes, but lockfile is frozen)" } }, stopsAt: "setup" },
    {
      ends: {
        ...done,
        labels: { state: "failed", detail: `could not create ${name}-blocked: gh label create exited 1: HTTP 403 (the token may not write labels)` },
        pr: { state: "failed", detail: `the branch ralph-roster/add-${name} was pushed, but the pull request could not be opened: HTTP 502 from api.github.com` },
      },
      stopsAt: null,
    },
  ];
  const { ends, stopsAt } = runs[cycle % runs.length]!;
  return { progress: addRunAt(name, cycle * DEMO_ADD_CYCLE_MS, context.nowMs, ends, stopsAt) };
}

/* ------------------------------- GET /api/agents/verifier, /api/agents/sentinel */

/** How a rules save lands. One per project: the verifier's and the sentinel's forms read the same config key. */
const configChangesOf = (context: DemoPageContext): ConfigChanges => (isShowcase(context) || variantOf(context, "config-changes", 3) === 0 ? "pr" : "commit");

/** An open rules PR, as the rules lookup reads one: no checks, no mergeability (it never asks for them). */
function rulesPrOf(context: DemoPageContext, kind: "verifier" | "sentinel" | "reviewer", agoMs: number): RosterPrView {
  // The branch's stamp is when the save was made, as the live branch name carries it.
  const stamp = agoOf(context, agoMs).replace(/[-:]/g, "").slice(0, 15);
  return { url: prUrlOf(context, prNumberOf(context, `${kind}-rules`)), branch: `ralph-roster/${kind}-rules-${stamp}`, state: "open" };
}

const hasRole = (context: DemoPageContext, role: LoopRole): boolean => context.roster.some((loop) => loop.role === role);

/** `GET /api/agents/verifier`: the verifier's rules as the base branch's config spells them. */
export function demoVerifier(context: DemoPageContext): VerifierView {
  const rostered = hasRole(context, "verifier");
  const view = (configured: boolean, rules: VerifierRulesView | null, pending: RosterPrView | null): VerifierView => ({
    baseBranch: context.baseBranch,
    rostered,
    configured,
    rules,
    pending,
    configChanges: configChangesOf(context),
  });
  if (isShowcase(context)) {
    // Every key spelled, none at its default, and a rules PR waiting: the form with nothing left implicit.
    const rules: VerifierRulesView = {
      enabled: true,
      windowHours: 48,
      checkIns: [1, 6, 24, 48],
      trafficFloor: false,
      revert: { rateFactor: 3, minEvents: 25, minUsers: 5 },
      follow: { loopPrs: true, humanPrs: false },
      mode: "act",
    };
    return view(true, rules, rulesPrOf(context, "verifier", 50 * MINUTE));
  }
  if (!rostered) {
    // No verifier loop: mostly no block either (the page offers to connect one); sometimes a block left switched off.
    return variantOf(context, "verifier-off-a", 3) === 2 ? view(true, { enabled: false }, null) : view(false, null, null);
  }
  // A block spells only what somebody chose: the form shows the rest as defaults.
  const spelled: readonly VerifierRulesView[] = [{}, { mode: "report" }, { mode: "act", follow: { humanPrs: false } }, { mode: "observe", windowHours: 12, checkIns: [1, 6, 12] }];
  const pending = configChangesOf(context) === "pr" && variantOf(context, "verifier-pr", 2) === 0 ? rulesPrOf(context, "verifier", 3 * HOUR) : null;
  return view(true, spelled[variantOf(context, "verifier-rules", 5) % spelled.length]!, pending);
}

/**
 * What the demo's sentinel panel (`GET /api/sentinel`, from `crew.ts`) runs
 * on: the defaults, filing tickets, capped at 50 a day. The rules a rostered
 * sentinel's config spells here must fill in to exactly that.
 */
const PANEL_SENTINEL_RULES = { ...SENTINEL_RULE_DEFAULTS, enabled: true, mode: "file", maxPerDay: 50 } as const;

/** `GET /api/agents/sentinel`: the sentinel's rules as the base branch's config spells them. */
export function demoSentinel(context: DemoPageContext): SentinelView {
  const rostered = hasRole(context, "sentinel");
  const view = (configured: boolean, rules: SentinelRulesView | null, pending: RosterPrView | null): SentinelView => ({
    baseBranch: context.baseBranch,
    rostered,
    configured,
    rules,
    pending,
    configChanges: configChangesOf(context),
  });
  // Every key spelled, at the panel's values, and a rules PR waiting.
  if (isShowcase(context)) return view(true, { ...PANEL_SENTINEL_RULES }, rulesPrOf(context, "sentinel", 20 * MINUTE));
  if (rostered) {
    // Only the two keys that differ from the defaults, or `enabled` spelled as well.
    const rules: SentinelRulesView = { mode: PANEL_SENTINEL_RULES.mode, maxPerDay: PANEL_SENTINEL_RULES.maxPerDay };
    return view(true, variantOf(context, "sentinel-spelled", 2) === 0 ? rules : { enabled: true, ...rules }, null);
  }
  switch (variantOf(context, "sentinel-g", 3)) {
    case 0:
      return view(false, null, null);
    case 1:
      // Somebody pressed Connect: the PR that sets a sentinel up is open, and the block is not on the base branch yet.
      return view(false, null, rulesPrOf(context, "sentinel", 6 * HOUR));
    default:
      // A block left behind by a sentinel that was taken off the roster, switched off.
      return view(true, { enabled: false, mode: "observe" }, null);
  }
}

/** `GET /api/agents/reviewer`: the reviewer's rules as the base branch's config spells them (loggd#3618). */
/**
 * What the showcase's Reviewer sheet and its Reviewer panel (`showcase.ts`)
 * both read: every rule spelled, none at its default, the skip lists and the
 * docs and tests patterns included, so the sheet and the panel never disagree.
 */
export const SHOWCASE_REVIEWER_RULES = {
  enabled: true,
  mode: "comment",
  settleMinutes: 10,
  maxPerDay: 25,
  skipAuthors: ["renovate[bot]", "acme-release-bot"],
  skipBranchPrefixes: ["renovate/", "release/"],
  docsPattern: "^(docs/|site/)|\\.(md|mdx)$",
  testsPattern: "^acceptance/|\\.(test|spec)\\.tsx?$",
} as const satisfies ReviewerRules;

export function demoReviewer(context: DemoPageContext): ReviewerView {
  const rostered = hasRole(context, "reviewer");
  const view = (configured: boolean, rules: ReviewerRulesView | null, pending: RosterPrView | null): ReviewerView => ({
    baseBranch: context.baseBranch,
    rostered,
    configured,
    rules,
    pending,
    configChanges: configChangesOf(context),
  });
  // Every rule spelled, none at its default, and a rules PR waiting.
  if (isShowcase(context)) {
    const { skipAuthors, skipBranchPrefixes, ...rest } = SHOWCASE_REVIEWER_RULES;
    return view(true, { ...rest, skipAuthors: [...skipAuthors], skipBranchPrefixes: [...skipBranchPrefixes] }, rulesPrOf(context, "reviewer", 35 * MINUTE));
  }
  // No block is a reviewer on its defaults: observe mode, nothing to connect.
  const spelled: readonly (ReviewerRulesView | null)[] = [null, { mode: "comment" }, { maxPerDay: 20 }];
  const rules = spelled[variantOf(context, "reviewer-rules", 3) % spelled.length]!;
  return view(rules !== null, rules, null);
}

/* --------------------------------------------------- GET /api/claude-accounts */

const runChoice = (account: string, rule: ClaudeAccountsRuleView): ClaudeAccountChoiceView => ({
  verdict: "run",
  account,
  detail: `running on Claude account ${account} (onLimit ${rule.onLimit})`,
});
const ENVIRONMENT: ClaudeAccountChoiceView = { verdict: "default", account: null, detail: "no claudeAccounts rule: the environment's account" };

/** A loop that has no rule of its own: it reads as the project does. */
const follows = (loop: string, project: ClaudeAccountsTargetView): ClaudeAccountsLoopView => ({ loop, own: false, ...project });

/**
 * `GET /api/claude-accounts`: the host's Claude accounts and which one each
 * loop runs on. The same few people appear on every project, but how many
 * accounts are registered differs from project to project, the empty registry
 * included: a real host has one registry, and the demo trades that for
 * showing each state of the page.
 */
export function demoClaudeAccounts(context: DemoPageContext): ClaudeAccountsView {
  const home = homeOf(context);
  const account = (name: string, email: string | null, organization: string | null, loggedIn = true, limitedUntil: string | null = null): ClaudeAccountView => ({
    name,
    configDir: `${home}/.claude-${name}`,
    loggedIn,
    email,
    organization,
    limitedUntil,
  });
  const detectedOf = (entry: ClaudeAccountView): ClaudeAccountDetectedView => ({
    configDir: entry.configDir,
    suggestedName: entry.name,
    loggedIn: entry.loggedIn,
    email: entry.email,
    organization: entry.organization,
    registeredAs: entry.name,
  });
  // The login the host's own `claude` uses, which no rule has to name.
  const machine: ClaudeAccountDetectedView = { configDir: `${home}/.claude`, suggestedName: "default", loggedIn: true, email: "demo@example.org", organization: "Example Org", registeredAs: null };

  if (!isShowcase(context)) {
    const main = account("main", "demo@example.org", "Example Org");
    const backup = account("backup", "sam@example.org", null);
    switch (variantOf(context, "accounts-c", 3)) {
      case 0: {
        // Nothing registered: every loop runs on the machine's own login.
        const project: ClaudeAccountsTargetView = { rule: null, source: "none", choice: ENVIRONMENT };
        return { accounts: [], detected: [machine], project, loops: context.roster.map(({ name }) => follows(name, project)), problems: [], problem: null };
      }
      case 1: {
        // The rule is the committed config's, not this host's.
        const rule: ClaudeAccountsRuleView = { use: ["main"], onLimit: "wait" };
        const project: ClaudeAccountsTargetView = { rule, source: "config", choice: runChoice("main", rule) };
        return { accounts: [main], detected: [machine, detectedOf(main)], project, loops: context.roster.map(({ name }) => follows(name, project)), problems: [], problem: null };
      }
      default: {
        const rule: ClaudeAccountsRuleView = { use: ["main", "backup"], onLimit: "next" };
        const project: ClaudeAccountsTargetView = { rule, source: "override-project", choice: runChoice("main", rule) };
        const own: ClaudeAccountsRuleView = { use: ["backup"], onLimit: "wait" };
        return {
          accounts: [main, backup],
          detected: [machine, detectedOf(main), detectedOf(backup)],
          project,
          // The first loop was moved to the second account by hand; the rest follow the project.
          loops: context.roster.map(({ name }, index) => (index === 0 ? { loop: name, own: true, rule: own, source: "override", choice: runChoice("backup", own) } : follows(name, project))),
          problems: [],
          problem: null,
        };
      }
    }
  }

  // The showcase: an account in each state a row can draw. `backup` has spent its limit and comes back later today,
  // the one stamp here that is meant to lie ahead of the clock.
  const backUntil = agoOf(context, -(2 * HOUR + 40 * MINUTE));
  const accounts: ClaudeAccountView[] = [
    account("main", "demo@example.org", "Example Org"),
    account("backup", "sam@example.org", null, true, backUntil),
    // A limit that has already reset: the account is available again, whatever the stamp still says.
    account("night", "kai@example.org", "Example Org Night Shift", true, agoOf(context, 3 * HOUR)),
    account("spare", null, null, false),
    // Logged in, with a profile that names nobody.
    account("team-shared", null, null),
  ];
  const detected: ClaudeAccountDetectedView[] = [
    machine,
    ...accounts.slice(0, 4).map(detectedOf),
    { configDir: `${home}/.claude-work`, suggestedName: "work", loggedIn: true, email: "robin@example.org", organization: "Example Org", registeredAs: null },
    { configDir: `${home}/.claude-personal`, suggestedName: "personal", loggedIn: true, email: "robin.personal@example.org", organization: null, registeredAs: null },
    { configDir: `${home}/.claude-old-laptop`, suggestedName: "old-laptop", loggedIn: false, email: null, organization: null, registeredAs: null },
    // A second folder for an account already registered under that name: the offered name steps aside.
    { configDir: `${home}/backups/.claude-main`, suggestedName: "main-2", loggedIn: true, email: null, organization: null, registeredAs: null },
  ];
  const projectRule: ClaudeAccountsRuleView = { use: ["main", "backup"], onLimit: "next" };
  const project: ClaudeAccountsTargetView = { rule: projectRule, source: "override-project", choice: runChoice("main", projectRule) };
  const waiting: ClaudeAccountsRuleView = { use: ["backup"], onLimit: "wait" };
  const stopping: ClaudeAccountsRuleView = { use: ["backup"], onLimit: "stop" };
  const committed: ClaudeAccountsRuleView = { use: ["night", "main"], onLimit: "next" };
  const anyOther: ClaudeAccountsRuleView = { use: ["backup", "main", "night", "spare", "team-shared"], onLimit: "next" };
  // One loop per state, in roster order, round again when the roster is longer.
  const states: readonly ((loop: string) => ClaudeAccountsLoopView)[] = [
    (loop) => follows(loop, project),
    (loop) => ({ loop, own: true, rule: waiting, source: "override", choice: { verdict: "wait", account: "backup", detail: `waiting for backup to reset at ${backUntil}` } }),
    (loop) => ({ loop, own: false, rule: committed, source: "config-loop", choice: runChoice("night", committed) }),
    (loop) => ({ loop, own: true, rule: stopping, source: "override", choice: { verdict: "stop", account: "backup", detail: `backup is at its usage limit until ${backUntil} and onLimit is stop` } }),
    // Pinned to the machine's login by hand: an override that holds no rule.
    (loop) => ({ loop, own: true, rule: null, source: "override", choice: ENVIRONMENT }),
    (loop) => ({
      loop,
      own: true,
      rule: anyOther,
      source: "override",
      choice: { verdict: "run", account: "main", detail: `backup is at its usage limit until ${backUntil}: running on Claude account main (onLimit next)` },
    }),
  ];
  return {
    accounts,
    detected,
    project,
    loops: context.roster.map(({ name }, index) => states[index % states.length]!(name)),
    // A part the CLI could not read, beside everything it could.
    problems: ["the account registry holds an entry it skipped: 'Old Laptop' is not an account name"],
    problem: null,
  };
}
