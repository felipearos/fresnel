import { describe, expect, it } from "vitest";

import type { DashboardOverview, FrontierRead } from "../contracts";
import { overviewOf } from "../overview";
import type { ProjectRead, ReadOutcome } from "./factory-model";
import { emptyFloorLine, floorNotes, projectRead } from "./floor-reads-model";
import type { Read } from "./query-reads";

const AT = new Date("2026-12-22T10:00:00Z");

/** Two overviews told apart by when they were generated. */
const overview = (generatedAt: string): DashboardOverview =>
  overviewOf({
    generatedAt,
    loops: [],
    reconciliation: { orphaned: [], prunable: [] },
    unattributed: [],
    ownership: { issues: [], contested: [], sources: { leases: "ok", github: "ok" } },
    frontier: null,
    ciHealth: null,
    following: null,
    learnings: null,
  });
const older = overview("2026-12-22T09:00:00.000Z");
const newer = overview("2026-12-22T10:00:00.000Z");

const frontierAt = (readAt: string): FrontierRead => ({
  readAt,
  view: {
    ready: [], occupied: [], specs: [], inFlight: [], blocked: [], gates: [], stuck: [], tree: [], stuckReasons: [], untriaged: [],
    triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
    human: [], dropped: [],
  },
  problem: null,
  prs: [],
});
const olderFrontier = frontierAt("2026-12-22T09:00:00.000Z");
const newerFrontier = frontierAt("2026-12-22T10:00:00.000Z");

const nothing = undefined;
const held = (dashboard: DashboardOverview, frontier: FrontierRead | null = null): ProjectRead => ({
  id: "acme",
  outcome: { state: "read" },
  dashboard,
  frontier,
  tickets: { state: "read" },
});
const ready = <T>(data: T): Read<T> => ({ state: "ready", data, at: AT, snapshotAt: null });
const failed = <T>(data: T | null): Read<T> => ({ state: "error", message: "HTTP 500", status: 500, data });

describe("what became of a project's tickets", () => {
  const tickets = (read: Read<FrontierRead | null> | undefined, kept?: ProjectRead) => projectRead("acme", ready(newer), read, kept).tickets;
  const unread: FrontierRead = { ...newerFrontier, view: null, problem: "the quota is spent" };

  it("is read for a project that has no frontier, and unread for a good answer without one", () => {
    expect(tickets(ready(null))).toEqual({ state: "read" });
    expect(tickets(ready(newerFrontier))).toEqual({ state: "read" });
    expect(tickets(ready(unread))).toEqual({ state: "failed", message: "the quota is spent" });
  });

  it("is loading or failed until the first answer, and stays read after it", () => {
    expect(tickets({ state: "loading" })).toEqual({ state: "loading" });
    expect(tickets(failed<FrontierRead | null>(null))).toEqual({ state: "failed", message: "HTTP 500" });
    const kept = held(older, olderFrontier);
    expect(tickets(failed<FrontierRead | null>(null), kept)).toEqual({ state: "read" });
    expect(tickets({ state: "loading" }, kept)).toEqual({ state: "read" });
    expect(tickets({ state: "loading" }, { ...kept, tickets: { state: "failed", message: "HTTP 500" } })).toEqual({ state: "failed", message: "HTTP 500" });
  });
});

describe("a project's read", () => {
  it("is loading while its first read is pending, or has not been asked for", () => {
    const loading = { id: "acme", outcome: { state: "loading" }, dashboard: null, frontier: null, tickets: { state: "loading" } };
    expect(projectRead("acme", { state: "loading" }, { state: "loading" }, nothing)).toEqual(loading);
    expect(projectRead("acme", undefined, undefined, nothing)).toEqual(loading);
  });

  it("is read once it answers, with the answer over what was kept", () => {
    const read = projectRead("acme", ready(newer), ready(newerFrontier), held(older, olderFrontier));
    expect(read).toEqual({ id: "acme", outcome: { state: "read" }, dashboard: newer, frontier: newerFrontier, tickets: { state: "read" } });
  });

  it("stays read through a rebind that starts loading again", () => {
    const kept = held(older, olderFrontier);
    expect(projectRead("acme", { state: "loading" }, { state: "loading" }, kept)).toEqual(kept);
    expect(projectRead("acme", undefined, undefined, kept)).toEqual(kept);
  });

  it("stays read after a failed poll, whether the error or the page kept the overview", () => {
    expect(projectRead("acme", failed(newer), undefined, held(older))).toMatchObject({
      outcome: { state: "read" },
      dashboard: newer,
    });
    expect(projectRead("acme", failed<DashboardOverview>(null), undefined, held(older))).toMatchObject({
      outcome: { state: "read" },
      dashboard: older,
    });
  });

  it("is failed with the reason when it never answered, and read once it recovers", () => {
    expect(projectRead("acme", failed<DashboardOverview>(null), undefined, nothing)).toEqual({
      id: "acme",
      outcome: { state: "failed", message: "HTTP 500" },
      dashboard: null,
      frontier: null,
      tickets: { state: "loading" },
    });
    expect(projectRead("acme", ready(newer), undefined, nothing).outcome).toEqual({ state: "read" });
  });

  it("keeps the reason through a rebind, until the new read settles", () => {
    const refused = projectRead("acme", failed<DashboardOverview>(null), undefined, nothing);
    expect(projectRead("acme", { state: "loading" }, undefined, refused)).toEqual(refused);
    expect(projectRead("acme", undefined, undefined, refused)).toEqual(refused);
    expect(projectRead("acme", ready(newer), undefined, refused).outcome).toEqual({ state: "read" });
  });

  it("does not take a frontier for an overview", () => {
    expect(projectRead("acme", failed<DashboardOverview>(null), ready(newerFrontier), nothing)).toMatchObject({
      outcome: { state: "failed" },
      frontier: newerFrontier,
    });
  });
});

