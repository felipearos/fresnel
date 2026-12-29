/**
 * The Add connector modal's decisions (#160): which app cards the search and
 * the Slot chip leave, what each card offers, the "N added" count, the Sentry
 * and PostHog forms' checks (#163), the Linear, Jira and Doppler config PR bodies (#161), and
 * what follows a test, a save, a setup PR or a disconnect, and the Custom
 * section's Create with agent card (#167). `.tsx` has
 * no tests, so what the modal shows and sends is pinned in
 * `add-connector-model.test.ts`.
 *
 * The checks are the plain-words face of the server's: it judges again and
 * its refusal is shown verbatim, so a looser form still never stores a bad
 * token or writes a bad block.
 */
import {
  NO_VERIFIER,
  NOT_CHOSEN_PREFIX,
  NOTHING_TO_CHANGE,
  STORABLE_CONNECTOR_IDS,
  type ConnectorRemoveResult,
  type ConnectorSaveResult,
  type ConnectorState,
  type ConnectorTestResult,
  type ConnectorsView,
  type RosterPrView,
  type ProposeProjectResult,
  type RulesSaveResult,
  type TrackerRemoveResult,
} from "../contracts";
import { CONNECTOR_SLOTS, connectorAppName, connectorSeedTitle, isConnectorSlot, type ConnectorSlot } from "../chat-connector-seed";
import { trackerBlock, type TrackerDraft } from "./onboarding-model";
import type { SaveNotice } from "./rules-save-model";

/** The chip that leaves every Slot in. */
export const ALL_SLOTS = "all";

/** What a card offers: already added, an Add button, built in, or an Add this modal cannot do yet. */
export type CardAction = "added" | "add" | "builtin" | "unavailable";

export interface AppCard {
  id: string;
  name: string;
  slot: string;
  slotTitle: string;
  state: ConnectorState;
  /** The status read's plain words, which the GitHub Actions panel shows while gh is signed out. */
  detail: string;
  action: CardAction;
  /** Why an `unavailable` card cannot be added, shown on its disabled Add. */
  reason: string;
  /**
   * A Connector this modal can disconnect: a connected Sentry or PostHog read by the
   * sentinel, the one role its Disconnect switches off (one the verifier
   * alone reads is not: that would switch off a sentinel that is not using
   * it), and a connected or chosen Linear, Jira or Doppler, which a config
   * PR takes back out. A chosen one that is not connected (its credential
   * missing, Doppler signed out) keeps its Add too, to store the credential.
   * Vercel, Netlify and Buildkite when connected or their token is stored on this
   * host though not read (the stored token removed), Slack when connected,
   * chosen or stored (a config PR switches it off, and its settings go only
   * once the base branch has it off), and a connected GitHub Actions (which
   * only says to log gh out).
   */
  disconnectable: boolean;
}

export interface SlotChip {
  id: string;
  title: string;
}

export const NOT_ADDABLE = "Not addable from here yet";

/**
 * The Connectors this modal adds through the project config (#161): a setup
 * PR writes the tracker or secrets block, and for Linear and Jira the
 * credential is stored on this host by the same Connect setup uses.
 */
export const CONFIG_CONNECTOR_IDS = ["linear", "jira", "doppler", "1password"] as const;

export type ConfigConnectorId = (typeof CONFIG_CONNECTOR_IDS)[number];

const storable = (id: string): boolean => (STORABLE_CONNECTOR_IDS as readonly string[]).includes(id);

export const isConfigConnector = (id: string): id is ConfigConnectorId => (CONFIG_CONNECTOR_IDS as readonly string[]).includes(id);

/**
 * The Connectors added without a pasted token or a config block: GitHub
 * Actions rides on this host's `gh` login. Its Add opens a panel that says so.
 */
export const PANEL_CONNECTOR_IDS = ["github-actions"] as const;

const panel = (id: string): boolean => (PANEL_CONNECTOR_IDS as readonly string[]).includes(id);

export const VERCEL_NOT_CHOSEN = "Set the verifier to read Vercel deploys on the Agents page first";
export const BUILDKITE_NOT_CHOSEN = "No required check runs on Buildkite: add the buildkite/<pipeline> check to the project's requiredChecks first";
export const GITHUB_ACTIONS_NO_WORKFLOW = "The project has no workflow under .github/workflows";
export const NETLIFY_NEEDS_VERIFIER = "Set up the verifier on the Agents page first";

/**
 * Why this card's Add cannot do its job yet, or null. A Vercel token is
 * tested against the verifier's Vercel project, so without one there is
 * nothing to test it on; a Netlify token is read only by a verifier, so a
 * project with none has no use for it (one reading Vercel or GitHub
 * Deployments does not hold it: connecting Netlify is what switches the
 * source); a Buildkite token with no required check on a
 * Buildkite pipeline would be read by nothing; GitHub Actions with no workflow has nothing to read.
 */
