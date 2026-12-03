/**
 * The "Create with agent" chat's first turn: a seeded prompt that asks a
 * FRESH session to write a Custom connector for an app the operator named,
 * filling one Slot (#167).
 *
 * The operator knows the app and the Slot; the agent does not know the
 * harness. So the seed names, per Slot, the interface the connector
 * implements, the tests that say it is right and an existing connector to
 * copy the shape of — the three files an engineer would open first. It also
 * says what the agent must never do: touch the live checkout the loops run
 * from, add an MCP server or agent tool (ADR 0001), or write a token into the
 * repository. Nothing it writes is live until its PR is merged, and the seed
 * says that plainly so neither side mistakes a branch for a Connector.
 *
 * It is PURE — text in, text out — and imports nothing: the dashboard never
 * imports ralph TypeScript (`dashboard/read-only.test.ts`), so the Slot ids
 * below are a copy of `connectors/catalog.ts` SLOTS, and
 * `chat-connector-seed.test.ts` reads that file's text to keep the two equal.
 */

/** The seven Slots, in `connectors/catalog.ts` order, with their titles. */
export const CONNECTOR_SLOTS = [
  { id: "issue-tracker", title: "Issue tracker" },
  { id: "error-monitoring", title: "Error monitoring" },
  { id: "deploys", title: "Deploys" },
  { id: "ci", title: "CI" },
  { id: "chat", title: "Chat and notifications" },
  { id: "secrets", title: "Secrets" },
  { id: "code-review", title: "Code review" },
] as const;

export type ConnectorSlot = (typeof CONNECTOR_SLOTS)[number]["id"];

/** Where a Slot's connector starts from; every path relative to the harness root. */
export interface SlotGuide {
  /** The file holding the interface the connector implements. */
  interface: string;
  /** The tests that say it is right, as prose naming each file in backticks. */
  contract: string;
  /** An existing connector to copy the shape of. */
  example: string;
  /** One sentence a human reads. */
  note: string;
}

export const SLOT_GUIDES: Record<ConnectorSlot, SlotGuide> = {
  "issue-tracker": {
    interface: "tracker/types.ts",
    contract:
      "`tracker/contract.ts` (`trackerContract`, run from the adapter's own test the way `tracker/linear.test.ts` runs it)",
    example: "tracker/linear.ts",
    note: "Every issue read and write goes through the `Tracker` interface, and the shared contract suite proves an adapter keeps it.",
  },
  "error-monitoring": {
    interface: "reporter/types.ts",
    contract: "`reporter/contract.ts` (`reporterContract`, run the way `reporter/posthog.test.ts` runs it)",
    example: "reporter/posthog.ts",
    note: "The sentinel reads error reporters through the `Reporter` interface, and the shared contract suite proves an adapter keeps it.",
  },
  deploys: {
    interface: "verifier/deploys.ts",
    contract:
      "no shared suite: `verifier/deploys.test.ts` pins the Vercel and Netlify readers, and the new reader gets the same cases there",
    example: "verifier/deploys.ts",
    note: "Deploys have no shared contract suite, so the new `DeploySourceReader` copies the Netlify reader's cases in `verifier/deploys.test.ts`.",
  },
  ci: {
    interface: "ci/ci-log.ts",
    contract:
      "no shared suite: `ci/ci-log.test.ts` for the routing, plus the reader's own suite shaped like `ci/gh-actions-log.test.ts`",
    example: "ci/gh-actions-log.ts",
    note: "CI has no shared contract suite; `ci/ci-log.ts` routes a red check to its provider's reader, and the reader gets its own suite.",
  },
  chat: {
    interface: "plugins/plugins.ts",
    contract:
      "no shared suite: `plugins/plugin-boundary.test.ts`, and a `plugin.test.ts` beside the new plugin shaped like the Discord plugin's",
    // The directory, not its files: `plugins/plugin-boundary.test.ts` holds
    // the core to naming no plugin's files, and this module is core.
    example: "plugins/discord",
    note: "Chat has no shared contract suite; a notify plugin implements the hooks in `plugins/plugins.ts` and gets a suite like Discord's.",
  },
  secrets: {
    interface: "secrets/source.ts",
    contract: "`secrets/contract.ts` (`secretSourceContract`, as `secrets/doppler.test.ts` runs it)",
    // There is no `secrets/doppler.ts`: the Doppler source lives beside the
    // interface it implements, as `dopplerSource` in `secrets/source.ts`.
    example: "secrets/source.ts",
    note: "Every named-secret read goes through `SecretSource`, and the shared contract suite proves a source keeps it.",
  },
  "code-review": {
    interface: "review/qodo-review.ts",
    contract: "no shared suite: a suite shaped like `review/qodo-review.test.ts`",
    example: "review/qodo-review.ts",
    note: "Code review has no shared contract suite; the review gate is read by its exit codes, which a suite like Qodo's pins.",
  },
};

