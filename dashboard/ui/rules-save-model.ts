/**
 * What the Sentinel, Verifier and Reviewer sheets say about a rules save (#787),
 * kept apart from the React so it can be tested without a DOM, and shared so the
 * three sheets cannot drift: a save either lands on the base branch at once
 * (`configChanges: "commit"`, the default) or opens a config PR (`"pr"`, or when
 * the direct push was refused).
 */
import type { ConfigChanges, RulesSaveResult } from "../contracts";
import type { Tone } from "./agents-model";

/** What a form says after a save: every form on the draft session (`form-draft-session.ts`) answers with one, not only the rules sheets. */
export interface SaveNotice {
  tone: Tone;
  text: string;
  /** The PR to open, when the save opened one. */
  url?: string;
  /** A list the notice shows under its text (the routing's refused save lists the answer's problems). */
  items?: string[];
}

/** Whose rules: the sentence names the loop that reads them. */
export type RulesOwner = "sentinel" | "verifier" | "reviewer";

export function rulesSaveNotice(result: RulesSaveResult, owner: RulesOwner): SaveNotice {
  switch (result.outcome) {
    case "committed":
      return {
        tone: "good",
        text: `Saved to ${result.commit.branch} (${result.commit.sha.slice(0, 7)}). The ${owner} picks it up on its next poll.`,
      };
    case "proposed":
      return result.notCommitted === undefined
        ? { tone: "good", text: "Proposed the new rules. They apply once the PR is merged.", url: result.pr.url }
        : {
            tone: "warn",
            text: `Couldn't commit directly (${result.notCommitted}), opened a PR instead. The new rules apply once it is merged.`,
            url: result.pr.url,
          };
    case "refused":
      return { tone: "bad", text: `Not saved: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `The rules branch may be pushed, but the PR was not opened: ${result.why}` };
  }
}

/** The sheet's words for its save, which depend on where the save lands. */
export interface RulesSaveCopy {
  button: string;
  busy: string;
  /** The note above the button. */
  hint: string;
}

export function rulesSaveCopy(configChanges: ConfigChanges, baseBranch: string, owner: RulesOwner): RulesSaveCopy {
  return configChanges === "pr"
    ? {
        button: "Propose rules",
        busy: "Proposing…",
        hint: `Save opens a PR against ${baseBranch}. The ${owner} reads the new rules once it is merged.`,
      }
    : {
        button: "Save rules",
        busy: "Saving…",
        hint:
          `Save commits the rules to ${baseBranch}, and the ${owner} picks them up on its next poll. ` +
          "If the push is refused (a protected branch, or the branch moved), it opens a PR instead.",
      };
}

/**
 * The On/Off switch on the Sentinel, Verifier and Reviewer sheets, and the line
 * their cards show while off (#789). The state is the base branch's `enabled`,
 * which the gate re-reads every poll; absent means on, as the harness reads it.
 */
export interface AgentSwitch {
  on: boolean;
  /** The note beside the switch: what the state means, and where a switch lands. */
  hint: string;
  /** What a card says while it is off, or null while on: a card speaks up only for the unusual state. */
  card: string | null;
}

/** The words a card shows for an agent its config switched off. */
export const OFF_CARD = "Off: disabled in config";

export function agentSwitch(rules: { enabled?: boolean } | null, owner: RulesOwner, configChanges: ConfigChanges, baseBranch: string): AgentSwitch {
  const on = rules?.enabled !== false;
  const state = on
    ? `The ${owner} is on.`
    : `The ${owner} is off: its gate keeps polling, and reads, writes and hands over nothing until it is switched on.`;
  const lands =
    configChanges === "pr"
      ? `Switching opens a PR against ${baseBranch}; it applies once merged.`
      : `Switching saves to ${baseBranch} at once, and the ${owner} follows on its next poll.`;
  return { on, hint: `${state} ${lands}`, card: on ? null : OFF_CARD };
}

/** What the sheet says after a switch: a commit names the new state; the rest are a rules save's words. */
export function switchNotice(result: RulesSaveResult, owner: RulesOwner, enabled: boolean): SaveNotice {
  if (result.outcome !== "committed") return rulesSaveNotice(result, owner);
  return {
    tone: "good",
    text: `Switched ${enabled ? "on" : "off"} on ${result.commit.branch} (${result.commit.sha.slice(0, 7)}). The ${owner} ${enabled ? "starts" : "stops"} on its next poll.`,
  };
}

/**
 * The kill switch strip's words: what state the agent is in, the one verb that changes it, and where that change lands.
 * The strip saves at once, unlike the rules below it, so it says so in place
 * of the rules' Save.
 */
export interface KillSwitchCopy {
  status: "Running" | "Off";
  action: "Turn off" | "Turn on";
  /** Beside the status: "applies now" or "opens a PR". */
  applies: string;
}

export function killSwitchCopy(on: boolean, configChanges: ConfigChanges, baseBranch: string): KillSwitchCopy {
  return {
    status: on ? "Running" : "Off",
    action: on ? "Turn off" : "Turn on",
    applies: configChanges === "pr" ? `Applies once its PR into ${baseBranch} merges` : `Applies now: commits to ${baseBranch}`,
  };
}

/**
 * The sensitivity presets the rules sheets offer over their thresholds: a
 * name for the usual bars, so most projects set them in one click. Balanced
 * is always the harness's defaults; Strict flags sooner (lower bars), Relaxed
 * later (higher ones). A form whose thresholds match none reads as "custom".
 */
export const SENSITIVITIES = ["relaxed", "balanced", "strict"] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const SENSITIVITY_LABELS: Record<Sensitivity | "custom", string> = {
  relaxed: "Relaxed",
  balanced: "Balanced",
  strict: "Strict",
  custom: "Custom",
};

/**
 * How many rule fields differ between two forms' values, `enabled` left out:
 * the switch saves on its own and never makes the rules dirty. Compared as
 * the values the harness would receive, so "24" and "24.0", or "1,6" and
 * "1, 6", are no change.
 */
export function changedFields<T extends Record<string, unknown>>(a: T, b: T, keys: readonly (keyof T)[]): (keyof T)[] {
  return keys.filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}

/** What the sheet says after a Connect: a setup is always a PR, so success names what happens once it merges. */
export function connectNotice(result: RulesSaveResult, owner: RulesOwner): SaveNotice {
  switch (result.outcome) {
    case "proposed":
      return { tone: "warn", text: `Opened the ${owner} setup PR. It starts in observe mode once the PR is merged.`, url: result.pr.url };
    case "committed":
      // Never answered for a setup; spoken as a save should a server ever commit one.
      return rulesSaveNotice(result, owner);
    case "refused":
      return { tone: "bad", text: `Not set up: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `The setup branch may be pushed, but the PR was not opened: ${result.why}` };
  }
}

/** "1 user", "2 users": a typed value, so "1.5" reads as plural, as a count of anything but one does. */
export const count = (value: string, noun: string): string => `${value} ${value.trim() === "1" ? noun : `${noun}s`}`;