export function addHold(connector: { id: string; state: ConnectorState; detail: string }): string | null {
  if (connector.state === "connected") return null;
  const notChosen = connector.detail.startsWith(NOT_CHOSEN_PREFIX);
  if (connector.id === "vercel" && notChosen) return VERCEL_NOT_CHOSEN;
  if (connector.id === "netlify" && notChosen && connector.detail.includes(NO_VERIFIER)) return NETLIFY_NEEDS_VERIFIER;
  if (connector.id === "buildkite" && notChosen) return BUILDKITE_NOT_CHOSEN;
  if (connector.id === "github-actions" && notChosen) return GITHUB_ACTIONS_NO_WORKFLOW;
  return null;
}

export function cardAction(connector: { id: string; builtin: boolean; state: ConnectorState; detail?: string }): CardAction {
  if (connector.state === "connected") return "added";
  if (connector.builtin) return "builtin";
  if (!storable(connector.id) && !isConfigConnector(connector.id) && !panel(connector.id)) return "unavailable";
  return addHold({ ...connector, detail: connector.detail ?? "" }) === null ? "add" : "unavailable";
}

/**
 * Whether the project config names this Connector: connected, or its detail
 * is not the not-chosen one `connectors/status.ts` gives a Connector the
 * config does not choose.
 */
export const chosen = (connector: { state: ConnectorState; detail: string }): boolean =>
  connector.state === "connected" || !connector.detail.startsWith(NOT_CHOSEN_PREFIX);

/**
 * Whether a reporter card's Disconnect switches the sentinel off first: only
 * when the sentinel reads this reporter. A PostHog key stored after the
 * sentinel moved to Sentry (or was switched off) is removed alone, or its
 * Disconnect would switch off the Sentry reporter the sentinel now reads,
 * or be refused with no sentinel on and never remove the key (#163).
 */
export const switchesSentinelOff = (connector: { state: ConnectorState; detail: string }): boolean => chosen(connector);

export function disconnectable(connector: { id: string; builtin: boolean; state: ConnectorState; detail: string; via?: string; stored?: boolean }): boolean {
  if (connector.builtin) return false;
  // A token stored on this host but read by nothing (not chosen, or refused) keeps its Disconnect, or it could never be removed.
  const stored = connector.state === "connected" || connector.stored === true;
  // A chosen Slack whose settings are missing is still listed under plugins: the PR switching it off is the way back.
  // Discord rides the same plugins switch, so it keeps the same way back.
  if (connector.id === "slack" || connector.id === "discord") return chosen(connector) || stored;
  // PostHog: the sentinel's connected key, and also one stored after the sentinel stopped reading it.
  if (connector.id === "vercel" || connector.id === "netlify" || connector.id === "buildkite" || connector.id === "posthog") return stored;
  if (panel(connector.id)) return connector.state === "connected";
  // A chosen Linear, Jira or Doppler whose credential is gone is still read by the loops' config: taking it out is the way back.
  // A Linear or Jira the config no longer names whose credential is still stored keeps its Disconnect too, or the token could never be removed.
  if (isConfigConnector(connector.id)) return chosen(connector) || connector.stored === true;
  return connector.state === "connected" && storable(connector.id) && connector.via === "sentinel";
}

/**
 * Why Linear or Jira cannot be added while the other is connected or has its
 * credential stored: a project keeps one tracker credential on this host
 * (`tracker/credentials.ts`), so connecting the second would overwrite the
 * token the loops read today, long before the PR switching trackers merges,
 * or the one a setup PR still open stored for when it merges. Null when
 * nothing stands in the way.
 */
export function trackerSwitchHold(id: string, view: ConnectorsView): string | null {
  if (id !== "linear" && id !== "jira") return null;
  const others = view.slots.flatMap((slot) => slot.connectors).filter((connector) => (connector.id === "linear" || connector.id === "jira") && connector.id !== id);
  const connected = others.find((connector) => connector.state === "connected");
  if (connected !== undefined) return `Disconnect ${connected.name} first: this project keeps one tracker credential on this host`;
  const stored = others.find((connector) => connector.stored === true);
  if (stored !== undefined) return `Remove the stored ${stored.name} credential first: this project keeps one tracker credential on this host`;
  return null;
}

/**
 * Why a Connector cannot be added while another in its Slot is connected: a
 * Slot holds one Connector (ADR 0001), so a second error reporter, CI or
 * deploy reader would be stored for nothing the loops read, or replace the
 * one they read now. Only a Slot with `several` (chat: Slack and Discord
 * together) takes more than one. Builtins never hold nor are held: they are
 * always there and connect nothing. Null when nothing stands in the way.
 */
export function slotHold(id: string, view: ConnectorsView): string | null {
  const slot = view.slots.find((candidate) => candidate.connectors.some((connector) => connector.id === id));
  if (slot === undefined || slot.several) return null;
  const self = slot.connectors.find((connector) => connector.id === id);
  if (self === undefined || self.builtin || self.state === "connected") return null;
  // A Sentry the verifier alone reads (its deploy check) does not fill the
  // error-monitoring Slot the sentinel reads, so it holds no reporter back.
  // A panel Connector (GitHub Actions) reads as connected from the host's gh
  // login and any workflow file, and its Disconnect changes nothing: letting
  // it hold Buildkite would leave a hold the operator could never clear.
  const other = slot.connectors.find(
    (connector) => connector.id !== id && !connector.builtin && !panel(connector.id) && connector.state === "connected" && connector.via !== "verifier",
  );
  return other === undefined ? null : `Disconnect ${other.name} first: the ${slot.title} Slot holds one Connector`;
}

