// @vitest-environment node
/**
 * The Ownership page's decisions on a phone. `.tsx` has no tests, so the
 * groups, the counters, the lines, the phrases and the loops a sheet offers are
 * pinned here.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { ClaimView, Ownership, OwnershipEntry } from "../contracts";
import { type FoldPage, firstFold, settleFold, turnFold } from "./fold-model";
import { setTrackerLinks } from "./issue-link";
import {
  claimTimes,
  contendingLoops,
  findTicket,
  holderPhrase,
  involvedLoops,
  noContestedLine,
  noTicketsLine,
  ownershipCounters,
  ownershipFoldMemory,
  ownershipGroups,
  sheetLoops,
  sourceLine,
  statusMeaning,
} from "./ownership-model";

const claim = (loop: string, fields: Partial<ClaimView> = {}): ClaimView => ({
  issue: 1,
  title: null,
  loop,
  status: "active",
  claimedAt: "2026-12-24T10:00:00Z",
  expiresAt: "2026-12-24T12:00:00Z",
  run: null,
  labeled: true,
  leased: true,
  ...fields,
});

/** An entry whose `loops` follow its claims, as the snapshot builds them. */
const entry = (issue: number, fields: Partial<OwnershipEntry> = {}): OwnershipEntry => ({
  issue,
  title: null,
  owner: null,
  status: "active",
  loops: (fields.claims ?? []).map((each) => each.loop),
  working: [],
  claims: [],
  ...fields,
});

const owned = (issue: number, owner: string): OwnershipEntry => entry(issue, { owner, claims: [claim(owner)] });

/** ada and nox clash; ivy's claim ran out and is listed first. */
const CLASH = entry(7, {
  status: "contested",
  claims: [claim("ivy", { status: "expired" }), claim("ada"), claim("nox", { status: "unknown" })],
});

/** A read of these tickets, with every source ok but the ones in `down`. */
const read = (issues: OwnershipEntry[], down: Partial<Ownership["sources"]> = {}): Ownership => ({
  issues,
  contested: [],
  sources: { leases: "ok", github: "ok", ...down },
});

afterEach(() => setTrackerLinks(null));

describe("ownershipGroups", () => {
  it("orders the groups by what needs the operator and keeps the order of the tickets", () => {
    const groups = ownershipGroups([
      owned(1, "bo"),
      entry(2, { status: "expired" }),
      entry(9, { status: "unknown", owner: "quin" }),
      entry(8, { status: "contested" }),
      entry(3, { status: "unknown", owner: "veri" }),
      entry(4, { status: "contested" }),
      entry(5, { status: "unknown", owner: "quin" }),
    ]);
    expect(groups.map(({ entries, ...group }) => ({ ...group, issues: entries.map((each) => each.issue) }))).toEqual([
      { status: "contested", title: "Contested", summary: "#8, #4", startsOpen: true, needs: ["8", "4"], issues: [8, 4] },
      { status: "unknown", title: "Unknown", summary: "quin, veri", startsOpen: true, issues: [9, 3, 5] },
      { status: "expired", title: "Expired", summary: "No owner", startsOpen: false, issues: [2] },
      { status: "active", title: "Active", summary: "bo", startsOpen: false, issues: [1] },
    ]);
  });

  it("leaves empty groups out", () => {
    expect(ownershipGroups([])).toEqual([]);
    expect(ownershipGroups([CLASH]).map((group) => group.status)).toEqual(["contested"]);
  });

  it("opens the active group only when it is alone, and the expired one never", () => {
    expect(ownershipGroups([owned(1, "bo")])[0]!.startsOpen).toBe(true);
    expect(ownershipGroups([entry(2, { status: "expired" })])[0]!.startsOpen).toBe(false);
  });

  it("names three distinct owners of the active group and counts the rest", () => {
    const summary = (owners: string[]) => ownershipGroups(owners.map((owner, index) => owned(index, owner)))[0]!.summary;
    expect(summary(["bo", "cleo", "bo", "dex", "eva", "fay", "gus", "hal"])).toBe("bo, cleo, dex +4");
    expect(summary(["bo", "cleo", "dex", "bo"])).toBe("bo, cleo, dex");
  });

  it("writes tickets the way the project's tracker does", () => {
    setTrackerLinks({ kind: "linear", prefix: "ACME-", link: null });
    expect(ownershipGroups([CLASH])[0]!.summary).toBe("ACME-7");
  });

  it("says so when an entry has no owner", () => {
    expect(ownershipGroups([entry(1)])[0]!.summary).toBe("owner unknown");
    expect(ownershipGroups([entry(1, { status: "unknown" })])[0]!.summary).toBe("owner unknown");
  });
});

