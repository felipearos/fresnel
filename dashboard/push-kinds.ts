/**
 * The alert kinds and the choice rule for the two pages with no host behind
 * them, the design preview and the demo (#873). A live page gets both from
 * `push.ts`.
 *
 * Copied from `push/kinds.ts` and `push/choices.ts`, because the dashboard
 * never imports ralph TypeScript; `push-adapter.test.ts` pins that they agree.
 * Browser-safe: it imports only types.
 */
import type { PushChoices, PushDeviceRequest, PushKindView } from "./contracts";

export const PUSH_KINDS: readonly PushKindView[] = [
  { id: "ticket-blocked", name: "Ticket blocked", on: true },
  { id: "gate-failure", name: "Gate failed", on: true },
  { id: "credential-expiry", name: "Credential expired", on: true },
  { id: "ci-incident", name: "CI incident", on: true },
  { id: "loop-restart-capped", name: "Loop not restarting", on: true },
  { id: "loop-retry-capped", name: "Loop out of retries", on: true },
  { id: "preflight-stalled", name: "Startup check stalled", on: true },
  { id: "migration-applied-stalled", name: "Migration waiting for its merge", on: true },
  { id: "shared-blocker", name: "Several loops blocked", on: true },
  { id: "verifier-alert", name: "Verifier alert", on: true },
  { id: "sentinel-alert", name: "Sentinel alert", on: true },
  { id: "gate-hold-exhausted", name: "Gate held too long", on: true },
  { id: "gate-blind", name: "Gate cannot see", on: true },
  { id: "control-blind", name: "Controls unreachable", on: true },
  { id: "harness-behind", name: "Harness out of date", on: true },
  { id: "usage-stop", name: "Usage stop", on: false },
  { id: "permission-denial", name: "Permission denied", on: false },
  { id: "rate-limit", name: "Rate limit", on: false },
  { id: "stage-timeout", name: "Stage timed out", on: false },
  { id: "no-sigil", name: "Iteration ended early", on: false },
  { id: "pr-opened", name: "PR opened", on: false },
  { id: "pr-merged", name: "PR merged", on: false },
  { id: "run-finished", name: "Run finished", on: false },
  { id: "role-invariant", name: "Role broke a rule", on: false },
  { id: "loop-restarted", name: "Loop restarted", on: false },
  { id: "loop-retried", name: "Loop retried", on: false },
];

/** What a device that chose nothing is sent. */
export const DEFAULT_PUSH_CHOICES: PushChoices = { kinds: {}, projects: null };

export type PushChoicesPatch = Pick<Extract<PushDeviceRequest, { action: "choose" }>, "kinds" | "projects">;

/** Why the host would refuse the patch, in the CLI's words, or null. */
export function pushPatchProblem({ kinds, projects }: PushChoicesPatch, hostProjects: readonly string[]): string | null {
  if (Object.keys(kinds ?? {}).some((id) => !PUSH_KINDS.some((kind) => kind.id === id))) return "'kinds' names a kind of alert that does not exist";
  if (projects?.some((id) => !hostProjects.includes(id))) return "'projects' names a project this host does not have";
  return null;
}

/** The choices with the patch applied: what it does not name stays, and only what differs from a default is kept. */
export function patchPushChoices(choices: PushChoices = DEFAULT_PUSH_CHOICES, patch: PushChoicesPatch): PushChoices {
  const asked = new Map(Object.entries({ ...choices.kinds, ...patch.kinds }));
  return {
    kinds: Object.fromEntries(PUSH_KINDS.flatMap(({ id, on }) => (asked.get(id) === !on ? [[id, !on]] : []))),
    projects: patch.projects === undefined ? choices.projects : patch.projects && [...new Set(patch.projects)],
  };
}
