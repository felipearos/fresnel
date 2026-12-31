// @vitest-environment node
/**
 * The reviewer's pull request store (loggd#3618): a new head starts over until
 * a review is published and changes nothing after that, a session that ends without a final draft
 * leaves the automatic one for the gate, one head is leased to one session,
 * and a store that cannot be read is refused rather than overwritten.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import {
  emptyStore,
  loadStore,
  MAX_ATTEMPTS,
  MAX_POST_FAILURES,
  pruneClosed,
  PULL_STATES,
  pullFree,
  recordDraft,
  recordFailure,
  recordHandover,
  recordPosted,
  recordPostFailure,
  recordSighting,
  releaseLease,
  reviewsOn,
  takeLease,
  withStore,
  type Draft,
  type PullRecord,
  type PullSighting,
  type PullState,
  type ReviewerStore,
} from "./store";

const NOW = new Date("2026-12-08T12:00:00Z");
const later = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);
const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);

const sighting = (over: Partial<PullSighting> = {}): PullSighting => ({
  number: 7, title: "Sync queue retries", author: "alice", base: "main", head: SHA, skip: null, ...over,
});

const draft = (head = SHA): Draft => ({ head, at: NOW.toISOString(), source: "auto", findings: [], runs: [] });

const seeded = (): ReviewerStore => {
  const store = emptyStore();
  recordSighting(store, sighting(), NOW);
  return store;
};

describe("sightings", () => {
  it("records a new pull request as seen, and a skipped one with its reason", () => {
    const store = emptyStore();
    expect(recordSighting(store, sighting(), NOW)).toMatchObject({ state: "seen", headSeenAt: NOW.toISOString(), attempts: 0 });
    expect(recordSighting(store, sighting({ number: 8, skip: "draft" }), NOW)).toMatchObject({ state: "skipped", skipped: "draft" });
  });

  it.each([["comment", "posted"], ["observe", "observed"]] as const)("keeps the reviewed head when a push follows a review published in %s mode", (mode, state) => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    recordDraft(store, "7", draft(), mode, NOW);
    const posted = { at: NOW.toISOString(), head: SHA, reviewId: null, inline: 0, outside: 0 };
    // No key kept, as when the review had nothing to say or observe mode wrote nothing.
    recordPosted(store, "7", posted, [], mode);
    const after = recordSighting(store, sighting({ head: SHA2, title: "Renamed", skip: "a draft" }), later(10));
    expect(after).toMatchObject({ head: SHA, title: "Renamed", state, skipped: null, draft: draft(), mode, posted, headSeenAt: NOW.toISOString() });
  });

  it.each(["seen", "reviewing", "drafted", "failed", "skipped"] as const)("starts a new head over when nothing was published for the last one: %s", (state) => {
    const store = seeded();
    Object.assign(store.pulls["7"]!, { state, attempts: 2, postFailures: 1, draft: draft(), mode: "comment" });
    const moved = recordSighting(store, sighting({ head: SHA2 }), later(10));
    expect(moved).toMatchObject({ head: SHA2, state: "seen", attempts: 0, postFailures: 0, draft: null, mode: null, postedKeys: [] });
    expect(moved.headSeenAt).toBe(later(10).toISOString());
  });

  describe("a store that reset published records on a push, and kept only their keys", () => {
    const legacy = (state: PullState): ReviewerStore => {
      const store = seeded();
      Object.assign(store.pulls["7"]!, { state, skipped: state === "skipped" ? "a draft" : null, postedKeys: ["k1"] });
      return store;
    };

    it.each([
      ["seen", SHA], ["skipped", SHA],
      ["seen", SHA2], ["skipped", SHA2], ["reviewing", SHA2], ["drafted", SHA2], ["failed", SHA2],
    ] as const)("counts a %s record as reviewed when sighted at %s", (state, head) => {
      const record = recordSighting(legacy(state), sighting({ head }), later(10));
      expect(record).toMatchObject({ head: SHA, state: "posted", skipped: null, draft: null, posted: null, postedKeys: ["k1"] });
    });

    it.each(["reviewing", "drafted", "failed"] as const)("leaves a %s record alone at the same head", (state) => {
      expect(recordSighting(legacy(state), sighting(), later(10)).state).toBe(state);
    });

    it.each([1, MAX_ATTEMPTS])("counts it as reviewed when its repeat review ends with no draft, after %i attempts", (attempts) => {
      const store = legacy("reviewing");
      store.pulls["7"]!.attempts = attempts;
      expect(recordFailure(store, "7", NOW).state).toBe("posted");
    });

    it("reads a record with no keys at all as one with none", () => {
      const store = seeded();
      delete (store.pulls["7"] as Partial<PullRecord>).postedKeys;
      expect(recordSighting(store, sighting(), NOW)).toMatchObject({ state: "seen", postedKeys: [] });
    });
  });

  it("a draft marked ready goes back to seen and its settle window starts then", () => {
    const store = emptyStore();
    recordSighting(store, sighting({ skip: "draft" }), NOW);
    const ready = recordSighting(store, sighting(), later(30));
    expect(ready).toMatchObject({ state: "seen", skipped: null, headSeenAt: later(30).toISOString() });
  });

  it("never turns a head under review into a skip", () => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    expect(recordSighting(store, sighting({ skip: "draft" }), NOW).state).toBe("reviewing");
  });

  it("drops the records and leases of closed pull requests", () => {
    const store = seeded();
    recordSighting(store, sighting({ number: 9 }), NOW);
    takeLease(store, "9", { run: "r", loop: "l", pid: 1, host: "h" }, NOW.getTime());
    expect(pruneClosed(store, new Set([7]))).toEqual([9]);
    expect(Object.keys(store.pulls)).toEqual(["7"]);
    expect(store.leases).toEqual({});
  });

  it.each(PULL_STATES)("keeps a closed pull request's record only while its review is still to come: %s", (state) => {
    const store = seeded();
    store.pulls["7"]!.state = state;
    const kept = state === "drafted" || state === "reviewing";
    expect(pruneClosed(store, new Set())).toEqual(kept ? [] : [7]);
  });
});

describe("a session's outcome", () => {
  it("counts the handover against the day", () => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    expect(reviewsOn(store, "2026-12-08")).toBe(1);
    expect(store.pulls["7"]).toMatchObject({ state: "reviewing", attempts: 1 });
  });

  it("keeps the automatic draft under review, so the gate does not post while the session is still merging", () => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    expect(recordDraft(store, "7", draft(), "observe", NOW, { final: false }).state).toBe("reviewing");
    expect(recordDraft(store, "7", { ...draft(), source: "session" }, "observe", NOW).state).toBe("drafted");
  });

  it("hands the automatic draft over when the session ends without the final step", () => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    recordDraft(store, "7", draft(), "observe", NOW, { final: false });
    expect(recordFailure(store, "7", NOW).state).toBe("drafted");
  });

  it("gives a head with no draft another session, then fails it past the cap", () => {
    const store = seeded();
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      recordHandover(store, "7", NOW);
      expect(recordFailure(store, "7", NOW).state).toBe("seen");
    }
    recordHandover(store, "7", NOW);
    expect(recordFailure(store, "7", NOW).state).toBe("failed");
  });

  it("refuses a draft for a head that is gone, or for a head already posted", () => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    expect(() => recordDraft(store, "7", draft(SHA2), "comment", NOW)).toThrow(/head that is gone/);
    recordDraft(store, "7", draft(), "comment", NOW);
    recordPosted(store, "7", { at: NOW.toISOString(), head: SHA, reviewId: 1, inline: 0, outside: 0 }, [], "comment");
    expect(() => recordDraft(store, "7", draft(), "comment", NOW)).toThrow(/already posted/);
  });

  it("records an observe-mode draft as observed, and fails a post that keeps failing", () => {
    const store = seeded();
    recordHandover(store, "7", NOW);
    recordDraft(store, "7", draft(), "observe", NOW);
    expect(recordPosted(store, "7", { at: NOW.toISOString(), head: SHA, reviewId: null, inline: 2, outside: 1 }, [], "observe").state).toBe("observed");

    const other = seeded();
    recordHandover(other, "7", NOW);
    recordDraft(other, "7", draft(), "comment", NOW);
    for (let failure = 1; failure < MAX_POST_FAILURES; failure++) expect(recordPostFailure(other, "7", NOW).state).toBe("drafted");
    expect(recordPostFailure(other, "7", NOW).state).toBe("failed");
  });
});

describe("leases", () => {
  const holder = { run: "run-1", loop: "rev", pid: 100, host: "box" };
  const alive = () => true;
  const dead = () => false;

  it("lets one holder have a pull request at a time, until it expires or its process dies", () => {
    const store = emptyStore();
    expect(takeLease(store, "7", holder, NOW.getTime(), { alive })).toBe(true);
    const other = { ...holder, run: "run-2" };
    expect(takeLease(store, "7", other, NOW.getTime(), { alive })).toBe(false);
    expect(pullFree(store.leases, "7", holder, NOW.getTime(), alive)).toBe(true);
    expect(pullFree(store.leases, "7", other, NOW.getTime(), dead)).toBe(true);
    expect(pullFree(store.leases, "7", other, later(5).getTime(), alive)).toBe(true);
    releaseLease(store, "7");
    expect(store.leases).toEqual({});
  });
});

describe("the file", () => {
  const storeIn = (): string => join(scratchDir("reviewer-store-"), "ralph", "reviewer-pulls.json");

  it("is created on first write and read back", async () => {
    const path = storeIn();
    await withStore(path, (store) => { recordSighting(store, sighting(), NOW); });
    const loaded = loadStore(path);
    expect(loaded.kind === "ok" && loaded.store.pulls["7"]!.head).toBe(SHA);
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
  });

  it("refuses to overwrite a store it cannot read", async () => {
    const path = storeIn();
    await withStore(path, () => undefined);
    writeFileSync(path, "{ not json");
    await expect(withStore(path, () => undefined)).rejects.toThrow(/unreadable/);
    expect(readFileSync(path, "utf8")).toBe("{ not json");
  });
});
