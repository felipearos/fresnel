// @vitest-environment node
/** Which repository of a project a ticket is built in, on every path that can claim one (#918). */
import { afterEach, describe, expect, it, vi } from "vitest";

import { claimRace } from "../claims/claim-race";
import type { ClaimLease } from "../claims/claim-lease";
import { comesFirst } from "../claims/loop-turn";
import { censusOf, type IssueFixture } from "../test-support/census";
import type { Census } from "./census";
import {
  claimByNumber,
  claimLeaseIo,
  claimObstruction,
  frontierOf,
  frontierReport,
  loopClaimObstruction,
  placeOf,
  recoverOwnClaim,
  render,
  takeOne,
  takeOneCandidates,
  waitingOnOperator,
  type LiveIssue,
} from "./next-tasks";
import { claimedRouteOf, claimsHere, frontierRouteOf, parentsHere, repoRouteOf, routeObstruction, type RepoScope } from "./repo-route";

const API: RepoScope = {
  own: "api",
  home: "api",
  repos: [
    { key: "api", slug: "example-org/acme-api", label: "repo:api", ready: true },
    { key: "web", slug: "example-org/acme-web", label: "repo:web", ready: true },
    { key: "docs", slug: "example-org/acme-docs", label: "repo:docs", ready: false },
  ],
};
const WEB: RepoScope = { ...API, own: "web" };
const READY = "ready-for-agent";

const leaseOf = (claim: string, over: Partial<ClaimLease> = {}): ClaimLease => ({
  version: 1,
  issue: 5,
  owner: "acme",
  host: "host",
  worktree: "/work/acme",
  branch: null,
  logs: "",
  usageLedger: "",
  attempt: 1,
  history: [],
  loop: claim.replace(/-wip$/, ""),
  run: "run-1",
  claim,
  claimedAt: new Date(Date.now() - 60_000).toISOString(),
  heartbeatAt: new Date(Date.now() - 1_000).toISOString(),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  pid: null,
  ...over,
});

/** Every set of these labels: none, each alone, and each combination. */
const LABELS = ["repo:api", "repo:web", "repo:docs", "repo:old", "bug", "Repo:API"];
const LABEL_SETS = Array.from({ length: 2 ** LABELS.length }, (_, mask) => LABELS.filter((_label, bit) => mask & (1 << bit)));
/** The rule in a few words, written apart from the code it checks. */
const builtIn = (labels: readonly string[]): string | null => {
  const named = new Set(labels.map((label) => label.toLowerCase()).filter((label) => label.startsWith("repo:")));
  return named.size === 1 && !named.has("repo:docs") && !named.has("repo:old") ? [...named][0]!.slice("repo:".length) : null;
};

const live = (labels: readonly string[], scope: RepoScope | null, over: Partial<LiveIssue> = {}): LiveIssue => ({
  assignees: [],
  labels: labels.map((name) => ({ name })),
  closedByPullRequestsReferences: [],
  state: "open",
  ...(scope === null ? {} : { route: repoRouteOf(labels, scope) }),
  ...over,
});
const offered = (census: Census): number[] => takeOneCandidates(frontierOf(census).frontier).map((ticket) => ticket.number);
const seen = (issues: readonly IssueFixture[], scope: RepoScope | null) => frontierOf(censusOf(issues, { repos: scope }));

afterEach(() => vi.restoreAllMocks());

