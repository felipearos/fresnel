/** #1073: the medic's one list query, and its answer read into the shape `gh pr list` gives. */
import { describe, expect, it } from "vitest";

import { checksOf, headAgeMinutes, medicPushes } from "./gate";
import { PR_COMMITS, PR_LIST_LIMIT, answerErrors, openPrsArgs, parseOpenPrs, type OperatorPr } from "./open-prs";

const HEAD = "a".repeat(40);
const T0 = Date.parse("2026-12-24T12:00:00Z");
const AT = "2026-12-24T11:00:00Z";
const DONE = "2026-12-24T11:05:00Z";

const commit = (oid: string, committedDate: string, messageHeadline: string, messageBody: string) => ({
  oid,
  committedDate,
  messageHeadline,
  messageBody,
});
const COMMITS = [
  commit("1".repeat(40), "2026-12-24T10:00:00Z", "older medic work", "Pr-Medic: medi"),
  commit("2".repeat(40), "2026-12-24T10:30:00Z", "operator work", ""),
  commit("3".repeat(40), "2026-12-24T10:45:00Z", "fix the test", "why\n\nPr-Medic: medi"),
  commit(HEAD, AT, "fix the lint", "Pr-Medic: mede"),
];

const node = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  number: 12,
  isDraft: false,
  headRefName: "acme/thing",
  headRefOid: HEAD,
  mergeStateStatus: "BLOCKED",
  labels: { nodes: [{ name: "bug" }, { name: "medi-wip" }] },
  commits: { nodes: COMMITS.map((one) => ({ commit: one })) },
  head: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            contexts: {
              nodes: [
                { __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE", startedAt: AT, completedAt: DONE, detailsUrl: "https://ci.example/1" },
                { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: null, startedAt: AT, completedAt: null, detailsUrl: "https://ci.example/2" },
                { __typename: "StatusContext", context: "ci/example", state: "SUCCESS", targetUrl: "https://ci.example/3", createdAt: AT },
              ],
            },
          },
        },
      },
    ],
  },
  ...over,
});
const BARE = node({
  number: 11,
  isDraft: true,
  labels: { nodes: [] },
  commits: { nodes: [{ commit: COMMITS[3] }] },
  head: { nodes: [{ commit: { statusCheckRollup: null } }] },
});

const answer = (...nodes: unknown[]): string => JSON.stringify({ data: { repository: { pullRequests: { nodes } } } });

/** What `gh pr list --json` says of the same two pull requests. */
const LISTED: OperatorPr[] = [
  {
    number: 12,
    isDraft: false,
    headRefName: "acme/thing",
    headRefOid: HEAD,
    mergeStateStatus: "BLOCKED",
    labels: [{ name: "bug" }, { name: "medi-wip" }],
    statusCheckRollup: [
      { __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE", startedAt: AT, completedAt: DONE, detailsUrl: "https://ci.example/1" },
      { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: "", startedAt: AT, completedAt: null, detailsUrl: "https://ci.example/2" },
      { __typename: "StatusContext", context: "ci/example", state: "SUCCESS", targetUrl: "https://ci.example/3", startedAt: AT },
    ],
    commits: COMMITS,
  },
  {
    number: 11,
    isDraft: true,
    headRefName: "acme/thing",
    headRefOid: HEAD,
    mergeStateStatus: "BLOCKED",
    labels: [],
    statusCheckRollup: [],
    commits: [COMMITS[3]!],
  },
];

describe("openPrsArgs", () => {
  it("asks for the newest open pull requests of the checkout's repository, on one line", () => {
    const args = openPrsArgs();
    expect(args.slice(0, 3)).toEqual(["api", "graphql", "-f"]);
    expect(args.slice(4)).toEqual(["-F", "owner={owner}", "-F", "name={repo}"]);
    const query = args[3]!;
    expect(query).toContain(`pullRequests(first: ${PR_LIST_LIMIT}, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC})`);
    expect(query).toContain(`commits(last: ${PR_COMMITS})`);
    expect(query).not.toMatch(/\n|authors/);
    expect(query.split("{").length).toBe(query.split("}").length);
  });
});

describe("parseOpenPrs", () => {
  it("gives the shape `gh pr list` gives", () => {
    expect(parseOpenPrs(answer(node(), BARE))).toEqual(LISTED);
    expect(parseOpenPrs(answer())).toEqual([]);
  });

  it("reads the same checks, medic pushes and head age as from `gh pr list`", () => {
    const [read, bare] = parseOpenPrs(answer(node(), BARE))!;
    const required = ["unit", "lint", "ci/example", "absent"];
    expect(checksOf(read!, required)).toEqual(checksOf(LISTED[0]!, required));
    expect(checksOf(read!, required)).toEqual({ red: ["unit"], pending: ["lint", "absent"], cancelled: [] });
    expect(checksOf(bare!, required)).toEqual(checksOf(LISTED[1]!, required));
    expect([medicPushes(read!), medicPushes(LISTED[0]!)]).toEqual([2, 2]);
    expect([headAgeMinutes(read!, T0), headAgeMinutes(LISTED[0]!, T0)]).toEqual([60, 60]);
  });

  it("reads missing commits, labels and checks as none", () => {
    for (const missing of [undefined, null, { nodes: null }, { nodes: [null] }]) {
      const read = parseOpenPrs(answer(node({ labels: missing, commits: missing, head: missing })));
      expect(read).toMatchObject([{ number: 12, labels: [], commits: [], statusCheckRollup: [] }]);
    }
  });

  it.each([
    ["bad JSON", "{"],
    ["nothing", ""],
    ["null", "null"],
    ["a bare list", "[]"],
    ["null data", JSON.stringify({ data: null })],
    ["a null repository", JSON.stringify({ data: { repository: null } })],
    ["no nodes", JSON.stringify({ data: { repository: { pullRequests: {} } } })],
    ["errors only", JSON.stringify({ errors: [{ message: "no" }] })],
    ["a list beside errors", JSON.stringify({ ...JSON.parse(answer(node())), errors: [{ message: "no" }] })],
    ["a null pull request", answer(node(), null)],
    ["a pull request that is text", answer(node(), "12")],
    ["a number that is text", answer(node(), node({ number: "12" }))],
    ["a number that is no integer", answer(node(), node({ number: 1.5 }))],
    ["no branch", answer(node(), node({ headRefName: null }))],
    ["no head", answer(node(), node({ headRefOid: undefined }))],
    ["no draft state", answer(node(), node({ isDraft: "false" }))],
  ])("refuses the whole answer: %s", (_, raw) => {
    expect(parseOpenPrs(raw)).toBeNull();
  });
});

describe("answerErrors", () => {
  it("joins the messages, and is null when there are none", () => {
    expect(answerErrors(JSON.stringify({ errors: [{ message: "one" }, null, { message: "two" }] }))).toBe("one; two");
    for (const raw of ["", "{", "null", "[]", answer(), JSON.stringify({ errors: [] }), JSON.stringify({ errors: [{}] })]) {
      expect(answerErrors(raw)).toBeNull();
    }
  });
});
