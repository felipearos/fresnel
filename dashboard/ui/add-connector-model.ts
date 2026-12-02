/**
 * The Add connector modal's decisions (#160): which app cards the search and
 * the Slot chip leave, what each card offers, the "N added" count, the Sentry
 * form's checks, the Linear, Jira and Doppler config PR bodies (#161), and
 * what follows a test, a save, a setup PR or a disconnect. `.tsx` has
 * no tests, so what the modal shows and sends is pinned in
 * `add-connector-model.test.ts`.
 *
 * The checks are the plain-words face of the server's: it judges again and
 * its refusal is shown verbatim, so a looser form still never stores a bad
 * token or writes a bad block.
 */
import {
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
  action: CardAction;
  /** Why an `unavailable` card cannot be added, shown on its disabled Add. */
  reason: string;
  /**
   * A Connector this modal can disconnect: a connected Sentry read by the
   * sentinel, the one role its Disconnect switches off (one the verifier
   * alone reads is not: that would switch off a sentinel that is not using
   * it), and a connected or chosen Linear, Jira or Doppler, which a config
   * PR takes back out. A chosen one that is not connected (its credential
   * missing, Doppler signed out) keeps its Add too, to store the credential.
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
export const CONFIG_CONNECTOR_IDS = ["linear", "jira", "doppler"] as const;

export type ConfigConnectorId = (typeof CONFIG_CONNECTOR_IDS)[number];

const storable = (id: string): boolean => (STORABLE_CONNECTOR_IDS as readonly string[]).includes(id);

export const isConfigConnector = (id: string): id is ConfigConnectorId => (CONFIG_CONNECTOR_IDS as readonly string[]).includes(id);

export function cardAction(connector: { id: string; builtin: boolean; state: ConnectorState }): CardAction {
  if (connector.state === "connected") return "added";
  if (connector.builtin) return "builtin";
  if (storable(connector.id) || isConfigConnector(connector.id)) return "add";
  return "unavailable";
}

/**
 * Whether the project config names this Connector: connected, or its detail
 * is not the not-chosen one `connectors/status.ts` gives a Connector the
 * config does not choose.
 */
export const chosen = (connector: { state: ConnectorState; detail: string }): boolean =>
  connector.state === "connected" || !connector.detail.startsWith(NOT_CHOSEN_PREFIX);

function disconnectable(connector: { id: string; builtin: boolean; state: ConnectorState; detail: string; via?: string; stored?: boolean }): boolean {
  if (connector.builtin) return false;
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

/** Every Connector in the view as a card, in the view's order. */
export function appCards(view: ConnectorsView): AppCard[] {
  return view.slots.flatMap((slot) =>
    slot.connectors.map((connector): AppCard => {
      const hold = connector.state === "connected" ? null : trackerSwitchHold(connector.id, view);
      const action = cardAction(connector);
      return {
        id: connector.id,
        name: connector.name,
        slot: slot.id,
        slotTitle: slot.title,
        state: connector.state,
        action: hold !== null && action === "add" ? "unavailable" : action,
        reason: hold ?? NOT_ADDABLE,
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

export const ALREADY_CONFIGURED = "Token stored on this host; Sentry is already set up in the project config.";

export function afterSave(result: ConnectorSaveResult): AfterSave {
  if (!("saved" in result)) return { kind: "refused", notice: { tone: "bad", text: result.message } };
  if (result.configured) return { kind: "done", notice: { tone: "good", text: ALREADY_CONFIGURED } };
  return { kind: "open-pr" };
}

/**
 * Why Connect waits, when a sentinel rules PR is still open: a disconnect PR
 * merged after this connection would switch it off again, and the setup PR
 * would be refused beside it anyway. Null when nothing is open, or when the
 * read could not tell (the server's own refusal still stands behind it).
 */
export function heldByPendingPr(pending: RosterPrView | null): SaveNotice | null {
  if (pending === null || pending.state !== "open") return null;
  return { tone: "bad", text: "A sentinel PR is still open; merge or close it, then connect Sentry. Nothing was stored.", url: pending.url };
}

/** What the setup PR's answer says, after the token was stored. */
export function setupNotice(result: RulesSaveResult): SaveNotice {
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: "Token stored on this host. Opened the sentinel setup PR: Sentry is read once it merges.", url: result.pr.url };
    case "committed":
      return { tone: "good", text: "Token stored on this host, and the sentinel setup is on the base branch." };
    case "refused":
      return { tone: "bad", text: `Token stored on this host, but the setup PR was refused: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `Token stored on this host; the setup branch may be pushed, but the PR was not opened: ${result.why}` };
  }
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

/** What a disconnect says when the sentinel was not switched off: the stored token is kept. */
export function keptNotice(result: RulesSaveResult | null, failure: string | null = null): SaveNotice {
  const kept = "so the stored token is kept.";
  if (result === null) return { tone: "bad", text: `The sentinel could not be switched off (${failure ?? "the server answered nothing"}), ${kept}` };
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
export function disconnectNotice(off: SwitchedOff, removal: ConnectorRemoveResult | null, failure: string | null = null): SaveNotice {
  const lead = off.outcome === "proposed" ? "Opened the PR switching the sentinel off." : "The sentinel is switched off on the base branch.";
  const url = off.outcome === "proposed" ? { url: off.pr.url } : {};
  if (removal === null || !("removed" in removal)) {
    const why = removal !== null && "message" in removal ? removal.message : (failure ?? "the server answered nothing");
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

/**
 * The bodies that open the PR taking the tracker or the secrets runner back
 * out. Each names the card clicked in `from`, so the server refuses a stale
 * card (the base branch moved to the other tracker or runner since the page
 * loaded) rather than taking out the new one.
 */
export const trackerDisconnectBody = (from: "linear" | "jira") => ({ tracker: null, from }) as const;
export const dopplerDisconnectBody = () => ({ secrets: { runner: "none" }, from: "doppler" }) as const;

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
  }
}

/**
 * Whether a connect's config PR settled what the form asked for: opened,
 * already open, or nothing to change because the base branch already has it.
 * The form closes then; a refusal or an unopened PR leaves it up to retry.
 */
export const configSettled = (result: ProposeProjectResult): boolean =>
  result.outcome === "proposed" || result.outcome === "reused" || (result.outcome === "refused" && result.why.startsWith(NOTHING_TO_CHANGE));

/**
 * Whether the stored Linear or Jira credential may go now: only when the base
 * branch already reads no Linear or Jira tracker (the PR taking it out was
 * refused as nothing to change). While that PR is open, or merged but the
 * loops not restarted, a running loop still reads the tracker and would lose
 * it mid-claim, so an opened or reused PR keeps the credential.
 */
export const trackerCredentialFree = (result: ProposeProjectResult | null): boolean =>
  result !== null && result.outcome === "refused" && result.why.startsWith(NOTHING_TO_CHANGE);

/**
 * What a Linear or Jira disconnect says: the PR taking it out, which keeps
 * the stored credential until it merges, or, when the base branch is already
 * off it, what became of the credential; else why nothing changed.
 */
export function trackerDisconnectNotice(
  name: string,
  result: ProposeProjectResult | null,
  removal: TrackerRemoveResult | null,
  failure: string | null = null,
): SaveNotice {
  const kept = "so the stored credential is kept.";
  const stays = "The stored credential stays until it merges: then restart the loops and Disconnect again to remove it.";
  if (result === null) return { tone: "bad", text: `The PR taking ${name} out could not be opened (${failure ?? "the server answered nothing"}), ${kept}` };
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `Opened the PR taking ${name} out. ${stays}`, url: result.pr.url };
    case "reused":
      return { tone: "warn", text: `The PR taking ${name} out is already open. ${stays}`, url: result.pr.url };
    case "pr-failed":
      return { tone: "warn", text: `The branch may be pushed, but the PR taking ${name} out was not opened (${result.why}), ${kept}` };
    case "refused": {
      if (!trackerCredentialFree(result)) return { tone: "bad", text: `The PR taking ${name} out was refused (${result.why}), ${kept}` };
      const lead = `${name} is already out of the project config.`;
      if (removal === null) return { tone: "bad", text: `${lead} The stored credential was not removed: ${failure ?? "the server answered nothing"}` };
      return { tone: "good", text: `${lead} ${removal.removed ? "Removed the stored credential." : "No stored credential to remove."}` };
    }
  }
}

/** What a Doppler disconnect says: the PR alone, there is no token. */
export function dopplerDisconnectNotice(result: ProposeProjectResult | null, failure: string | null = null): SaveNotice {
  if (result === null) return { tone: "bad", text: `The PR taking Doppler out could not be opened: ${failure ?? "the server answered nothing"}` };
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
  }
}