describe("the rule", () => {
  it("sends a ticket with exactly one of the project's repository labels to that repository", () => {
    expect(repoRouteOf([READY, "repo:api"], API)).toEqual({ kind: "here", repo: "api" });
    expect(repoRouteOf([READY, "repo:web"], API)).toEqual({ kind: "elsewhere", repo: "web" });
    expect(repoRouteOf([READY, "repo:web"], WEB)).toEqual({ kind: "here", repo: "web" });
  });

  it.each([
    [[READY], "no repository label: add repo:api or repo:web or repo:docs"],
    [["repo:api", "repo:web"], "more than one repository label: repo:api and repo:web"],
    [["repo:old"], "repo:old is not a repository of this project"],
    [["repo:api", "repo:old"], "repo:old is not a repository of this project"],
    [["repo:docs"], "repository docs is not set up on this host"],
  ])("does not guess for %j", (labels, why) => {
    for (const scope of [API, WEB]) expect(repoRouteOf(labels, scope)).toEqual({ kind: "unclear", why });
  });

  it("asks nothing of a project with one repository, whatever the labels", () => {
    for (const labels of LABEL_SETS) {
      expect(repoRouteOf(labels, null)).toEqual({ kind: "here", repo: null });
      expect(claimedRouteOf(new Set(labels), null, leaseOf("ralph-wip", { repo: "web" }))).toEqual({ kind: "here", repo: null });
    }
  });

  it("agrees with its own words for every set of labels, and never sends one to two repositories", () => {
    for (const labels of LABEL_SETS) {
      const here = [API, WEB].filter((scope) => repoRouteOf(labels, scope).kind === "here").map((scope) => scope.own);
      expect(here, labels.join(",")).toEqual(builtIn(labels) === null ? [] : [builtIn(labels)]);
    }
  });

  it("lets the claim decide once there is one, and the labels again when it lapsed", () => {
    const labels = new Set(["repo:web", "ralph-wip"]);
    const held = leaseOf("ralph-wip", { repo: "api" });
    expect(claimedRouteOf(labels, API, held)).toEqual({ kind: "here", repo: "api" });
    // From before there was a second repository: the home one's.
    expect(claimedRouteOf(labels, API, leaseOf("ralph-wip"))).toEqual({ kind: "here", repo: "api" });
    // A lease whose claim is no longer on the ticket holds nothing.
    expect(claimedRouteOf(new Set(["repo:web"]), API, held)).toEqual({ kind: "elsewhere", repo: "web" });
    expect(frontierRouteOf(labels, API, held, Date.now())).toEqual({ kind: "here", repo: "api" });
    const lapsed = { ...held, expiresAt: new Date(Date.now() - 1).toISOString() };
    expect(frontierRouteOf(labels, API, lapsed, Date.now())).toEqual({ kind: "elsewhere", repo: "web" });
  });
});

describe("a ticket with no clear repository is never claimed", () => {
  const io = (labels: readonly string[], scope: RepoScope, claim = vi.fn(async () => {})) => ({
    readLive: async () => live(labels, scope),
    isOpenPr: async () => false,
    claim,
  });

  it("by any path, for every set of labels, in either repository", async () => {
    for (const labels of LABEL_SETS) {
      for (const scope of [API, WEB]) {
        const mine = builtIn(labels) === scope.own;
        const said = `${scope.own}: ${labels.join(",")}`;
        const issue = { number: 5, labels: [READY, ...labels] };
        // Offered by the frontier.
        expect(offered(censusOf([issue], { repos: scope })), said).toEqual(mine ? [5] : []);
        // `--take-one`, even from a list that still offers it.
        const { frontier } = seen([{ number: 5, labels: [READY] }], null);
        const units = takeOneCandidates(frontier).map((ticket) => ({ bucket: "ready" as const, tickets: [ticket] }));
        const take = io([READY, ...labels], scope);
        expect((await takeOne(units as Parameters<typeof takeOne>[0], take)).ticket?.number ?? null, said).toBe(mine ? 5 : null);
        expect(take.claim.mock.calls.length, said).toBe(mine ? 1 : 0);
        // By number, and the check a person's claim makes.
        const byNumber = io([READY, ...labels], scope);
        expect((await claimByNumber(5, "ralph-wip", byNumber)).claimed, said).toBe(mine);
        expect(byNumber.claim.mock.calls.length, said).toBe(mine ? 1 : 0);
        expect((await claimObstruction(live(labels, scope))) === null, said).toBe(mine);
        // Taking up a claim that has lost its lease.
        const takeLease = vi.fn();
        const recovered = await recoverOwnClaim(5, "ralph-wip", {
          readLive: async () => live(["ralph-wip", ...labels], scope),
          leaseOf: () => undefined,
          identity: { run: "run-2", loop: "ralph" },
          takeLease,
          repos: scope,
        });
        expect(recovered.recovered, said).toBe(mine);
        expect(takeLease.mock.calls.length, said).toBe(mine ? 1 : 0);
        // Closing a spec the plan lists.
        expect(parentsHere([5], [issue], scope), said).toEqual(mine ? [5] : []);
      }
    }
  });

  it("nor when its label goes away between the offer and the claim", async () => {
    const { frontier } = seen([{ number: 5, labels: [READY, "repo:api"] }], API);
    const [ticket] = takeOneCandidates(frontier);
    expect(ticket?.number).toBe(5);
    const claim = vi.fn(async () => {});
    const outcome = await takeOne([{ bucket: "ready", tickets: [ticket!] }] as Parameters<typeof takeOne>[0], io([READY], API, claim));
    expect(outcome.claimed).toBe(false);
    expect(outcome.obstructed).toEqual([expect.objectContaining({ reason: expect.stringContaining("no repository label") })]);
    expect(claim).not.toHaveBeenCalled();
  });

  it("nor over an expired lease, whichever repository took it", () => {
    const expired = claimLeaseIo({ path: "/nonexistent/leases.json", identity: { run: "r", loop: "ralph" } });
    expect(expired.canReclaimExpired(5, live(["ralph-wip", "repo:web"], API))).toBe(false);
    expect(expired.canReclaimExpired(5, live(["ralph-wip"], API))).toBe(false);
  });

  it("nor while a pull request for it is open in another repository, though the label moved", async () => {
    const moved = live([READY, "repo:api"], API, { siblingPullRequests: ["example-org/acme-web#12"] });
    expect(await loopClaimObstruction(moved, async () => false)).toBe("open PR example-org/acme-web#12");
    expect(await claimObstruction(moved, async () => false)).toBe("open PR example-org/acme-web#12");
  });

  it("but the triager may sort one, since it builds nothing", async () => {
    expect(await loopClaimObstruction(live(["needs-triage"], API), undefined, { anyRepo: true })).toBeNull();
    expect(await loopClaimObstruction(live(["needs-triage"], API))).toContain("no repository label");
  });

  it("and the gate reads a label moved after its poll as a lost race, not a disagreement", async () => {
    const verdict = await claimRace(5, "ralph", {
      readLive: async () => live([READY, "repo:web"], API),
      readPullRequest: async () => ({ open: false }) as never,
      lease: () => undefined,
      nowMs: Date.now(),
    });
    expect(verdict).toMatchObject({ outcome: "lost", holder: "its repository label" });
  });
});