describe("ownershipCounters", () => {
  const counters = (issues: OwnershipEntry[]) => ownershipCounters(ownershipGroups(issues));

  it("counts each group in the groups' order, and colours only a clash and a doubt", () => {
    const issues = [owned(1, "bo"), owned(2, "cleo"), entry(3, { status: "expired" }), entry(4, { status: "unknown" }), entry(5, { status: "unknown" }), CLASH];
    expect(counters(issues)).toStrictEqual([
      { id: "contested", count: 1, label: "contested", tone: "bad" },
      { id: "unknown", count: 2, label: "unknown", tone: "warn" },
      { id: "expired", count: 1, label: "expired" },
      { id: "active", count: 2, label: "active" },
    ]);
  });

  it("leaves out a group with no ticket", () => {
    expect(counters([owned(1, "bo"), CLASH]).map((counter) => counter.id)).toEqual(["contested", "active"]);
    expect(counters([])).toEqual([]);
  });
});

describe("the lines above the groups", () => {
  const DOWN: [string, Partial<Ownership["sources"]>, string][] = [
    ["GitHub", { github: "unavailable" }, "Could not read GitHub. Some claims show as unknown."],
    ["the claim records", { leases: "unavailable" }, "Could not read the claim records. Some claims show as unknown."],
    ["both", { github: "unavailable", leases: "unavailable" }, "Could not read GitHub or the claim records. Some claims show as unknown."],
  ];

  it.each(DOWN)("says that it could not read %s, and claims no calm", (_name, down, line) => {
    for (const issues of [[], [owned(1, "bo")], [CLASH]]) {
      expect(sourceLine(read(issues, down).sources)).toBe(line);
      expect(noContestedLine(read(issues, down))).toBeNull();
    }
    expect(noTicketsLine(read([], down))).toBe("No tickets to show. This may be incomplete.");
    expect(noTicketsLine(read([owned(1, "bo")], down))).toBeNull();
  });

  it("says that nothing is contested once everything was read", () => {
    expect(sourceLine(read([]).sources)).toBeNull();
    expect(noContestedLine(read([owned(1, "bo")]))).toBe("No contested tickets.");
    expect(noContestedLine(read([owned(1, "bo"), CLASH]))).toBeNull();
  });

  it("says only that there is no ticket when there is none", () => {
    expect(noTicketsLine(read([]))).toBe("No claimed or in-flight tickets.");
    expect(noContestedLine(read([]))).toBeNull();
    expect(noTicketsLine(read([CLASH]))).toBeNull();
  });
});

describe("the memory of the folds", () => {
  const contested = (...issues: number[]): FoldPage =>
    ownershipGroups(issues.map((issue) => entry(issue, { status: "contested" })))[0]!;

  it("keeps one for each status of each project", () => {
    expect(ownershipFoldMemory("acme", "contested")).toBe("acme-ownership-contested");
  });

  it("reopens a closed Contested for a new clash, and not for the same ones", () => {
    const closed = turnFold(firstFold(null, contested(7, 8)), false, contested(7, 8));
    expect(settleFold(closed, contested(8, 7)).open).toBe(false);
    expect(settleFold(closed, contested(7, 8, 9)).open).toBe(true);
    // The same on the way back to the page, from what the browser kept.
    expect(firstFold(closed, contested(7, 8)).open).toBe(false);
    expect(firstFold(closed, contested(9)).open).toBe(true);
  });

  it("lets no other group reopen by itself", () => {
    const others = ownershipGroups([owned(1, "bo"), entry(2, { status: "expired" }), entry(3, { status: "unknown" })]);
    expect(others.map((group) => group.needs)).toEqual([undefined, undefined, undefined]);
  });
});

describe("contendingLoops and involvedLoops", () => {
  it("does not let a lapsed claim contend, and puts its loop last", () => {
    expect(contendingLoops(CLASH)).toEqual(["ada", "nox"]);
    expect(involvedLoops(CLASH)).toEqual(["ada", "nox", "ivy"]);
  });

  it("counts a working loop with no claim, after the ones that have one", () => {
    const both = entry(1, { status: "contested", working: ["bo", "ada"], claims: [claim("ada")] });
    expect(contendingLoops(both)).toEqual(["ada", "bo"]);
    expect(involvedLoops(both)).toEqual(["ada", "bo"]);
  });

  it("counts a loop that still works on a ticket its claim lapsed on", () => {
    const lapsed = entry(1, { working: ["ivy"], claims: [claim("ivy", { status: "expired" }), claim("ada")] });
    expect(contendingLoops(lapsed)).toEqual(["ivy", "ada"]);
  });
});

