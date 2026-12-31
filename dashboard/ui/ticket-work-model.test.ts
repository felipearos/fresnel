import { afterEach, describe, expect, it } from "vitest";

import type { TicketWorkRow } from "../contracts";
import { setTrackerLinks } from "./issue-link";
import { ticketAppsOn, workOn } from "./ticket-work-model";

const REPO = "https://github.com/acme/shop";
const row = (id: string, over: Partial<TicketWorkRow>): TicketWorkRow => ({ app: { id, title: id, mark: null }, name: "A thread", state: "waiting", at: null, issues: [], pulls: [], ...over });

describe("the apps a ticket is open in", () => {
  afterEach(() => setTrackerLinks(null));

  it("matches a ticket on the project's own tracker, never the GitHub issue of its number", () => {
    const work = [
      row("linear", { issues: ["https://linear.app/acme/issue/AND-7/fix-the-form"] }),
      row("longer", { issues: ["https://linear.app/acme/issue/AND-77/another"] }),
      row("github", { issues: [`${REPO}/issues/7`] }),
    ];
    setTrackerLinks({ kind: "linear", prefix: "AND-", link: "https://linear.app/acme/issue/AND-{n}" });
    expect(workOn(work, { number: 7, pull: null }, REPO).map(({ app }) => app.id)).toEqual(["linear"]);
    setTrackerLinks({ kind: "linear", prefix: "AND-", link: null });
    expect(workOn(work, { number: 7, pull: null }, REPO)).toEqual([]);
  });

  it("ties a thread by its ticket's address or by the ticket's pull request, in the same repository", () => {
    const work = [
      row("issue", { issues: ["https://github.com/Acme/Shop/issues/7/"] }),
      row("pull", { pulls: [`${REPO}/pull/70`] }),
      row("elsewhere", { issues: ["https://github.com/acme/other/issues/7"], pulls: ["https://github.com/acme/other/pull/70"] }),
      row("longer", { issues: [`${REPO}/issues/77`] }),
    ];
    expect(workOn(work, { number: 7, pull: { pr: 70 } }, REPO).map(({ app }) => app.id)).toEqual(["issue", "pull"]);
    expect(workOn(work, { number: 7, pull: null }, REPO).map(({ app }) => app.id)).toEqual(["issue"]);
    expect(workOn(work, { number: 7, pull: null }, null)).toEqual([]);
  });

  it("shows an app once: the thread at work, else the latest", () => {
    const issues = [`${REPO}/issues/7`];
    const old = row("a", { name: "old", at: "2026-01-01T00:00:00Z", issues });
    const late = row("a", { name: "late", at: "2026-01-02T00:00:00Z", issues });
    const busy = row("a", { name: "busy", state: "working", at: "2025-01-01T00:00:00Z", issues });
    const names = (work: TicketWorkRow[]) => workOn(work, { number: 7, pull: null }, REPO).map(({ name }) => name);
    expect(names([old, late])).toEqual(["late"]);
    expect(names([old, late, busy])).toEqual(["busy"]);
  });

  it("is on for a host that does not know the setting", () => {
    expect([ticketAppsOn({}), ticketAppsOn({ ticketApps: true }), ticketAppsOn({ ticketApps: false })]).toEqual([true, true, false]);
  });
});
