/**
 * The demo's learnings (`learnings.ts`), read the way the Learnings page reads
 * them. Pins that every project has a page to show,
 * and that the entries stay dated beside the request rather than ageing.
 */
import { describe, expect, it } from "vitest";
import { fixStatus } from "../ui/learnings-model";
import { demoLearnings } from "./learnings";
import { DEMO_PROJECT_IDS, DEMO_SEED, createWorld, factsOf } from "./world";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

describe("the demo's learnings", () => {
  it("gives every project its learnings: its own file, then the harness's", () => {
    const all = factsOf(createWorld(DEMO_SEED), NOW);
    expect(all.map((facts) => facts.project.id)).toEqual([...DEMO_PROJECT_IDS]);
    for (const facts of all) {
      const read = facts.snapshot.learnings;
      expect(read, facts.project.id).toBeDefined();
      expect(read!.sources.map((source) => source.scope)).toEqual(["project", "harness"]);
      expect(read!.sources.every((source) => source.present)).toBe(true);
      // The harness's list is open on every project.
      expect(read!.sources[1]!.entries.length).toBeGreaterThan(0);
    }
  });

  it("writes the busy projects' own entries, newest first, each dated within two weeks of the request", () => {
    for (const id of ["storefront", "acme-shop", "pocket", "ledger-api", "tiny-cli", "legacy-portal", "night-batch"]) {
      const [project] = demoLearnings(id, NOW).sources;
      expect(project!.file).toBe(`learnings/${id}.md`);
      expect(project!.entries.length, id).toBeGreaterThan(0);
      expect(project!.fixed.length, id).toBeGreaterThan(0);
      const dates = project!.entries.map((entry) => Date.parse(entry.date!));
      expect(dates).toEqual([...dates].sort((left, right) => right - left));
      for (const date of dates) {
        expect(date).toBeLessThanOrEqual(NOW);
        expect(date).toBeGreaterThan(NOW - 15 * DAY);
      }
      expect(new Set(project!.entries.map((entry) => entry.slug)).size).toBe(project!.entries.length);
    }
    // A day later every date has moved a day on: the list never ages out.
    const dateAt = (nowMs: number) => demoLearnings("storefront", nowMs).sources[0]!.entries[0]!.date;
    expect(Date.parse(dateAt(NOW + DAY)!) - Date.parse(dateAt(NOW)!)).toBe(DAY);
  });

  it("marks an entry queued exactly when its fix is the filer's placeholder, and gives the page a ticket, a queued and an unfiled fix", () => {
    const read = demoLearnings("storefront", NOW);
    for (const entry of read.sources.flatMap((source) => source.entries)) {
      expect(entry.fixPending).toBe(/^no issue yet/i.test(entry.fix ?? ""));
      for (const again of entry.seenAgain) expect(again).toMatch(/^\d{4}-\d{2}-\d{2} /);
    }
    // Every fix reads as one of the page's chips: a ticket, queued, the operator's, plain text or none.
    const kinds = new Set(read.sources.flatMap((source) => source.entries).map((entry) => fixStatus(entry).kind));
    expect([...kinds]).toEqual(expect.arrayContaining(["ticket", "queued", "none"]));
    // A project with no list of its own still has its file, empty, beside the harness's.
    const added = demoLearnings("a-project-the-operator-added", NOW);
    expect(added.sources[0]).toMatchObject({ present: true, entries: [], fixed: [] });
  });
});