describe("a project's frontier", () => {
  const kept = held(older, olderFrontier);
  const frontierOf = (read: Read<FrontierRead | null> | undefined) => projectRead("acme", ready(newer), read, kept).frontier;

  it("is replaced by an answer, a project with no frontier included", () => {
    expect(frontierOf(ready(newerFrontier))).toBe(newerFrontier);
    expect(frontierOf(ready(null))).toBeNull();
  });

  it("is replaced by the data a failed read carries", () => {
    expect(frontierOf(failed(newerFrontier))).toBe(newerFrontier);
  });

  it("is kept while a read has nothing to put in its place", () => {
    expect(frontierOf(undefined)).toBe(olderFrontier);
    expect(frontierOf({ state: "loading" })).toBe(olderFrontier);
    expect(frontierOf(failed<FrontierRead | null>(null))).toBe(olderFrontier);
  });
});

const withOutcome = (id: string, outcome: ReadOutcome): ProjectRead => ({
  id,
  outcome,
  dashboard: outcome.state === "read" ? newer : null,
  frontier: null,
});
const isRead = (id: string) => withOutcome(id, { state: "read" });
const isLoading = (id: string) => withOutcome(id, { state: "loading" });
const isFailed = (id: string, message = "HTTP 500") => withOutcome(id, { state: "failed", message });

describe("the banner's sentences", () => {
  it("says nothing when no read failed", () => {
    expect(floorNotes([], [])).toEqual([]);
    expect(floorNotes([isRead("acme"), isLoading("beta")], [])).toEqual([]);
  });

  it("names the projects drawn from an earlier read in one sentence", () => {
    const reads = [isRead("acme"), isRead("beta"), isRead("gamma")];
    expect(floorNotes(reads, ["acme"])).toEqual(["Not read: acme. Anything this page shows of it is from an earlier read."]);
    expect(floorNotes(reads, ["acme", "beta"])).toEqual([
      "Not read: acme, beta. Anything this page shows of them is from an earlier read.",
    ]);
  });

  it("gives each project that never answered its own line with the reason", () => {
    expect(floorNotes([isFailed("acme", "no such checkout"), isRead("beta"), isFailed("gamma")], ["acme", "gamma"])).toEqual([
      "acme could not be read: no such checkout",
      "gamma could not be read: HTTP 500",
    ]);
  });

  it("says the earlier reads first, and a project in both lists once", () => {
    expect(floorNotes([isFailed("acme"), isRead("beta")], ["acme", "beta"])).toEqual([
      "Not read: beta. Anything this page shows of it is from an earlier read.",
      "acme could not be read: HTTP 500",
    ]);
  });

  it("names a project whose frontier read alone failed", () => {
    const read = projectRead("acme", ready(newer), failed<FrontierRead | null>(null), nothing);
    expect(floorNotes([read], ["acme"])).toEqual(["Not read: acme. Anything this page shows of it is from an earlier read."]);
  });
});

describe("what an empty view says", () => {
  const words = { all: "None anywhere.", some: "None on the projects read." };

  it("speaks for every project only when every one was read", () => {
    expect(emptyFloorLine([], words)).toBe(words.all);
    expect(emptyFloorLine([isRead("acme"), isRead("beta")], words)).toBe(words.all);
  });

  it("speaks for some when the others are loading or failed", () => {
    expect(emptyFloorLine([isRead("acme"), isLoading("beta")], words)).toBe(words.some);
    expect(emptyFloorLine([isRead("acme"), isFailed("beta")], words)).toBe(words.some);
  });

  it("is still reading while any project may answer, and says so when none could", () => {
    expect(emptyFloorLine([isLoading("acme"), isFailed("beta")], words)).toBe("Reading every project…");
    expect(emptyFloorLine([isFailed("acme"), isFailed("beta")], words)).toBe("No project could be read.");
  });
});
