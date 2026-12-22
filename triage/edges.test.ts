import { describe, expect, it } from "vitest";

import { deriveEdges, type EdgeFacts } from "./edges";
import type { SectionHeading, TriageOp, TriagePlan } from "./plan";

const plan = (...ops: TriageOp[]): TriagePlan => ({
  unit: 100,
  loop: "tessa",
  attempt: 1,
  outcome: "split",
  ops,
});

const section = (
  opId: string,
  body: string,
  over: { issue?: number; heading?: SectionHeading; mode?: "replace" | "append" } = {},
): TriageOp => ({ op: "set-section", opId, issue: 100, heading: "Blocked by", mode: "replace", body, ...over });

const child = (body: string): TriageOp => ({ op: "create-issue", opId: "n1", ref: "child-a", title: "t", body });

const blockedBy = (text: string): string => `## What to build\n\nthings\n\n## Blocked by\n\n${text}\n`;

/** #12 to #14 are open; #100 reads `body`. Any other number is closed or a PR. */
const facts = (body: string, done: string[] = []): EdgeFacts => ({
  identity: { kind: "github", repository: "acme/widgets" },
  bodies: new Map([
    [12, ""],
    [13, ""],
    [14, ""],
    [100, body],
  ]),
  done: new Set(done),
});

/** The edges as `target<-blocker`, which is all most rules are about. */
const edges = (of: TriagePlan, given: EdgeFacts): { links: string[]; removals: string[] } => {
  const { links, removals } = deriveEdges(of, given);
  return {
    links: links.map((op) => `${op.target}<-${op.blocker}`),
    removals: removals.map((op) => `${op.issue}<-${op.blocker}`),
  };
};

describe("deriveEdges on a created issue", () => {
  it("links the ref to each open issue its body names", () => {
    expect(deriveEdges(plan(child(blockedBy("- #12\n- #13"))), facts(""))).toEqual({
      removals: [],
      links: [
        { op: "link-blocker", opId: "n1.blocked-by.12", target: "child-a", blocker: 12 },
        { op: "link-blocker", opId: "n1.blocked-by.13", target: "child-a", blocker: 13 },
      ],
    });
  });

  it("links nothing for a closed issue or PR, for None, or for prose outside the section", () => {
    for (const body of [blockedBy("- #77"), blockedBy("None"), "## Parent\n\n#12\n"]) {
      expect(edges(plan(child(body)), facts(""))).toEqual({ links: [], removals: [] });
    }
  });

  it("links nothing for another repository's issue that shares a local number", () => {
    expect(edges(plan(child(blockedBy("- example-org/other#12\n- acme/widgets#13"))), facts(""))).toEqual({
      links: ["child-a<-13"],
      removals: [],
    });
  });

  it("reads `None. If #12 merges first` as no blocker", () => {
    expect(edges(plan(child(blockedBy("None. If #12 merges first, check it."))), facts(""))).toEqual({
      links: [],
      removals: [],
    });
  });
});

