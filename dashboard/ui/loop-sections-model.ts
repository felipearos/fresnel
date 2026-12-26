/**
 * What the opened sections of a loop's page decide on a phone (#1011), without
 * drawing them: where the live reading and the durable record disagree, which
 * agent stands first, the one line a plugin says, and a model's spend as fields.
 */
import type { ActorView, DashboardLoop, DoctorPluginView, Iteration, ModelSpendView } from "../contracts";
import { plural } from "./doctor-model";
import { compactTokens, usd } from "./usage-format";

export interface LiveDifference {
  label: string;
  /** Null is unknown, on either side. */
  live: string | null;
  record: string | null;
}

const iterationText = (iteration: Iteration | null): string | null => {
  if (iteration === null) return null;
  return iteration.max === null ? String(iteration.index) : `${iteration.index} of ${iteration.max}`;
};

const issueText = (issue: number | null): string | null => (issue === null ? null : `#${issue}`);

/**
 * Only the facts the live reading and the record tell apart, since a phone has no
 * room to say the same thing twice. Null when there is no live reading to compare;
 * empty when it agrees. `observedAt` has no counterpart in the record.
 */
export function liveDifferences(
  entry: Pick<DashboardLoop, "loopStatus" | "supervisor" | "run" | "iteration" | "issue" | "branch" | "presence">,
): LiveDifference[] | null {
  const { presence } = entry;
  if (presence === null) return null;
  // Compared as they are said, so an iteration differs by its numbers and not by its object.
  const pairs: LiveDifference[] = [
    { label: "Status", live: presence.status, record: entry.loopStatus },
    { label: "Supervisor", live: presence.supervisor, record: entry.supervisor },
    { label: "Run", live: presence.run, record: entry.run },
    { label: "Iteration", live: iterationText(presence.iteration), record: iterationText(entry.iteration) },
    { label: "Issue", live: issueText(presence.issue), record: issueText(entry.issue) },
    { label: "Branch", live: presence.branch, record: entry.branch },
  ];
  return pairs.filter(({ live, record }) => live !== record);
}

/** Who works now goes first, so it is seen without a scroll; the rest keep their order. */
export const runningFirst = (actors: readonly ActorView[]): ActorView[] => [
  ...actors.filter(({ state }) => state === "running"),
  ...actors.filter(({ state }) => state !== "running"),
];

/** The worst thing a plugin's diagnosis found. A check not made is not a pass, so it is said when nothing failed. */
export function pluginLine({ problem, checks }: Pick<DoctorPluginView, "problem" | "checks">): { text: string; tone: "good" | "warn" | "bad" } {
  if (problem !== null) return { text: "The doctor did not answer", tone: "warn" };
  if (checks.length === 0) return { text: "No checks", tone: "good" };
  const failed = checks.filter(({ status }) => status === "fail").length;
  if (failed > 0) return { text: `${plural(failed, "check")} failed`, tone: "bad" };
  const skipped = checks.filter(({ status }) => status === "skipped").length;
  if (skipped > 0) return { text: `${plural(skipped, "check")} not made`, tone: "warn" };
  return { text: "Every check passed", tone: "good" };
}

/** A model's row of the cost table as label and value. A cost nobody reported is said, never shown as zero. */
export const modelFields = ({ costUsd, tokens }: ModelSpendView): { label: string; value: string }[] => [
  { label: "Reported cost", value: costUsd === null ? "not reported: this harness gives tokens but no cost" : usd(costUsd) },
  { label: "Input", value: compactTokens(tokens.input) },
  { label: "Output", value: compactTokens(tokens.output) },
  { label: "Cache read", value: compactTokens(tokens.cacheRead) },
  { label: "Cache write", value: compactTokens(tokens.cacheWrite) },
];