/** Every Connector in the view as a card, in the view's order. */
export function appCards(view: ConnectorsView): AppCard[] {
  return view.slots.flatMap((slot) =>
    slot.connectors.map((connector): AppCard => {
      const hold = connector.state === "connected" ? null : (trackerSwitchHold(connector.id, view) ?? slotHold(connector.id, view));
      const action = cardAction(connector);
      return {
        id: connector.id,
        name: connector.name,
        slot: slot.id,
        slotTitle: slot.title,
        state: connector.state,
        detail: connector.detail,
        action: hold !== null && action === "add" ? "unavailable" : action,
        reason: hold ?? addHold(connector) ?? NOT_ADDABLE,
        disconnectable: disconnectable(connector),
      };
    }),
  );
}

/** "All", then one chip per Slot that has a Connector. */
export function slotChips(view: ConnectorsView): SlotChip[] {
  return [{ id: ALL_SLOTS, title: "All" }, ...view.slots.filter((slot) => slot.connectors.length > 0).map((slot) => ({ id: slot.id, title: slot.title }))];
}

/** The cards the search (case-insensitive, anywhere in the name) and the chip both leave. */
export function filterCards(cards: AppCard[], search: string, slot: string): AppCard[] {
  const needle = search.trim().toLowerCase();
  return cards.filter((card) => (slot === ALL_SLOTS || card.slot === slot) && (needle === "" || card.name.toLowerCase().includes(needle)));
}

/** The header's "N added": every connected Connector in the view. */
export const addedCount = (view: ConnectorsView): number =>
  view.slots.reduce((sum, slot) => sum + slot.connectors.filter((connector) => connector.state === "connected").length, 0);

/* ------------------------------------------------------------- the Sentry form */

export interface SentryForm {
  token: string;
  org: string;
  project: string;
  loop: string;
}

export const EMPTY_SENTRY: SentryForm = { token: "", org: "", project: "", loop: "" };

export type SentryField = keyof SentryForm;

const SENTRY_SLUG = /^[a-z0-9_-]+$/;
/** A copy of `command-requests.ts`'s `LOOP_NAME_SHAPE`: the page cannot import the server. */
const LOOP_NAME_SHAPE = /^[a-z][a-z0-9]*$/;

/**
 * Each field's problem in plain words. The loop name matters only for the
 * setup PR, so it is checked only when `needsLoop` (the Connect step, not the
 * Test).
 */
export function sentryProblems(form: SentryForm, { needsLoop }: { needsLoop: boolean }): Partial<Record<SentryField, string>> {
  const out: Partial<Record<SentryField, string>> = {};
  if (form.token.trim() === "") out.token = "Paste a Sentry auth token.";
  for (const key of ["org", "project"] as const) {
    if (!SENTRY_SLUG.test(form[key].trim())) out[key] = "Use the Sentry slug: lowercase letters, digits, - or _.";
  }
  if (needsLoop && !LOOP_NAME_SHAPE.test(form.loop.trim())) out.loop = "Name the sentinel loop: one lowercase word (a-z, then a-z or 0-9).";
  return out;
}

/** What `/api/connectors/test` and `/api/connectors/save` take; null while a field it needs has a problem. */
export function tokenRequest(form: SentryForm): { connector: "sentry"; token: string; org: string; project: string } | null {
  if (Object.keys(sentryProblems(form, { needsLoop: false })).length > 0) return null;
  return { connector: "sentry", token: form.token.trim(), org: form.org.trim(), project: form.project.trim() };
}

/** The sentinel route's body that opens the setup PR reading this Sentry project. */
export function sentinelConnectBody(form: SentryForm): { connect: { reporter: { kind: "sentry"; org: string; project: string } }; loop: string } {
  return { connect: { reporter: { kind: "sentry", org: form.org.trim(), project: form.project.trim() } }, loop: form.loop.trim() };
}

/* ------------------------------------------------------------ the PostHog form */

export interface PostHogForm {
  token: string;
  project: string;
  host: string;
  loop: string;
}

export const EMPTY_POSTHOG: PostHogForm = { token: "", project: "", host: "", loop: "" };

export type PostHogField = keyof PostHogForm;

const POSTHOG_PROJECT = /^[0-9]+$/;

/**
 * Whether `host` is an https URL with no path: a hand-kept copy of
 * `project-config.ts`'s `isReporterHost`, which the store and the config
 * check again (the page cannot import the harness).
 */