describe("the frontier of one repository", () => {
  const CENSUS = { closed: [], identity: { kind: "github" as const, repository: null } };
  const issues: IssueFixture[] = [
    { number: 1, labels: ["spec", READY] },
    { number: 2, labels: [READY, "repo:api"], body: "## Parent\n\n#1\n" },
    { number: 3, labels: [READY, "repo:web"], body: "## Parent\n\n#1\n\n## Blocked by\n\n- #2\n" },
    { number: 4, labels: [READY] },
    { number: 5, labels: [READY, "repo:api", "repo:web"] },
    { number: 6, labels: [READY, "repo:old"] },
    { number: 7, labels: [READY, "repo:docs"] },
  ];

  it("offers a web ticket only once the api ticket that blocks it is closed", () => {
    expect(offered(censusOf(issues, { repos: API }))).toEqual([2]);
    const before = seen(issues, WEB);
    expect(takeOneCandidates(before.frontier)).toEqual([]);
    expect(before.frontier.blocked.map((ticket) => ticket.number)).toEqual([3]);
    const closed = issues.map((issue) => (issue.number === 2 ? { ...issue, state: "closed" as const } : issue));
    expect(offered(censusOf(closed, { repos: WEB }))).toEqual([3]);
  });

  it("tells the loop's supervisors where a ticket comes, in the very order one repository is offered (#920)", () => {
    const mixed: IssueFixture[] = [
      { number: 1, state: "closed" },
      { number: 10, labels: [READY] },
      { number: 11, labels: [READY] },
      { number: 12, labels: [READY], blockers: [1] },
      { number: 13, labels: [READY, "priority:urgent"] },
      { number: 14, labels: [READY] },
      { number: 15, labels: [READY], blockers: [14] },
      { number: 16, labels: [READY, "priority:urgent"], blockers: [1] },
      { number: 17, labels: [READY], blockers: [1] },
      { number: 18, labels: [READY], blockers: [17] },
    ];
    const placed = (scope: RepoScope | null, issues: readonly IssueFixture[]) => {
      const { frontier } = seen(issues, scope);
      return takeOneCandidates(frontier).map((ticket) => ({ number: ticket.number, place: placeOf(ticket, frontier.dependents) }));
    };
    const order = [16, 13, 17, 12, 14, 10, 11];
    expect(placed(null, mixed).map((ticket) => ticket.number)).toEqual(order);
    // Split over two repositories, their places put them back in that order.
    const split = mixed.map((issue) => ({ ...issue, labels: [...(issue.labels ?? []), issue.number % 2 === 0 ? "repo:api" : "repo:web"] }));
    const both = [...placed(API, split), ...placed(WEB, split)];
    expect(both.sort((a, b) => (comesFirst(a.place, b.place) ? -1 : 1)).map((ticket) => ticket.number)).toEqual(order);
    const { tickets, frontier } = seen(mixed, null);
    expect(comesFirst(placeOf(tickets.get(11)!, frontier.dependents), placeOf(tickets.get(10)!, frontier.dependents, true))).toBe(true);
  });

  it("reports each unclear ticket with its reason, and never the spec", () => {
    const ownership = { held: new Set<number>(), triager: true };
    const { tickets, frontier } = seen(issues, API);
    expect(frontier.unrouted.map((ticket) => ticket.number)).toEqual([4, 5, 6, 7]);
    const report = frontierReport(tickets, frontier, CENSUS, new Map(), [], "acme", ownership);
    expect(report.human.map(({ number, reason, detail }) => [number, reason, detail])).toEqual([
      [4, "no-repository", "no repository label: add repo:api or repo:web or repo:docs"],
      [5, "no-repository", "more than one repository label: repo:api and repo:web"],
      [6, "no-repository", "repo:old is not a repository of this project"],
      [7, "no-repository", "repository docs is not set up on this host"],
    ]);
    expect(waitingOnOperator(tickets, frontier, ownership)["no-repository"]).toBe(4);
    expect(render(tickets, frontier)).toContain("NO CLEAR REPOSITORY");
  });

  it("is the same as ever in a project of one repository, repository labels or not", () => {
    const plain = seen(issues, null);
    expect(plain.frontier.unrouted).toEqual([]);
    expect(takeOneCandidates(plain.frontier).map((ticket) => ticket.number)).toEqual([2, 4, 5, 6, 7]);
    const ownership = { held: new Set<number>(), triager: true };
    const report = frontierReport(plain.tickets, plain.frontier, CENSUS, new Map(), [], "acme", ownership);
    expect(report.human).toEqual([]);
    expect(JSON.stringify(report)).not.toMatch(/"repo"|no-repository/);
    expect(waitingOnOperator(plain.tickets, plain.frontier, ownership)).not.toHaveProperty("no-repository");
    expect(render(plain.tickets, plain.frontier)).not.toContain("REPOSITORY");
  });
});

