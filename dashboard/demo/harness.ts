/**
 * The demo's harness (#941): what its agents miss, and an Update button that
 * works. The press is an edit of the visitor's, replayed at each read like the
 * others, so a reload of the page finds the update as far as it has got.
 *
 * Browser-safe: it imports the body parser, the edit log's cap and the
 * showcase's facts, and only types besides.
 */
import { parseHarnessUpdate, readBody } from "../command-requests";
import type { HarnessVersionView } from "../contracts";
import { DEMO_MAX_EDITS, EDITS_FULL } from "./controls";
import type { DemoHandlers, DemoLog } from "./decisions";
import { showcaseHarnessVersion } from "./showcase";
import { DEMO_LINEUP_ROOT } from "./world-reads";

function harnessView(log: DemoLog, nowMs: number): HarnessVersionView {
  const press = log.edits().find((edit) => edit.kind === "harness-update");
  // The clock can be set back under a stored press.
  return showcaseHarnessVersion(
    nowMs,
    DEMO_LINEUP_ROOT,
    press === undefined ? null : { startedAt: new Date(press.pressedAt).toISOString(), passed: Math.max(0, log.simAt(nowMs) - press.at) },
  );
}

export const DEMO_HARNESS = {
  "GET /api/harness-version": ({ context }) => ({ body: harnessView(context.log, context.nowMs) }),
  "POST /api/harness-update": async ({ context }) => {
    const { log, nowMs } = context;
    parseHarnessUpdate(await readBody(context.request));
    log.reload(nowMs);
    const run = harnessView(log, nowMs).update;
    // As the live route: a second press of one under way is the same one.
    if (run != null) return run.endedAt === null ? { body: { startedAt: run.startedAt } } : { status: 409, error: "NothingToUpdate", message: "There is nothing to update now." };
    if (log.edits().length >= DEMO_MAX_EDITS) return { status: 409, error: "DemoLogFull", message: EDITS_FULL };
    log.appendEdit({ kind: "harness-update", at: log.editAt(nowMs), pressedAt: nowMs });
    return { body: { startedAt: new Date(nowMs).toISOString() } };
  },
} satisfies DemoHandlers;