function reporterHost(host: string): boolean {
  let url: URL;
  try {
    url = new URL(host);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.username === "" && url.password === "" && url.pathname === "/" && url.search === "" && url.hash === "";
}

/** Each field's problem in plain words; the loop only when `needsLoop`, as for Sentry. An empty host is PostHog Cloud US. */
export function postHogProblems(form: PostHogForm, { needsLoop }: { needsLoop: boolean }): Partial<Record<PostHogField, string>> {
  const out: Partial<Record<PostHogField, string>> = {};
  if (form.token.trim() === "") out.token = "Paste a PostHog personal API key.";
  if (!POSTHOG_PROJECT.test(form.project.trim())) out.project = "Use the PostHog project id: digits only.";
  const host = form.host.trim();
  if (host !== "" && !reporterHost(host)) out.host = "Use an https URL with no path, like https://eu.posthog.com, or leave it empty for PostHog Cloud US.";
  if (needsLoop && !LOOP_NAME_SHAPE.test(form.loop.trim())) out.loop = "Name the sentinel loop: one lowercase word (a-z, then a-z or 0-9).";
  return out;
}

/** What `/api/connectors/test` and `/api/connectors/save` take for PostHog; the host only when filled. Null while a field it needs has a problem. */
export function postHogTokenRequest(form: PostHogForm): { connector: "posthog"; token: string; project: string; host?: string } | null {
  if (Object.keys(postHogProblems(form, { needsLoop: false })).length > 0) return null;
  const host = form.host.trim();
  return { connector: "posthog", token: form.token.trim(), project: form.project.trim(), ...(host === "" ? {} : { host }) };
}

/** The sentinel route's body that opens the setup PR reading this PostHog project. */
export function postHogConnectBody(form: PostHogForm): { connect: { reporter: { kind: "posthog"; project: string; host?: string } }; loop: string } {
  const host = form.host.trim();
  return { connect: { reporter: { kind: "posthog", project: form.project.trim(), ...(host === "" ? {} : { host }) } }, loop: form.loop.trim() };
}

/** The error reporters the sentinel reads, by the name their notices say. */
export type ReporterName = "Sentry" | "PostHog";

/** The sentinel route's body that opens the PR switching the sentinel off. */
export const SENTINEL_DISCONNECT_BODY = { disconnect: true } as const;

/** What a test says: who the token reads as, or why the vendor refused it. */
export function testNotice(result: ConnectorTestResult): SaveNotice {
  return result.ok ? { tone: "good", text: `Connected as ${result.as}` } : { tone: "bad", text: result.message };
}

/**
 * What follows a save: a refusal to show, the token stored and the project
 * already reading Sentry (no PR), or the setup PR still to open.
 */
export type AfterSave = { kind: "refused"; notice: SaveNotice } | { kind: "done"; notice: SaveNotice } | { kind: "open-pr" };

export const alreadyConfigured = (name: ReporterName): string => `Token stored on this host; ${name} is already set up in the project config.`;

export function afterSave(result: ConnectorSaveResult, name: ReporterName = "Sentry"): AfterSave {
  if (!("saved" in result)) return { kind: "refused", notice: { tone: "bad", text: result.message } };
  if (result.configured) return { kind: "done", notice: { tone: "good", text: alreadyConfigured(name) } };
  return { kind: "open-pr" };
}

/**
 * Why Connect waits, when a sentinel rules PR is still open: a disconnect PR
 * merged after this connection would switch it off again, and the setup PR
 * would be refused beside it anyway. Null when nothing is open, or when the
 * read could not tell (the server's own refusal still stands behind it).
 */
export function heldByPendingPr(pending: RosterPrView | null, name: ReporterName = "Sentry"): SaveNotice | null {
  if (pending === null || pending.state !== "open") return null;
  return { tone: "bad", text: `A sentinel PR is still open; merge or close it, then connect ${name}. Nothing was stored.`, url: pending.url };
}

/** What the setup PR's answer says, after the token was stored. */
export function setupNotice(result: RulesSaveResult, name: ReporterName = "Sentry"): SaveNotice {
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `Token stored on this host. Opened the sentinel setup PR: ${name} is read once it merges.`, url: result.pr.url };
    case "committed":
      return { tone: "good", text: "Token stored on this host, and the sentinel setup is on the base branch." };
    case "refused":
      return { tone: "bad", text: `Token stored on this host, but the setup PR was refused: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `Token stored on this host; the setup branch may be pushed, but the PR was not opened: ${result.why}` };
  }
}

/**
 * A setup PR that was not opened after an earlier step: `stored` says whether
 * the token already went onto this host, so the operator knows what is left.
 */
export function setupNotOpened(why: string, stored: boolean): SaveNotice {
  return { tone: "bad", text: stored ? `Token stored on this host, but the setup PR was not opened: ${why}` : `The setup PR was not opened: ${why}` };
}

/** A switch-off that went through: the PR opened, or the commit made. */
export type SwitchedOff = Extract<RulesSaveResult, { outcome: "proposed" | "committed" }>;

/**
 * Whether the sentinel's switch-off went far enough for the stored token to
 * go. Disconnect switches the sentinel off first and removes the token only
 * after this: a refused or unopened switch-off would otherwise leave an
 * enabled sentinel without its token.
 */
export const switchedOff = (result: RulesSaveResult | null): result is SwitchedOff =>
  result !== null && (result.outcome === "proposed" || result.outcome === "committed");

/**
 * A settled disconnect step as the notice builders read it: the answer, or no
 * answer and the failure text the settle step wrote (#337). The text is
 * required with a null answer, so no builder words an empty answer itself.
 */
export type SettledStep<T> = [value: T, failure?: null] | [value: null, failure: string];

/**
 * A two-step disconnect (the PR, then the stored secret) as its notice reads
 * it: no PR answer and why, or the PR's answer with the removal's answer or
 * why there is none. A removal not sent (the PR keeps the secret) is null.
 */
export type TwoStep<T, R> = [result: null, removal: null, failure: string] | [result: T, removal: R | null, failure?: string | null];

/**
 * A token removal's answer, or null when it is neither shape the route
 * answers: the settle step then words it as an unreadable answer, never as
 * a notice reading a field that is not there.
 */
export function removalAnswer(value: unknown): ConnectorRemoveResult | null {
  if (typeof value !== "object" || value === null) return null;
  const answer = value as { removed?: unknown; message?: unknown };
  return typeof answer.removed === "boolean" || typeof answer.message === "string" ? (value as ConnectorRemoveResult) : null;
}

/** A tracker credential removal's answer, or null when it does not say whether one was removed. */
export function trackerRemovalAnswer(value: unknown): TrackerRemoveResult | null {
  return typeof value === "object" && value !== null && typeof (value as { removed?: unknown }).removed === "boolean" ? (value as TrackerRemoveResult) : null;
}

/** What a disconnect says when the sentinel was not switched off: the stored token is kept. */
export function keptNotice(...[result, failure]: SettledStep<RulesSaveResult>): SaveNotice {
  const kept = "so the stored token is kept.";
  if (result === null) return { tone: "bad", text: `The sentinel could not be switched off (${failure}), ${kept}` };
  switch (result.outcome) {
    case "pr-failed":
      return { tone: "warn", text: `The branch may be pushed, but the PR switching the sentinel off was not opened (${result.why}), ${kept}` };
    case "refused":
      return { tone: "bad", text: `The sentinel was not switched off (${result.why}), ${kept}` };
    default:
      return { tone: "bad", text: `The sentinel was not switched off, ${kept}` };
  }
}

/** What a disconnect says once the sentinel is switched off: the PR or commit, then what became of the stored token. */
export function disconnectNotice(off: SwitchedOff, ...[removal, failure]: SettledStep<ConnectorRemoveResult>): SaveNotice {
  const lead = off.outcome === "proposed" ? "Opened the PR switching the sentinel off." : "The sentinel is switched off on the base branch.";
  const url = off.outcome === "proposed" ? { url: off.pr.url } : {};
  if (removal === null || !("removed" in removal)) {
    const why = removal === null ? failure : removal.message;
    return { tone: "bad", text: `${lead} The stored token was not removed: ${why}`, ...url };
  }
  const tail = removal.removed ? "Removed the stored token." : "No stored token to remove.";
  return { tone: off.outcome === "proposed" ? "warn" : "good", text: `${lead} ${tail}`, ...url };
}

/* ------------------------------------------- Linear, Jira and Doppler (#161) */

/** The connector route's body that opens the setup PR writing this tracker block. */
export const trackerConnectBody = (draft: TrackerDraft): { tracker: Record<string, unknown> | null } => ({ tracker: trackerBlock(draft) });

/** The connector route's body that opens the setup PR running the loops under Doppler; null while the project or config is blank. */
export function dopplerConnectBody(scope: { project: string; config: string }): { secrets: { runner: "doppler"; project: string; config: string } } | null {
  const project = scope.project.trim();
  const config = scope.config.trim();
  if (project === "" || config === "") return null;
  return { secrets: { runner: "doppler", project, config } };
}

/** The connector route's body that opens the setup PR running the loops under 1Password; null while the vault or item is blank. */
export function onePasswordConnectBody(vault: string, item: string): { secrets: { runner: "1password"; vault: string; item: string } } | null {
  const scope = { vault: vault.trim(), item: item.trim() };
  if (scope.vault === "" || scope.item === "") return null;
  return { secrets: { runner: "1password", ...scope } };
}

/**
 * The bodies that open the PR taking the tracker or the secrets runner back
 * out. Each names the card clicked in `from`, so the server refuses a stale
 * card (the base branch moved to the other tracker or runner since the page
 * loaded) rather than taking out the new one.
 */
export const trackerDisconnectBody = (from: "linear" | "jira") => ({ tracker: null, from }) as const;
export const dopplerDisconnectBody = () => ({ secrets: { runner: "none" }, from: "doppler" }) as const;
export const onePasswordDisconnectBody = () => ({ secrets: { runner: "none" }, from: "1password" }) as const;

const STORED = "Token stored on this host. ";

/** What the setup PR's answer says after a Linear, Jira or Doppler connect; `stored` when a token was stored first. */
export function configNotice(name: string, result: ProposeProjectResult, { stored }: { stored: boolean }): SaveNotice {
  const lead = stored ? STORED : "";
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `${lead}Opened the setup PR: ${name} is read once it merges and the loops restart.`, url: result.pr.url };
    case "reused":
      return { tone: "warn", text: `${lead}The setup PR is already open: ${name} is read once it merges and the loops restart.`, url: result.pr.url };
    case "refused":
      if (result.why.startsWith(NOTHING_TO_CHANGE)) return { tone: "good", text: `${lead}${name} is already set up in the project config.` };
      return { tone: "bad", text: `${lead}The setup PR was refused: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `${lead}The setup branch may be pushed, but the PR was not opened: ${result.why}` };
    case "saved":
      return savedNotice(`${lead}${name} is the project's tracker now, in every one of its repositories. Its agents read it at their next look for work.`, result);
  }
}