describe("deriveEdges on a rewritten section", () => {
  it("links what the section gains and removes what it loses", () => {
    expect(deriveEdges(plan(section("s1", "- #13")), facts(blockedBy("- #12")))).toEqual({
      removals: [{ op: "unlink-blocker", opId: "s1.unblocked-by.12", issue: 100, blocker: 12 }],
      links: [{ op: "link-blocker", opId: "s1.blocked-by.13", target: 100, blocker: 13 }],
    });
  });

  it("links a blocker the section keeps, whose native edge may never have been made", () => {
    expect(edges(plan(section("s1", "- #12")), facts(blockedBy("- #12")))).toEqual({
      links: ["100<-12"],
      removals: [],
    });
  });

  it("appends onto None, and onto blockers already there", () => {
    const append = plan(section("s1", "- #13", { mode: "append" }));
    expect(edges(append, facts(blockedBy("None")))).toEqual({ links: ["100<-13"], removals: [] });
    expect(edges(append, facts(blockedBy("- #12")))).toEqual({ links: ["100<-12", "100<-13"], removals: [] });
  });

  it("removes every edge when the section is cleared or set to None", () => {
    for (const text of ["", "None", "None. If #12 merges first, check it."]) {
      expect(edges(plan(section("s1", text)), facts(blockedBy("- #12\n- #13")))).toEqual({
        links: [],
        removals: ["100<-12", "100<-13"],
      });
    }
  });

  it("removes a closed former blocker but never links a closed one", () => {
    expect(edges(plan(section("s1", "- #78")), facts(blockedBy("- #77")))).toEqual({
      links: [],
      removals: ["100<-77"],
    });
  });

  it("makes no edge from a ticket to itself, either way", () => {
    expect(edges(plan(section("s1", "- #100\n- #12")), facts("")).links).toEqual(["100<-12"]);
    expect(edges(plan(section("s1", "None")), facts(blockedBy("- #100"))).removals).toEqual([]);
  });

  it("reads a CRLF census body", () => {
    const crlf = blockedBy("- #12\n- #13").replace(/\n/g, "\r\n");
    expect(edges(plan(section("s1", "- #13\n- #14")), facts(crlf))).toEqual({
      links: ["100<-13", "100<-14"],
      removals: ["100<-12"],
    });
  });

  it("derives once per ticket, from the last of two edits, under its id", () => {
    const { links, removals } = deriveEdges(
      plan(section("s1", "- #13"), section("s2", "- #14")),
      facts(blockedBy("- #12")),
    );
    expect(links.map((op) => op.opId)).toEqual(["s2.blocked-by.14"]);
    expect(removals.map((op) => op.opId)).toEqual(["s2.unblocked-by.12"]);
  });

  it("derives nothing for another heading, or for a ticket outside the census", () => {
    const given = facts(blockedBy("- #12"));
    expect(edges(plan(section("s1", "cli", { heading: "Staffing group" })), given)).toEqual({
      links: [],
      removals: [],
    });
    expect(edges(plan(section("s1", "- #12", { issue: 500 })), given)).toEqual({ links: [], removals: [] });
  });

  it("keeps tickets apart", () => {
    const given: EdgeFacts = { ...facts(blockedBy("- #12")), done: new Set(["s2"]) };
    expect(edges(plan(section("s1", "- #13"), section("s2", "- #14", { issue: 12 })), given)).toEqual({
      links: ["100<-13"],
      removals: ["100<-12"],
    });
  });
});

describe("deriveEdges on a rerun", () => {
  it("does not replay a done edit over a later human one", () => {
    // The plan wrote #13; a person has since made it #14.
    expect(edges(plan(section("s1", "- #13")), facts(blockedBy("- #14"), ["s1"]))).toEqual({
      links: ["100<-14"],
      removals: [],
    });
  });

  it("removes nothing when any of the ticket's section edits is done", () => {
    // After s1 the census shows #13, not the section the plan started from.
    expect(
      edges(plan(section("s1", "- #13"), section("s2", "- #14")), facts(blockedBy("- #13"), ["s1"])),
    ).toEqual({ links: ["100<-14"], removals: [] });
  });

  it("still removes when only an edit of another heading is done", () => {
    const of = plan(section("s0", "cli", { heading: "Staffing group" }), section("s1", "None"));
    expect(edges(of, facts(blockedBy("- #12"), ["s0"])).removals).toEqual(["100<-12"]);
  });
});

describe("deriveEdges beside an explicit add-blocker", () => {
  const explicit = (blocked: number | string, issue = 100): TriageOp => ({
    op: "add-blocker",
    opId: "b1",
    issue,
    blockedBy: blocked,
  });

  it("drops the link and the removal the plan names itself", () => {
    const given = facts(blockedBy("- #12"));
    expect(edges(plan(section("s1", "- #13"), explicit(13)), given)).toEqual({
      links: [],
      removals: ["100<-12"],
    });
    expect(edges(plan(section("s1", "- #13"), explicit(12)), given)).toEqual({
      links: ["100<-13"],
      removals: [],
    });
  });

  it("keeps them when the add-blocker is another ticket's, or names a ref", () => {
    const given = facts(blockedBy("- #12"));
    for (const other of [explicit(13, 14), explicit("child-a")]) {
      expect(edges(plan(child("b"), section("s1", "- #13"), other), given)).toEqual({
        links: ["100<-13"],
        removals: ["100<-12"],
      });
    }
  });
});
