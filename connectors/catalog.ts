/**
 * The Connector catalog (#159): every Connector the harness knows, each in the
 * one Slot it fills. Pure data, no I/O — `connectors/status.ts` judges each
 * entry's state, and every later ticket that adds a Connector adds it here.
 *
 * A Connector fills exactly one Slot by construction (its `slot` field), and
 * is never an agent tool (ADR 0001): it is how the harness itself reaches an
 * outside service for the project.
 */

/**
 * The Slots, in the order every report lists them. `several` says whether
 * more than one Connector may be on in the Slot at once (ADR 0001): only chat,
 * since a team can read the same alerts in Slack and Discord together; every
 * other Slot is read by one Connector, the one the config chooses.
 */
export const SLOTS = [
  { id: "issue-tracker", title: "Issue tracker", several: false },
  { id: "error-monitoring", title: "Error monitoring", several: false },
  { id: "deploys", title: "Deploys", several: false },
  { id: "ci", title: "CI", several: false },
  { id: "chat", title: "Chat and notifications", several: true },
  { id: "secrets", title: "Secrets", several: false },
  { id: "code-review", title: "Code review", several: false },
] as const;

export type SlotId = (typeof SLOTS)[number]["id"];

/**
 * How a Connector's state is read: the key `connectorStatuses` switches on.
 * One per entry today; two entries may share one once a check covers both.
 */
export type ConnectorCheck =
  | "github-issues"
  | "local-tracker"
  | "linear-credential"
  | "jira-credential"
  | "sentry-token"
  | "posthog-token"
  | "github-deployments"
  | "vercel-token"
  | "netlify-token"
  | "buildkite-token"
  | "github-actions-workflows"
  | "slack-settings"
  | "discord-settings"
  | "dotenv-file"
  | "doppler-login"
  | "op-signin"
  | "qodo-fragment";

export const CONNECTORS = [
  { id: "github-issues", slot: "issue-tracker", name: "GitHub issues", builtin: true, check: "github-issues" },
  { id: "local", slot: "issue-tracker", name: "Local", builtin: true, check: "local-tracker" },
  { id: "linear", slot: "issue-tracker", name: "Linear", builtin: false, check: "linear-credential" },
  { id: "jira", slot: "issue-tracker", name: "Jira", builtin: false, check: "jira-credential" },
  { id: "sentry", slot: "error-monitoring", name: "Sentry", builtin: false, check: "sentry-token" },
  { id: "posthog", slot: "error-monitoring", name: "PostHog", builtin: false, check: "posthog-token" },
  { id: "github-deployments", slot: "deploys", name: "GitHub Deployments", builtin: true, check: "github-deployments" },
  { id: "vercel", slot: "deploys", name: "Vercel", builtin: false, check: "vercel-token" },
  { id: "netlify", slot: "deploys", name: "Netlify", builtin: false, check: "netlify-token" },
  { id: "buildkite", slot: "ci", name: "Buildkite", builtin: false, check: "buildkite-token" },
  { id: "github-actions", slot: "ci", name: "GitHub Actions", builtin: false, check: "github-actions-workflows" },
  { id: "slack", slot: "chat", name: "Slack", builtin: false, check: "slack-settings" },
  { id: "discord", slot: "chat", name: "Discord", builtin: false, check: "discord-settings" },
  { id: "dotenv", slot: "secrets", name: "dotenv", builtin: true, check: "dotenv-file" },
  { id: "doppler", slot: "secrets", name: "Doppler", builtin: false, check: "doppler-login" },
  { id: "1password", slot: "secrets", name: "1Password", builtin: false, check: "op-signin" },
  { id: "qodo", slot: "code-review", name: "Qodo", builtin: false, check: "qodo-fragment" },
] as const satisfies readonly { id: string; slot: SlotId; name: string; builtin: boolean; check: ConnectorCheck }[];

export type ConnectorId = (typeof CONNECTORS)[number]["id"];

export interface ConnectorEntry {
  id: ConnectorId;
  slot: SlotId;
  name: string;
  builtin: boolean;
  check: ConnectorCheck;
}
