/** What the shared `gh` runner (`tracker/command.ts`) answers, for a fake `gh` that stands in for it. */
import { classifyRateLimit } from "../frontier/github-rate-limit";
import type { GhRun } from "../tracker/command";

/** A call that worked and printed `stdout`. */
export const ghOk = (stdout: string): GhRun => ({ outcome: "ok", stdout, reason: null, throttle: null });

/** A call that failed with `reason` on stderr, throttled when the runner would read it so. */
export const ghFailed = (reason: string, stdout = ""): GhRun => ({
  outcome: "failed",
  stdout,
  reason,
  throttle: classifyRateLimit(reason),
});

/** A call this side ended: a write may have landed. */
export const ghUnknown = (reason: string): GhRun => ({ outcome: "unknown", stdout: "", reason, throttle: null });
