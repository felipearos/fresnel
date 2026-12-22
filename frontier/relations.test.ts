import { describe, expect, it } from "vitest";

import {
  childrenByParent,
  identityOf,
  readReferences,
  relationsOf,
  type ProjectIdentity,
  type RelatedIssue,
  type TicketRelations,
} from "./relations";

const github: ProjectIdentity = { kind: "github", repository: "Acme/Widgets" };
const unknown: ProjectIdentity = { kind: "github", repository: null };
const keyed: ProjectIdentity = { kind: "keyed", key: "ACME" };

const NOTHING: TicketRelations = { parent: null, blockers: [], foreignBlockers: [], dropped: [] };
const parentText = (text: string): string => `## Parent\n\n${text}\n`;
const blockedBy = (text: string): string => `## Blocked by\n\n${text}\n`;

type Row = [name: string, identity: ProjectIdentity, issue: Omit<RelatedIssue, "number">, expected: Partial<TicketRelations>];

describe("relationsOf", () => {
  it.each<Row>([
    ["neither text nor link", github, { body: "## What to build\n\nSee #7.\n" }, {}],
    ["no body at all", github, { body: null }, {}],
    ["the link alone", github, { body: null, parent: 4 }, { parent: 4 }],
    ["the text alone", github, { body: parentText("Spec: #3") }, { parent: 3 }],
    ["text and link that disagree: the text wins", github, { body: parentText("#3"), parent: 4 }, { parent: 3 }],
    ["the own slug in another letter case", github, { body: parentText("aCME/widgets#3") + blockedBy("- ACME/WIDGETS#5") }, { parent: 3, blockers: [5] }],
    [
      "another repository's parent: dropped, and the link is used",
      github,
      { body: parentText("example-org/other#3"), parent: 4 },
      { parent: 4, dropped: [{ heading: "Parent", reference: "example-org/other#3", reason: "not an issue of acme/widgets" }] },
    ],
    [
      "another repository's blocker: foreign, once in any letter case",
      github,
      { body: blockedBy("- #5\n- example-org/other#6\n- Example-Org/other#6") },
      { blockers: [5], foreignBlockers: [{ repo: "example-org/other", number: 6 }] },
    ],
    [
      "full issue URLs under Blocked by",
      github,
      { body: blockedBy("- https://github.com/acme/widgets/issues/5\n- https://github.com/example-org/other/issues/6") },
      { blockers: [5], foreignBlockers: [{ repo: "example-org/other", number: 6 }] },
    ],
    ["an opening None", github, { body: blockedBy("None. If #5 merges first, check it.") }, {}],
    ["a blocker after an opening None", github, { body: blockedBy("None.\n\n- #6") }, { blockers: [6] }],
    ["a slug while the repository is not known", unknown, { body: parentText("example-org/other#3") + blockedBy("- example-org/other#6") }, { parent: 3, blockers: [6] }],
    ["keyed: own keys, and #73 is a pull request", keyed, { body: parentText("ACME-3 (PR #73)") + blockedBy("- ACME-5\n- PR #73") }, { parent: 3, blockers: [5] }],
    ["keyed: a parent that is only #73 falls back to the link", keyed, { body: parentText("#73"), parent: 4 }, { parent: 4 }],
    ["keyed: text and link that disagree: the text wins", keyed, { body: parentText("ACME-3"), parent: 4 }, { parent: 3 }],
    ["keyed: an opening None", keyed, { body: blockedBy("None. See ACME-5 and OPS-6.") }, {}],
    ["keyed: a GitHub slug is no edge", keyed, { body: blockedBy("- example-org/other#6") }, {}],
    [
      "keyed: another key is dropped, Blocked by's before Parent's",
      keyed,
      { body: parentText("OPS-3") + blockedBy("- ACME-5\n- OPS-6"), parent: 4 },
      {
        parent: 4,
        blockers: [5],
        dropped: [
          { heading: "Blocked by", reference: "OPS-6", reason: "not a ticket of ACME" },
          { heading: "Parent", reference: "OPS-3", reason: "not a ticket of ACME" },
        ],
      },
    ],
  ])("%s", (_name, identity, issue, expected) => {
    expect(relationsOf({ number: 1, ...issue }, identity)).toEqual({ ...NOTHING, ...expected });
  });

  it("answers each identity for itself when two are asked in turn", () => {
    const issue = { number: 1, body: parentText("ACME-3, example-org/other#8") };
    const other: ProjectIdentity = { kind: "github", repository: "example-org/other" };
    const ask = (): (number | null)[] => [keyed, other, github].map((identity) => relationsOf(issue, identity).parent);
    expect(ask()).toEqual([3, 8, null]);
    expect(ask()).toEqual([3, 8, null]);
    // The drop is this body's own, not a once-per-process notice.
    expect(relationsOf(issue, github).dropped).toEqual(relationsOf(issue, github).dropped);
    expect(relationsOf(issue, github).dropped).toHaveLength(1);
  });
});

describe("readReferences", () => {
  it("matches a glossed heading only with prefix", () => {
    const plan = "## Out of scope — never pick\n\n- #5\n";
    expect(readReferences(plan, "Out of scope", github).refs).toEqual([]);
    expect(readReferences(plan, "Out of scope", github, { prefix: true }).refs).toEqual([5]);
  });
});

describe("childrenByParent", () => {
  it("groups by text or link, in input order, each child once", () => {
    const issues: RelatedIssue[] = [
      { number: 9, body: parentText("#1") },
      { number: 1, body: null },
      { number: 7, body: null, parent: 1 },
      { number: 9, body: parentText("#1") },
      { number: 8, body: parentText("#2"), parent: 1 },
    ];
    expect([...childrenByParent(issues, github)]).toEqual([
      [1, [9, 7]],
      [2, [8]],
    ]);
  });

  it("does not make an issue its own child", () => {
    const issues: RelatedIssue[] = [
      { number: 1, body: parentText("#1") },
      { number: 2, body: null, parent: 2 },
    ];
    expect(childrenByParent(issues, github).size).toBe(0);
  });
});

describe("identityOf", () => {
  const states = { claimed: "In Progress", done: "Done" };

  it("is the repository on GitHub", () => {
    expect(identityOf({ repo: "acme/widgets", tracker: { kind: "github" } })).toEqual({
      kind: "github",
      repository: "acme/widgets",
    });
  });

  it("is the key on a keyed tracker", () => {
    expect(
      identityOf({ repo: "acme/widgets", tracker: { kind: "linear", team: "ACME", workspace: "acme", scopeLabel: null, states } }),
    ).toEqual({ kind: "keyed", key: "ACME" });
    expect(
      identityOf({ repo: "acme/widgets", tracker: { kind: "jira", site: "acme.example.com", project: "OPS", scopeLabel: null, states } }),
    ).toEqual({ kind: "keyed", key: "OPS" });
  });
});