/** A change to the project's own file: in force already, with what the harness says nobody does for you. */
const savedNotice = (text: string, { notes }: Extract<ProposeProjectResult, { outcome: "saved" }>): SaveNotice =>
  notes.length === 0 ? { tone: "good", text } : { tone: "warn", text: `${text} Note: ${notes.join("; ")}.` };

/**
 * Whether a connect's config PR settled what the form asked for: opened,
 * already open, or nothing to change because the base branch already has it.
 * The form closes then; a refusal or an unopened PR leaves it up to retry.
 */
export const configSettled = (result: ProposeProjectResult): boolean =>
  result.outcome === "saved" || result.outcome === "proposed" || result.outcome === "reused" || (result.outcome === "refused" && result.why.startsWith(NOTHING_TO_CHANGE));

/**
 * Whether the stored Linear or Jira credential may go now: only when the base
 * branch already reads no Linear or Jira tracker (the PR taking it out was
 * refused as nothing to change), or the change was saved to the file of a
 * project of several repositories, where no PR opens. While that PR is open,
 * or merged but the loops not restarted, a running loop still reads the
 * tracker and would lose it mid-claim, so an opened or reused PR keeps the
 * credential.
 */
export const trackerCredentialFree = (result: ProposeProjectResult | null): boolean =>
  result !== null && (result.outcome === "saved" || (result.outcome === "refused" && result.why.startsWith(NOTHING_TO_CHANGE)));

