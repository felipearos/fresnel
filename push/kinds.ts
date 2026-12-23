/**
 * What the push devices are told of (#870): every kind of alert a loop raises,
 * in a name short enough for a phone, and whether a device gets it until it
 * chooses for itself (`push/choices.ts`, #873).
 *
 * On is what needs a person: work has stopped, or production may be hurting,
 * and no loop will fix it. The rest is news, or something the loop recovers
 * from by itself, and is read on the dashboard.
 */
import type { NotificationKind } from "../loop/push-notification";

export interface AlertKind {
  name: string;
  /** Whether a device that has not chosen gets it. */
  on: boolean;
}

/**
 * Raised once for the whole host, and about the loops of every project: by
 * whichever loop came first (`loop/gate-blind.ts`), or by the dashboard for the
 * checkout they share (`loop/harness-version.ts`). So a device's project list
 * does not hold one back.
 */
export const HOST_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>(["gate-blind", "harness-behind"]);

export const ALERT_KINDS = {
  "ticket-blocked": { name: "Ticket blocked", on: true },
  "gate-failure": { name: "Gate failed", on: true },
  "credential-expiry": { name: "Credential expired", on: true },
  "ci-incident": { name: "CI incident", on: true },
  "loop-restart-capped": { name: "Loop not restarting", on: true },
  "loop-retry-capped": { name: "Loop out of retries", on: true },
  "preflight-stalled": { name: "Startup check stalled", on: true },
  "migration-applied-stalled": { name: "Migration waiting for its merge", on: true },
  "shared-blocker": { name: "Several loops blocked", on: true },
  "verifier-alert": { name: "Verifier alert", on: true },
  "sentinel-alert": { name: "Sentinel alert", on: true },
  "gate-hold-exhausted": { name: "Gate held too long", on: true },
  "gate-blind": { name: "Gate cannot see", on: true },
  "control-blind": { name: "Controls unreachable", on: true },
  "harness-behind": { name: "Harness out of date", on: true },
  "usage-stop": { name: "Usage stop", on: false },
  "permission-denial": { name: "Permission denied", on: false },
  "rate-limit": { name: "Rate limit", on: false },
  "stage-timeout": { name: "Stage timed out", on: false },
  "no-sigil": { name: "Iteration ended early", on: false },
  "pr-opened": { name: "PR opened", on: false },
  "pr-merged": { name: "PR merged", on: false },
  "run-finished": { name: "Run finished", on: false },
  "role-invariant": { name: "Role broke a rule", on: false },
  "loop-restarted": { name: "Loop restarted", on: false },
  "loop-retried": { name: "Loop retried", on: false },
} as const satisfies Record<NotificationKind, AlertKind>;
