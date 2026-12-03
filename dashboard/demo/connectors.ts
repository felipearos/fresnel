/**
 * The demo's Connectors page (#159): what each project has plugged into each
 * Slot. The simulated world has no service to probe, so this is laid out from
 * what the project's own facts already say: its tracker picks the issue
 * tracker, a sentinel or verifier on the roster means an error reporter, a
 * ci-doctor means a CI it reads. `kitchen-sink` shows every state a Connector
 * can be in, the one a read could not decide and the page's problems included.
 *
 * Browser-safe: types and `./page-context` only.
 */
import type { ConnectorSlotView, ConnectorState, ConnectorView, ConnectorsView, LoopRole } from "../contracts";
import { SHOWCASE_ID, variantOf, type DemoPageContext } from "./page-context";

/** One Connector's place in the catalog: its Slot, its name, and whether the harness has it built in. */
const CATALOG: readonly { slot: string; title: string; connectors: readonly [id: string, name: string, builtin: boolean][] }[] = [
  { slot: "issue-tracker", title: "Issue tracker", connectors: [["github-issues", "GitHub issues", true], ["local", "Local", true], ["linear", "Linear", false], ["jira", "Jira", false]] },
  { slot: "error-monitoring", title: "Error monitoring", connectors: [["sentry", "Sentry", false], ["posthog", "PostHog", false]] },
  { slot: "deploys", title: "Deploys", connectors: [["github-deployments", "GitHub Deployments", true], ["vercel", "Vercel", false], ["netlify", "Netlify", false]] },
  { slot: "ci", title: "CI", connectors: [["buildkite", "Buildkite", false], ["github-actions", "GitHub Actions", false]] },
  { slot: "chat", title: "Chat and notifications", connectors: [["slack", "Slack", false], ["discord", "Discord", false]] },
  { slot: "secrets", title: "Secrets", connectors: [["dotenv", "dotenv", true], ["doppler", "Doppler", false], ["1password", "1Password", false]] },
  { slot: "code-review", title: "Code review", connectors: [["qodo", "Qodo", false]] },
];

/** What the project says about one Connector, where it says anything: the rest are not chosen. */
type Chosen = Record<string, { state: ConnectorState; as: string | null; detail: string; via?: string }>;

const connected = (as: string | null, detail: string, via?: string): Chosen[string] => ({ state: "connected", as, detail, ...(via === undefined ? {} : { via }) });

function chosenOf(context: DemoPageContext): { chosen: Chosen; problems: string[] } {
  const has = (role: LoopRole): boolean => context.roster.some((entry) => entry.role === role);
  const tracker: Chosen =
    context.tracker.kind === "linear"
      ? { linear: connected("demo@example.org", "Tickets are read from the Linear team the config names.") }
      : context.tracker.kind === "jira"
        ? { jira: connected("demo@example.org", "Tickets are read from the Jira project the config names.") }
        : { "github-issues": connected("example-bot", "Tickets are read from the project's repository.") };
  if (context.id === SHOWCASE_ID) {
    return {
      chosen: {
        ...tracker,
        sentry: connected("example-org", "The sentinel reads unresolved issues; the verifier reads the same project.", "sentinel"),
        "github-deployments": connected("example-bot", "The verifier follows each merge's deployment status."),
        // The read could not decide: neither connected nor missing.
        vercel: { state: "unknown", as: null, detail: "The Vercel API answered 503, so whether the token still works is not known." },
        // Not connected though addable: the verifier reads GitHub Deployments, and connecting Netlify is what points it at a site.
        netlify: { state: "not-connected", as: null, detail: "The verifier reads GitHub Deployments; no Netlify token is stored on this host." },
        buildkite: connected("example-org/kitchen-sink", "Red checks' logs are read from the pipeline."),
        "github-actions": { state: "not-connected", as: null, detail: "A workflow file exists, and the config's required checks name none of its jobs." },
        // Connected, as the plugin doctor's own check says (`doctor.ts`); the channel it posts to is the doctor's finding.
        slack: connected("factory-bot", "High-priority alerts are posted to the channel the Slack plugin names."),
        // Chat holds several at once: Discord on beside Slack, so the page draws two on in one Slot.
        discord: connected("webhook", "High-priority alerts are posted to the channel the webhook belongs to."),
        doppler: connected("example-org / kitchen-sink / dev", "The loops' named secrets are read from this config."),
        dotenv: { state: "not-connected", as: null, detail: "No dotenv file is named: the secrets come from Doppler." },
        "1password": { state: "not-connected", as: null, detail: "not chosen: the project's secrets runner is doppler" },
        qodo: connected("example-org", "Each PR's review findings are read before the coder hands it over."),
      },
      problems: ["The Vercel connector could not be read: the API answered 503 (Service Unavailable)."],
    };
  }
  const chosen: Chosen = { ...tracker };
  if (has("sentinel") || has("verifier")) chosen.sentry = connected("example-org", "Unresolved production errors are read from the project.", has("sentinel") ? "sentinel" : "verifier");
  if (has("verifier")) chosen["github-deployments"] = connected("example-bot", "The verifier follows each merge's deployment status.");
  if (has("ci-doctor") || has("pr-medic")) chosen.buildkite = connected(`example-org/${context.id}`, "Red checks' logs are read from the pipeline.");
  else chosen["github-actions"] = connected("example-bot", "Red checks' logs are read from the workflow runs.");
  // The optional Slots differ from project to project, so the page never reads as one template.
  const extra = variantOf(context, "connectors", 7919) % 4;
  if (extra === 0) chosen.slack = connected("#factory", "High-priority alerts are posted to the channel.");
  if (extra === 1) chosen.doppler = connected(`example-org / ${context.id} / dev`, "The loops' named secrets are read from this config.");
  if (extra === 2) chosen.dotenv = connected(null, "The loops' named secrets are read from .env.local on this host.");
  if (extra === 3) chosen.qodo = connected("example-org", "Each PR's review findings are read before the coder hands it over.");
  return { chosen, problems: [] };
}

/** The project's Connectors, Slot by Slot. A project with no roster has chosen nothing yet. */
export function demoConnectors(context: DemoPageContext): ConnectorsView {
  const { chosen, problems } = context.roster.length === 0 ? { chosen: {} as Chosen, problems: [] } : chosenOf(context);
  const slots: ConnectorSlotView[] = CATALOG.map(({ slot, title, connectors }) => ({
    id: slot,
    title,
    // Only chat holds several Connectors at once (ADR 0001).
    several: slot === "chat",
    connectors: connectors.map(([id, name, builtin]): ConnectorView => ({ id, slot, name, builtin, state: "not-connected", as: null, detail: "Not chosen for this project.", ...chosen[id] })),
  }));
  return { project: context.id, slots, problems };
}