/**
 * What a Linear or Jira disconnect says: the PR taking it out, which keeps
 * the stored credential until it merges, or, when the base branch is already
 * off it, what became of the credential; else why nothing changed.
 */
export function trackerDisconnectNotice(
  name: string,
  ...[result, removal, failure]: TwoStep<ProposeProjectResult, TrackerRemoveResult>
): SaveNotice {
  const kept = "so the stored credential is kept.";
  const stays = "The stored credential stays until it merges: then restart the loops and Disconnect again to remove it.";
  if (result === null) return { tone: "bad", text: `The PR taking ${name} out could not be opened (${failure}), ${kept}` };
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `Opened the PR taking ${name} out. ${stays}`, url: result.pr.url };
    case "reused":
      return { tone: "warn", text: `The PR taking ${name} out is already open. ${stays}`, url: result.pr.url };
    case "pr-failed":
      return { tone: "warn", text: `The branch may be pushed, but the PR taking ${name} out was not opened (${result.why}), ${kept}` };
    case "saved":
    case "refused": {
      if (result.outcome === "refused" && !trackerCredentialFree(result)) return { tone: "bad", text: `The PR taking ${name} out was refused (${result.why}), ${kept}` };
      const lead = result.outcome === "saved" ? savedNotice(`${name} is no longer the project's tracker.`, result).text : `${name} is already out of the project config.`;
      // A removal not sent has no failure text; the UI always sends it once the base branch is off.
      if (removal === null) return { tone: "bad", text: `${lead} The stored credential was not removed${failure ? `: ${failure}` : "."}` };
      return { tone: "good", text: `${lead} ${removal.removed ? "Removed the stored credential." : "No stored credential to remove."}` };
    }
  }
}

