/**
 * How long a CI gate waits between polls: jittered, or what a throttled read
 * asked for. Not in `ci-doctor/gate.ts` because the pr-medic's gate waits by
 * the same policy, and one role's gate must not import another's (#314).
 */

/**
 * ±20% jitter on every wait. Four loops throttled together on 2026-09-28 came
 * back together on one 300s beat; the doctor is the loop most likely to be
 * running beside its own coders, so its polls have to drift off theirs.
 */
export const jittered = (seconds: number, random: () => number = Math.random): number =>
  Math.max(1, Math.round(seconds * (0.8 + random() * 0.4)));

/**
 * The wait after a throttled poll: what GitHub asked for, or five minutes.
 * No iteration is started from a throttled poll at all — a doctor that spawned
 * one would hand a model a store it could not refresh.
 */
export const throttleWaitSeconds = (retryAfterSeconds: number | null): number =>
  Math.max(1, retryAfterSeconds ?? 300);
