// @vitest-environment node
/**
 * The verdict a refuted gate gets when the ticket it named was a rescue.
 *
 * The triager's rescue bucket offers tickets wearing a CODER loop's
 * `-blocked`, and its take-one claims past that block. Before #276 the claim
 * race read the same block as "held by that coder", so a refuted rescue came
 * back `lost`: the supervisor neither stored the verdict nor counted the
 * disagreement, and the gate named the ticket again every 600 s forever.
 * These pin that `claimRace` uses the frontier's rescuable-block definition
 * for a loop that takes from the triage bucket, and only for it.
 */
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";

import { EXIT_CODE, claimRace, type RaceIo } from "./claim-race";
import type { LiveIssue } from "../frontier/next-tasks";

// loggd's roster: coders ralph, rafa, remo, rulo, testo; triager tria; ci-doctor doc.
process.env.RALPH_PROJECT = join(dirname(__dirname), "fixtures", "loggd");

const withLabels = (...names: string[]): LiveIssue => ({
  assignees: [],
  labels: names.map((name) => ({ name })),
  closedByPullRequestsReferences: [],
});

// No lease, no linked PR: only the labels can say who holds the ticket.
const io = (issue: LiveIssue): RaceIo => ({
  nowMs: 1_000_000,
  lease: () => undefined,
  readLive: async () => issue,
  readPullRequest: async (n) => {
    throw new Error(`no PR #${n} in this test`);
  },
});

describe("claimRace for a rescue", () => {
  it("is not excused as a claim race lost to the coder whose block the rescue came for", async () => {
    const verdict = await claimRace(4508, "tria", io(withLabels("ready-for-agent", "ralph-blocked")));
    expect(verdict.outcome).toBe("free");
    expect(EXIT_CODE[verdict.outcome]).toBe(1);
  });

  it("still loses to another loop's -wip", async () => {
    const verdict = await claimRace(4508, "tria", io(withLabels("ralph-blocked", "rafa-wip")));
    expect(verdict).toMatchObject({ outcome: "lost", holder: "rafa" });
    expect(EXIT_CODE[verdict.outcome]).toBe(0);
  });

  it("still loses to a non-coder loop's -blocked", async () => {
    // A block a person was meant to see; the rescue may not claim past it.
    const verdict = await claimRace(4508, "tria", io(withLabels("ralph-blocked", "doc-blocked")));
    expect(verdict).toMatchObject({ outcome: "lost", holder: "doc" });
  });

  it("still loses to an assignee", async () => {
    const verdict = await claimRace(4508, "tria", io({
      ...withLabels("ralph-blocked"),
      assignees: [{ login: "someone" }],
    }));
    expect(verdict).toMatchObject({ outcome: "lost", holder: "someone" });
  });

  it("leaves a coder's view unchanged: another coder's -blocked is still a lost race", async () => {
    const verdict = await claimRace(4508, "rafa", io(withLabels("ready-for-agent", "ralph-blocked")));
    expect(verdict).toMatchObject({ outcome: "lost", holder: "ralph" });
    expect(verdict.line).toBe("lost the claim race for #4508 to ralph (labeled ralph-blocked)");
  });
});