describe("a loop's unfinished claims", () => {
  const say = vi.fn();
  const io = (leases: Record<string, ClaimLease>, labels: Record<number, string[]> = {}) => ({
    leases: () => leases,
    labelsOf: vi.fn(async (number: number) => labels[number] ?? []),
    say,
  });
  const claims = [{ number: 1 }, { number: 2 }, { number: 3 }, { number: 4 }];

  it("are resumed only in the repository they were made in", async () => {
    const leases = { 1: leaseOf("ralph-wip", { repo: "api" }), 2: leaseOf("ralph-wip", { repo: "web" }) };
    const labels = { 3: ["ralph-wip", "repo:web"], 4: ["ralph-wip"] };
    const [api, web] = [io(leases, labels), io(leases, labels)];
    expect(await claimsHere(claims, "ralph-wip", API, api)).toEqual([{ number: 1 }]);
    expect(await claimsHere(claims, "ralph-wip", WEB, web)).toEqual([{ number: 2 }, { number: 3 }]);
    // One nobody can place is resumed by neither, and said out loud.
    expect(say.mock.calls.flat().join("\n")).toContain("#4 carries ralph-wip, and nothing says which repository");
    // A claim with its lease costs the tracker nothing.
    expect(api.labelsOf.mock.calls.flat()).toEqual([3, 4]);
  });

  it("are all of them in a project of one repository, with no lease or label read", async () => {
    const single = io({});
    const leases = vi.spyOn(single, "leases");
    expect(await claimsHere(claims, "ralph-wip", null, single)).toEqual(claims);
    expect(leases).not.toHaveBeenCalled();
    expect(single.labelsOf).not.toHaveBeenCalled();
  });

  it("stay with their repository when recovered after the label moved", async () => {
    const recover = (scope: RepoScope) =>
      recoverOwnClaim(5, "ralph-wip", {
        readLive: async () => live(["ralph-wip", "repo:web"], scope),
        leaseOf: () => leaseOf("ralph-wip", { repo: "api" }),
        identity: { run: "run-2", loop: "ralph" },
        takeLease: () => {},
        repos: scope,
      });
    expect((await recover(API)).recovered).toBe(true);
    expect(await recover(WEB)).toMatchObject({ recovered: false, refusal: "built in repository api" });
  });
});

it("says why in one clause, and nothing when the ticket is built here", () => {
  expect(routeObstruction(undefined)).toBeNull();
  expect(routeObstruction({ kind: "here", repo: "api" })).toBeNull();
  expect(routeObstruction({ kind: "elsewhere", repo: "web" })).toBe("built in repository web");
});
