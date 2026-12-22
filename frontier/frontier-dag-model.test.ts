/**
 * The frontier's blocker model when the open-issue census is cut at its bound.
 *
 * The census reads newest first, so what falls past the bound is the OLDEST
 * open issues. A `## Blocked by` ref to one of them is in neither the open nor
 * the closed set; reading that as "unknown, gates nothing" would offer its
 * dependent while the blocker is still open. Pure: no process is spawned.
 */

import { describe, expect, it } from "vitest";

import { buildTickets, classify, type RawIssue } from "./next-tasks";
import type { ProjectIdentity } from "./relations";

const PROJECT: ProjectIdentity = { kind: "github", repository: null };

const dependent: RawIssue = {
  number: 600,
  title: "a ticket behind an old blocker",
  body: "## What to build\n\nStuff.\n\n## Blocked by\n\n- #3\n",
  labels: [{ name: "ready-for-agent" }],
  assignees: [],
  author: { login: "acme-owner" },
  comments: [],
};

describe("a prose blocker the open-issue census did not see", () => {
  it("does not offer a ticket whose prose blocker is an older open issue", () => {
    const tickets = buildTickets(PROJECT, [dependent], [[]], new Set(), [], new Map(), { openCensusCut: true });
    const frontier = classify(tickets, [], {});
    expect(frontier.readyTasks.map((ticket) => ticket.number)).not.toContain(600);
    expect(tickets.get(600)!.openBlockers).toEqual([3]);
  });

  it("still offers it when the census was whole (an unknown ref gates nothing)", () => {
    const tickets = buildTickets(PROJECT, [dependent], [[]], new Set());
    const frontier = classify(tickets, [], {});
    expect(frontier.readyTasks.map((ticket) => ticket.number)).toContain(600);
    expect(tickets.get(600)!.openBlockers).toEqual([]);
  });

  it("lets a newer unseen ref gate nothing, since it cannot be past the cut", () => {
    const newer: RawIssue = { ...dependent, body: "## Blocked by\n\n- #700\n" };
    const tickets = buildTickets(PROJECT, [newer], [[]], new Set(), [], new Map(), { openCensusCut: true });
    expect(tickets.get(600)!.openBlockers).toEqual([]);
    expect(classify(tickets, [], {}).readyTasks.map((ticket) => ticket.number)).toContain(600);
  });

  it("lets an older ref that is an open PR gate nothing", () => {
    const pr = { number: 3, closingIssuesReferences: [] };
    const tickets = buildTickets(PROJECT, [dependent], [[]], new Set(), [pr], new Map(), { openCensusCut: true });
    expect(tickets.get(600)!.openBlockers).toEqual([]);
  });
});