/** What a Doppler disconnect says: the PR alone, there is no token. */
export function dopplerDisconnectNotice(...[result, failure]: SettledStep<ProposeProjectResult>): SaveNotice {
  if (result === null) return { tone: "bad", text: `The PR taking Doppler out could not be opened: ${failure}` };
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: "Opened the PR taking Doppler out: the loops stop running under it once it merges and they restart.", url: result.pr.url };
    case "reused":
      return { tone: "warn", text: "The PR taking Doppler out is already open: the loops stop running under it once it merges and they restart.", url: result.pr.url };
    case "refused":
      if (result.why.startsWith(NOTHING_TO_CHANGE)) return { tone: "good", text: "Doppler is already out of the project config." };
      return { tone: "bad", text: `The PR taking Doppler out was refused: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `The branch may be pushed, but the PR taking Doppler out was not opened: ${result.why}` };
    case "saved":
      return savedNotice("Doppler is out of the project config.", result);
  }
}

/* ------------------------------- Vercel, Buildkite, Slack, GitHub Actions (#162) */

/** A Vercel or Buildkite form's one required field, in plain words. */
export function tokenProblems(form: { token: string }, name: string): { token?: string } {
  return form.token.trim() === "" ? { token: `Paste a ${name} token.` } : {};
}

/** What `/api/connectors/test` and `/api/connectors/save` take for Vercel; null while the token is blank. */
export function vercelRequest(token: string): { connector: "vercel"; token: string } | null {
  const trimmed = token.trim();
  return trimmed === "" ? null : { connector: "vercel", token: trimmed };
}

export interface NetlifyForm {
  token: string;
  site: string;
}

export const EMPTY_NETLIFY: NetlifyForm = { token: "", site: "" };

export function netlifyProblems(form: NetlifyForm): Partial<Record<keyof NetlifyForm, string>> {
  return {
    ...tokenProblems(form, "Netlify"),
    ...(form.site.trim() === "" ? { site: "Name the Netlify site: its id, or its name as in example.netlify.app." } : {}),
  };
}

/** Netlify's test and save body; null while the token or the site is blank. */
export function netlifyRequest(form: NetlifyForm): { connector: "netlify"; token: string; site: string } | null {
  if (Object.keys(netlifyProblems(form)).length > 0) return null;
  return { connector: "netlify", token: form.token.trim(), site: form.site.trim() };
}

/** The setup PR's body pointing the verifier at the Netlify site the token was proved on. */
export const netlifySetupBody = (site: string): { verifierDeploy: { source: "netlify"; site: string } } => ({
  verifierDeploy: { source: "netlify", site: site.trim() },
});

export interface BuildkiteForm {
  token: string;
  retryToken: string;
}

export const EMPTY_BUILDKITE: BuildkiteForm = { token: "", retryToken: "" };

/**
 * Buildkite's test and save body; null while the read token is blank. A blank
 * retry token is left out rather than sent empty: only a ci-doctor loop uses
 * one, and the server would refuse an empty secret.
 */
export function buildkiteRequest(form: BuildkiteForm): { connector: "buildkite"; token: string; retryToken?: string } | null {
  const token = form.token.trim();
  if (token === "") return null;
  const retryToken = form.retryToken.trim();
  return retryToken === "" ? { connector: "buildkite", token } : { connector: "buildkite", token, retryToken };
}

export interface SlackForm {
  token: string;
  channel: string;
}

export const EMPTY_SLACK: SlackForm = { token: "", channel: "" };

export type SlackField = keyof SlackForm;

/** A Slack channel id: the API takes ids, and a `#name` would post nowhere. */
const SLACK_CHANNEL = /^[CGD][A-Z0-9]{6,}$/;

export function slackProblems(form: SlackForm): Partial<Record<SlackField, string>> {
  const out: Partial<Record<SlackField, string>> = {};
  if (form.token.trim() === "") out.token = "Paste the Slack bot token (xoxb-…).";
  if (!SLACK_CHANNEL.test(form.channel.trim())) out.channel = "Use the channel id (C…), not its name.";
  return out;
}

/** Slack's test and save body; null while a field has a problem. */
export function slackRequest(form: SlackForm): { connector: "slack"; token: string; channel: string } | null {
  if (Object.keys(slackProblems(form)).length > 0) return null;
  return { connector: "slack", token: form.token.trim(), channel: form.channel.trim() };
}

export interface DiscordForm {
  token: string;
}

export const EMPTY_DISCORD: DiscordForm = { token: "" };

/**
 * A Discord channel webhook: Discord's own hosts (and its ptb/canary
 * clients'), so a pasted channel link or another site's URL is caught here
 * before the test posts anywhere.
 */
const DISCORD_WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\//;

export function discordProblems(form: DiscordForm): Partial<Record<keyof DiscordForm, string>> {
  const url = form.token.trim();
  if (url === "") return { token: "Paste the Discord channel webhook URL." };
  if (!DISCORD_WEBHOOK.test(url)) return { token: "Use the channel webhook URL (https://discord.com/api/webhooks/…)." };
  return {};
}

/** Discord's test and save body; null while the webhook URL has a problem. */
export function discordRequest(form: DiscordForm): { connector: "discord"; token: string } | null {
  if (Object.keys(discordProblems(form)).length > 0) return null;
  return { connector: "discord", token: form.token.trim() };
}

/**
 * What follows a Vercel, Netlify, Buildkite, Slack or Discord save: a refusal
 * to show, the token stored and nothing more to do, or the config PR still to
 * open (Slack and Discord when the config does not list it under plugins yet,
 * Netlify when the verifier does not read that site yet).
 */
export function afterTokenSave(name: string, result: ConnectorSaveResult): AfterSave {
  if (!("saved" in result)) return { kind: "refused", notice: { tone: "bad", text: result.message } };
  if (result.configured) return { kind: "done", notice: { tone: "good", text: `Token stored on this host: ${name} reads as ${result.as}.` } };
  return { kind: "open-pr" };
}

/** The connector route's bodies switching Slack or Discord on or off in the project config. */
export const SLACK_ON_BODY = { slack: true } as const;
export const SLACK_OFF_BODY = { slack: false } as const;
export const DISCORD_ON_BODY = { discord: true } as const;
export const DISCORD_OFF_BODY = { discord: false } as const;

export const TOKEN_REMOVED = "Removed the stored token.";
export const TOKEN_NOT_STORED = "No token is stored on this host: it comes from the secrets manager; remove it there.";

/** What a Vercel or Buildkite disconnect says: the stored token removed, none stored here, or why not. */
export function tokenRemoveNotice(...[removal, failure]: SettledStep<ConnectorRemoveResult>): SaveNotice {
  if (removal === null || !("removed" in removal)) {
    const why = removal === null ? failure : removal.message;
    return { tone: "bad", text: `The stored token was not removed: ${why}` };
  }
  return removal.removed ? { tone: "good", text: TOKEN_REMOVED } : { tone: "warn", text: TOKEN_NOT_STORED };
}

/**
 * Whether a chat plugin's (Slack's, Discord's) stored settings may go now:
 * only when the base branch already has it off (the PR switching it off was
 * refused as nothing to change). While that PR is open, or merged but the
 * loops not restarted, a running loop still notifies through them, so an
 * opened or reused PR keeps them, the way `trackerCredentialFree` keeps a
 * tracker's credential. This judges from the PR alone: the store's remove
 * re-checks the project's checkout and refuses while it still lists the
 * plugin in `plugins` (base branch not yet pulled there), which
 * `chatDisconnectNotice` shows as a bad notice.
 */
export const chatSettingsFree = (result: ProposeProjectResult | null): boolean => trackerCredentialFree(result);

/**
 * What a chat plugin's disconnect says, by its name: the PR switching it off,
 * which keeps the stored settings until it merges, or, when the base branch
 * already has it off, what became of the settings; else why nothing changed.
 */
export function chatDisconnectNotice(name: string, ...[result, removal, failure]: TwoStep<ProposeProjectResult, ConnectorRemoveResult>): SaveNotice {
  const kept = "so the stored settings are kept.";
  const stays = "The stored settings stay until it merges: then restart the loops and Disconnect again to remove them.";
  if (result === null) return { tone: "bad", text: `The PR switching ${name} off could not be opened (${failure}), ${kept}` };
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `Opened the PR switching ${name} off. ${stays}`, url: result.pr.url };
    case "reused":
      return { tone: "warn", text: `The PR switching ${name} off is already open. ${stays}`, url: result.pr.url };
    case "pr-failed":
      return { tone: "warn", text: `The branch may be pushed, but the PR switching ${name} off was not opened (${result.why}), ${kept}` };
    // Only a tracker is ever saved without a PR.
    case "saved":
      return savedNotice(`${name} is off.`, result);
    case "refused": {
      if (!chatSettingsFree(result)) return { tone: "bad", text: `The PR switching ${name} off was refused (${result.why}), ${kept}` };
      const lead = `${name} is already off in the project config.`;
      if (removal !== null && !("removed" in removal)) return { tone: "bad", text: `${lead} The stored settings were not removed: ${removal.message}` };
      // A removal not sent has no failure text; the UI always sends it once the base branch is off.
      if (removal === null) return { tone: "bad", text: `${lead} The stored settings were not removed${failure ? `: ${failure}` : "."}` };
      return { tone: "good", text: `${lead} ${removal.removed ? "Removed the stored settings." : "No settings were stored on this host."}` };
    }
  }
}

