/**
 * The setup form's Tracker and Secrets choices as connector cards (#161):
 * one card per Connector the Slot can hold, the chosen one opening its form.
 * The Connectors page's Add connector modal draws the same cards, so ids and
 * names are the catalog's own (`connectors/catalog.ts`, which the UI cannot
 * import; `dashboard/contract-parity.test.ts` pins the copy). `none` is the
 * one card that is not a Connector: no secrets manager at all.
 *
 * Pure: which card the draft or form has chosen, and what choosing one
 * patches into it. The setup PR's config is still built by `onboarding-model.ts`
 * from the same draft and form fields, so a choice made here writes what the
 * old toggles wrote.
 */
import { EMPTY_TRACKER, type SecretsChoice, type SetupForm, type TrackerDraft } from "./onboarding-model";

/** The catalog Slot a setup card sits in. */
export type SetupSlot = "issue-tracker" | "secrets";

export interface SetupCard<Choice extends string> {
  /** The catalog's Connector id; `none` is the secrets Slot left empty. */
  id: string;
  name: string;
  slotTitle: string;
  slot: SetupSlot;
  /** What choosing the card picks; null when setup cannot choose it. */
  choice: Choice | null;
  /** Says why a card cannot be chosen here. */
  note?: string;
}

/**
 * Where the tickets live. A `local` tracker (felipearos/ralph#527) is a file
 * a trial sandbox writes on the host, not somewhere an operator keeps
 * tickets, so setup shows it but never chooses it.
 */
export const TRACKER_CARDS: readonly SetupCard<TrackerDraft["kind"]>[] = [
  { id: "github-issues", name: "GitHub issues", slotTitle: "Issue tracker", slot: "issue-tracker", choice: "github" },
  { id: "linear", name: "Linear", slotTitle: "Issue tracker", slot: "issue-tracker", choice: "linear" },
  { id: "jira", name: "Jira", slotTitle: "Issue tracker", slot: "issue-tracker", choice: "jira" },
  { id: "local", name: "Local", slotTitle: "Issue tracker", slot: "issue-tracker", choice: null, note: "Built in — set tracker.file by hand" },
];

/** Where the loops' commands read their credentials from; each one `ralph.sh`'s `RALPH_SECRETS_RUNNER` runs. */
export const SECRETS_CARDS: readonly SetupCard<SecretsChoice>[] = [
  { id: "none", name: "No secrets manager", slotTitle: "Secrets", slot: "secrets", choice: "none" },
  { id: "dotenv", name: "dotenv", slotTitle: "Secrets", slot: "secrets", choice: "dotenv" },
  { id: "doppler", name: "Doppler", slotTitle: "Secrets", slot: "secrets", choice: "doppler" },
  { id: "1password", name: "1Password", slotTitle: "Secrets", slot: "secrets", choice: "1password" },
];

/** The tracker the draft holds: always one of the choosable cards. */
export const trackerChoice = (draft: TrackerDraft): TrackerDraft["kind"] => draft.kind;

/**
 * What choosing a tracker card does to the draft: a new tracker starts from
 * nothing, so no token or pick of another tracker rides along. Choosing the
 * tracker already held keeps the draft as it is.
 */
export function chooseTracker(draft: TrackerDraft, kind: TrackerDraft["kind"]): TrackerDraft {
  return draft.kind === kind ? draft : { ...EMPTY_TRACKER, kind };
}

/**
 * The secrets card the form has chosen, or null for a runner the defaults
 * name and setup does not offer: no card is chosen, and the runner goes on
 * the PR as the defaults had it until the operator chooses one.
 */
export function secretsChoice(runner: SetupForm["secretsRunner"]): SecretsChoice | null {
  return SECRETS_CARDS.some((card) => card.choice === runner) ? (runner as SecretsChoice) : null;
}

/** What choosing a secrets card patches into the form; the other runners' fields stay as typed. */
export const chooseSecrets = (runner: SecretsChoice): Partial<SetupForm> => ({ secretsRunner: runner });