/** The ADR the seed holds the agent to: connectors are harness code, not agent tools. */
export const CONNECTOR_ADR = "docs/adr/0001-connectors-fill-slots-not-agent-tools.md";

const SLOT_IDS: readonly string[] = CONNECTOR_SLOTS.map((slot) => slot.id);

export function isConnectorSlot(value: unknown): value is ConnectorSlot {
  return typeof value === "string" && SLOT_IDS.includes(value);
}

const slotTitle = (slot: ConnectorSlot): string => CONNECTOR_SLOTS.find((entry) => entry.id === slot)!.title;

/**
 * The app name as the operator typed it, or null. It lands in a prompt and,
 * slugged, in a branch name, so it is held to plain ASCII words: nothing that
 * reads as an instruction delimiter, a path or a git ref operator.
 */
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

export function connectorAppName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const app = raw.trim();
  return APP_NAME.test(app) ? app : null;
}

/** The app as a branch-safe slug; never empty, so a branch always has a name. */
export function connectorSlug(app: string): string {
  const slug = app
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "custom";
}

/** The worktree's branch: the slug plus the session id's head, so two sessions for one app never share it. */
export function connectorBranch(app: string, id: string): string {
  return `connector/${connectorSlug(app)}-${id.slice(0, 8)}`;
}

export function connectorSeedTitle(app: string, slot: ConnectorSlot): string {
  return `Create ${app} (${slotTitle(slot)})`;
}

export interface ConnectorSeedInput {
  app: string;
  slot: ConnectorSlot;
  branch: string;
  worktree: string;
  harness: string;
}

/**
 * The one command that pushes the branch and opens its PR, as the seed spells
 * it and `CREATE_UNSANDBOXED` (in `chat.ts`) lets out of the sandbox:
 * `<harness>/dashboard/connector-push.sh <clone> <branch>`.
 */
export function connectorPushCommand(harness: string, clone: string, branch: string): string {
  return `${harness.replace(/\/+$/, "")}/dashboard/connector-push.sh ${clone} ${branch}`;
}

/** The first turn of a "Create with agent" session. */
export function buildConnectorSeed(input: ConnectorSeedInput): string {
  const { app, slot, branch, worktree, harness } = input;
  const title = slotTitle(slot);
  const guide = SLOT_GUIDES[slot];
  return [
    `You are in a FRESH session, in a fresh git clone of the Fresnel harness at ${worktree}, on branch \`${branch}\`, made from origin/main.`,
    `Work only there. Never touch ${harness}: it is the live checkout the loops and the dashboard run from.`,
    "Its dependencies are installed already; your commands run in a sandbox with no network.",
    "",
    `Your task: write a Custom connector for ${app} that fills the ${title} Slot (\`${slot}\`).`,
    "",
    `- The interface it implements: \`${guide.interface}\`.`,
    `- Its contract tests: ${guide.contract}.`,
    `- The example to copy the shape of: \`${guide.example}\`.`,
    `- ${guide.note}`,
    "",
    `Read ADR 0001 (\`${CONNECTOR_ADR}\`) first. A connector is harness code that only the harness calls;`,
    "agents get no tools and no MCP servers from it. Never add an MCP server or an agent tool.",
    "",
    "Then:",
    "",
    `1. Implement the ${title} Slot's interface for ${app}.`,
    "2. Make that Slot's contract tests pass for it: `bun x vitest run <files>`, naming the test files.",
    "3. Add its catalog entry in `connectors/catalog.ts` (in CONNECTORS, with its Slot) and its check in `connectors/status.ts`.",
    "4. Run `bun run typecheck` and `bun run lint`, and fix what they report.",
    "5. Update the doc that describes it, in the same change (the AGENTS.md rule).",
    `6. Commit with the subject \`connectors: ${app} ${slot} connector (custom)\`. Write the PR's description in the body of that FIRST commit's message: the PR takes its title and description from it.`,
    `7. Push and open the PR with exactly \`${connectorPushCommand(harness, worktree, branch)}\`.`,
    "   That command, spelled exactly so, is the only one that reaches the network; `git push` and `gh pr create` do not. Never merge, queue, review or comment on the PR: a person does that.",
    "",
    "Nothing you write is active until that PR is merged: the Connector appears on the Connectors page only then.",
    "Never write a token, key or password into the repository; tokens live in the host connector store (`connectors/store.ts`), which the operator fills from the dashboard.",
    "",
    "Start by reading those files, then say your plan in a few lines before writing any code.",
  ].join("\n");
}