describe("holderPhrase", () => {
  it("names the contending loops of a contested ticket, never the lapsed one", () => {
    expect(holderPhrase(CLASH)).toBe("ada and nox");
    expect(holderPhrase({ ...CLASH, working: ["bo"] })).toBe("ada, nox and 1 more");
    expect(holderPhrase({ ...CLASH, working: ["bo", "cleo"] })).toBe("ada, nox and 2 more");
  });

  it("tells a claim nobody confirms from no claim at all", () => {
    const unknown = (owner: string | null, claims: ClaimView[]) =>
      holderPhrase(entry(1, { status: "unknown", owner, claims }));
    expect(unknown("quin", [claim("quin", { status: "unknown" })])).toBe("quin, claim not confirmed");
    expect(unknown("quin", [claim("quin", { status: "expired" })])).toBe("quin, claim not confirmed");
    expect(unknown("veri", [])).toBe("veri, no claim found");
    expect(unknown("veri", [claim("ivy", { status: "expired" })])).toBe("veri, no claim found");
    expect(unknown(null, [])).toBe("owner unknown, no claim found");
    expect(unknown(null, [claim("ivy")])).toBe("owner unknown, claim not confirmed");
  });

  it("names the last loop that claimed an expired ticket", () => {
    const expired = (claims: ClaimView[]) =>
      holderPhrase(entry(1, { status: "expired", claims: claims.map((each) => ({ ...each, status: "expired" })) }));
    const undated = claim("nox", { claimedAt: null, expiresAt: null });
    const garbled = claim("bo", { claimedAt: "soon", expiresAt: "later" });
    const old = claim("ada", { claimedAt: "2026-12-20T10:00:00Z" });
    expect(expired([undated, garbled, old, claim("ivy")])).toBe("no owner, last claimed by ivy");
    expect(expired([claim("ivy"), old, undated])).toBe("no owner, last claimed by ivy");
    // No claim date: its expiry ranks it instead.
    expect(expired([old, claim("cleo", { claimedAt: null })])).toBe("no owner, last claimed by cleo");
    expect(expired([undated])).toBe("no owner, last claimed by nox");
    expect(expired([])).toBe("no owner");
  });

  it("says whether an active ticket's owner is on it now", () => {
    expect(holderPhrase({ ...owned(1, "bo"), working: ["bo"] })).toBe("bo, working on it");
    expect(holderPhrase(owned(1, "fay"))).toBe("fay, not working on it now");
    expect(holderPhrase(entry(1))).toBe("owner unknown, not working on it now");
  });
});

describe("sheetLoops", () => {
  it("pins the first two involved loops and links the rest", () => {
    expect(sheetLoops(CLASH, new Set(["ivy", "nox", "ada"]))).toEqual({ pinned: ["ada", "nox"], linked: ["ivy"] });
  });

  it("leaves out a loop the project does not list, and gives its button to the next", () => {
    expect(sheetLoops(CLASH, new Set(["ivy", "nox"]))).toEqual({ pinned: ["nox", "ivy"], linked: [] });
    expect(sheetLoops(CLASH, new Set())).toEqual({ pinned: [], linked: [] });
  });
});

describe("statusMeaning", () => {
  it("explains each status", () => {
    expect(statusMeaning("contested")).toBe(
      "More than one loop holds or works on this ticket. Open a loop to stop it.",
    );
    expect(statusMeaning("unknown")).toBe("One loop has this ticket, but no active claim confirms it.");
    expect(statusMeaning("expired")).toBe("Every claim has run out. No loop owns this ticket.");
    expect(statusMeaning("active")).toBe("One loop holds a claim that is still running.");
  });
});

describe("claimTimes", () => {
  const times = (fields: Partial<ClaimView>) => claimTimes(claim("ada", fields), (iso) => `at ${iso.slice(11, 16)}`);

  it("stamps both dates and says whether the end has passed", () => {
    expect(times({})).toEqual({ taken: "at 10:00", endLabel: "Expires", end: "at 12:00" });
    expect(times({ status: "expired" })).toEqual({ taken: "at 10:00", endLabel: "Expired", end: "at 12:00" });
  });

  it("does not show the expiry of an unknown claim", () => {
    expect(times({ status: "unknown" })).toEqual({ taken: "at 10:00", endLabel: "Expires", end: "unknown" });
  });

  it("says unknown for a missing date or one that is not a date", () => {
    const unknown = { taken: "unknown", endLabel: "Expires", end: "unknown" };
    expect(times({ claimedAt: null, expiresAt: null })).toEqual(unknown);
    expect(times({ claimedAt: "soon", expiresAt: "later" })).toEqual(unknown);
  });
});

describe("findTicket", () => {
  it("finds a ticket that changed group, and gives null for one that is gone", () => {
    expect(findTicket(read([owned(1, "bo"), CLASH]), "7")).toBe(CLASH);
    const settled = owned(7, "ada");
    expect(findTicket(read([owned(1, "bo"), settled]), "7")).toBe(settled);
    expect(findTicket(read([owned(1, "bo")]), "7")).toBeNull();
  });

  it("calls no ticket gone while a source could not be read", () => {
    for (const source of ["leases", "github"] as const) {
      expect(findTicket(read([], { [source]: "unavailable" }), "7")).toBeUndefined();
      expect(findTicket(read([CLASH], { [source]: "unavailable" }), "7")).toBe(CLASH);
    }
  });
});
