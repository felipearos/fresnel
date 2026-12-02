/**
 * The Add connector modal's decisions (#160): which app cards the search and
 * the Slot chip leave, what each card offers, the "N added" count, the Sentry
 * form's checks, and what follows a test, a save or a disconnect. `.tsx` has
 * no tests, so what the modal shows and sends is pinned in
 * `add-connector-model.test.ts`.
 *
 * The checks are the plain-words face of the server's: it judges again and
 * its refusal is shown verbatim, so a looser form still never stores a bad
 * token or writes a bad block.
 */
import {
  STORABLE_CONNECTOR_IDS,
  type ConnectorRemoveResult,
  type ConnectorSaveResult,
  type ConnectorState,
  type ConnectorTestResult,
  type ConnectorsView,
  type RulesSaveResult,
} from "../contracts";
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
  /** A connected Connector whose stored token this modal can remove. */
  disconnectable: boolean;
}

export interface SlotChip {
  id: string;
  title: string;
}

export const NOT_ADDABLE = "Not addable from here yet";

const storable = (id: string): boolean => (STORABLE_CONNECTOR_IDS as readonly string[]).includes(id);

export function cardAction(connector: { id: string; builtin: boolean; state: ConnectorState }): CardAction {
  if (connector.state === "connected") return "added";
  if (connector.builtin) return "builtin";
  if (storable(connector.id)) return "add";
  return "unavailable";
}

/** Every Connector in the view as a card, in the view's order. */
export function appCards(view: ConnectorsView): AppCard[] {
  return view.slots.flatMap((slot) =>
    slot.connectors.map(
      (connector): AppCard => ({
        id: connector.id,
        name: connector.name,
        slot: slot.id,
        slotTitle: slot.title,
        state: connector.state,
        action: cardAction(connector),
        disconnectable: connector.state === "connected" && !connector.builtin && storable(connector.id),
      }),
    ),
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

/** Whether a remove took a stored token away; a refusal is false. */
export const tokenRemoved = (result: ConnectorRemoveResult | null): boolean => result !== null && "removed" in result && result.removed;

/** What a disconnect says: the switch-off PR, or its refusal, never hiding that the stored token went. */
export function disconnectNotice(removed: boolean, result: RulesSaveResult | null, failure: string | null = null): SaveNotice {
  const lead = removed ? "Removed the stored token." : "No stored token to remove.";
  if (result === null) return { tone: "bad", text: `${lead} The sentinel could not be switched off: ${failure ?? "the server answered nothing"}` };
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `${lead} Opened the PR switching the sentinel off.`, url: result.pr.url };
    case "committed":
      return { tone: "good", text: `${lead} The sentinel is switched off on the base branch.` };
    case "refused":
      return { tone: "bad", text: `${lead} The sentinel was not switched off: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `${lead} The branch may be pushed, but the PR was not opened: ${result.why}` };
  }
}