/**
 * GitHub Actions reads through this host's `gh` login and stores nothing
 * here, so its Disconnect sends no request: it only says where to log out.
 */
export const GITHUB_ACTIONS_LOGOUT = "GitHub Actions stores nothing here: disconnect it with gh auth logout on this host";
export const GITHUB_ACTIONS_DISCONNECT_NOTICE: SaveNotice = { tone: "warn", text: GITHUB_ACTIONS_LOGOUT };

/** What a 1Password disconnect says: the PR alone, there is no token. */
export function onePasswordDisconnectNotice(...[result, failure]: SettledStep<ProposeProjectResult>): SaveNotice {
  if (result === null) return { tone: "bad", text: `The PR taking 1Password out could not be opened: ${failure}` };
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: "Opened the PR taking 1Password out: the loops stop running under it once it merges and they restart.", url: result.pr.url };
    case "reused":
      return { tone: "warn", text: "The PR taking 1Password out is already open: the loops stop running under it once it merges and they restart.", url: result.pr.url };
    case "refused":
      if (result.why.startsWith(NOTHING_TO_CHANGE)) return { tone: "good", text: "1Password is already out of the project config." };
      return { tone: "bad", text: `The PR taking 1Password out was refused: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `The branch may be pushed, but the PR taking 1Password out was not opened: ${result.why}` };
    case "saved":
      return savedNotice("1Password is out of the project config.", result);
  }
}

/* ------------------------------------------------------ create with agent */

/**
 * The Custom section's "Create with agent" card (#167): the Slots it offers
 * and the check before it starts a chat. Both are the server's own
 * (`chat-connector-seed.ts`, a leaf that imports nothing, so the page may
 * read it), so the card never offers what `POST /api/chat` refuses.
 */
export const CREATE_SLOTS: readonly { id: ConnectorSlot; title: string }[] = CONNECTOR_SLOTS;

export type CreateAgentDraft = { ok: true; app: string; slot: ConnectorSlot; title: string } | { ok: false; why: string };

export const CREATE_APP_EMPTY = "Name the app first";
export const CREATE_APP_BAD = "The app name is 1 to 40 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit";
export const CREATE_SLOT_MISSING = "Pick the Slot it fills";

/** The card's inputs as a start for `onCreateWithAgent`, or why the button is held. */
export function createAgentDraft(app: string, slot: string): CreateAgentDraft {
  if (app.trim() === "") return { ok: false, why: CREATE_APP_EMPTY };
  const name = connectorAppName(app);
  if (name === null) return { ok: false, why: CREATE_APP_BAD };
  if (!isConnectorSlot(slot)) return { ok: false, why: CREATE_SLOT_MISSING };
  return { ok: true, app: name, slot, title: connectorSeedTitle(name, slot) };
}
