/**
 * The demo's full reads against the showcase's own backlog: the panel a
 * visitor opens must say what the row they pressed says, and a patch must be
 * one git could have written, or the Code tab draws threads on the wrong line.
 */
import { describe, expect, it } from "vitest";
import { pullState } from "../adapter";
import type { PullDetailView, PullDiffView, TicketDetailView } from "../contracts";
import { FOLD_CHARS, parseDiff, tallyChecks, threadSlot, threadsByLine, visibleText } from "../ui/pull-detail-model";
import { demoPull, demoPullDiff, demoTicket } from "./full-reads";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";
import { createDemoRouter } from "./router";
import { SHOWCASE_ROSTER, showcaseFacts } from "./showcase";

const NOW = Date.UTC(2027, 0, 15, 12, 0, 0);
const MINUTE = 60_000;
const facts = showcaseFacts(NOW);
const read = facts.snapshot.frontier!;
const frontier = read.view!;
const REPO_URL = `https://github.com/example-org/${SHOWCASE_ID}`;
const context: DemoPageContext = { id: SHOWCASE_ID, path: facts.project.path, repo: `example-org/${SHOWCASE_ID}`, baseBranch: "main", tracker: facts.snapshot.tracker!, roster: SHOWCASE_ROSTER, nowMs: NOW };

const TICKETS = [4102, 4094, 4099];
const OPEN_PULLS = [7102, 7103, 7107];
const PULLS = [...OPEN_PULLS, 7099];

const pull = (number: number): PullDetailView => demoPull(context, number)!;
const patch = (number: number) => parseDiff(demoPullDiff(context, number)!.diff);
const minutesAgo = (stamp: string | null): number => (NOW - Date.parse(stamp!)) / MINUTE;
const ascending = (stamps: (string | null)[]): void => {
  const times = stamps.map((stamp) => Date.parse(stamp!));
  expect(times.every(Number.isFinite)).toBe(true);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(Math.max(...times)).toBeLessThanOrEqual(NOW);
};

describe("a ticket in full", () => {
  it.each(TICKETS)("#%i agrees with the backlog", (number) => {
    const ticket = demoTicket(context, number)!;
    const node = frontier.tree.flatMap((group) => group.roots).find((entry) => entry.number === number)!;
    expect(ticket).toMatchObject({ number, ref: `#${number}`, title: node.title, state: node.state === "done" ? "closed" : "open", url: `${REPO_URL}/issues/${number}` });
    const status = read.prs!.find((entry) => entry.issue === number)!;
    expect(ticket.pullRequests).toEqual([`${REPO_URL}/pull/${status.pr}`]);
    expect(ticket.closedAt).toBe(status.mergedAt);
    expect(ticket.closedAs).toBe(status.mergedAt === null ? null : "completed");
    // The labels a row names: its loop's claim, or the block a loop left on it.
    const claim = frontier.inFlight.find((entry) => entry.number === number)?.claim;
    const stuck = frontier.stuck.find((entry) => entry.number === number)?.label;
    expect(ticket.labels.filter((label) => /-(wip|blocked)$/.test(label))).toEqual([claim ?? stuck].filter((label) => label !== undefined));
  });

  it.each(TICKETS)("#%i has a body that folds, labels, and one comment that shows nothing", (number) => {
    const ticket = demoTicket(context, number)!;
    expect(ticket.body.length).toBeGreaterThan(FOLD_CHARS);
    for (const heading of ["## Parent", "## What to build", "## Acceptance criteria"]) expect(ticket.body).toContain(heading);
    expect(ticket.body).toMatch(/^- /m);
    expect(ticket.body).toMatch(/`[^`]+`/);
    expect(ticket.labels.length).toBeGreaterThan(0);
    expect(ticket.comments.length).toBeGreaterThanOrEqual(3);
    expect(ticket.comments.filter((comment) => visibleText(comment.body) === "").map((comment) => comment.body)).toEqual([expect.stringMatching(/^<!-- ralph:/)]);
    ascending(ticket.comments.map((comment) => comment.at));
    ascending(ticket.labelEvents!.map((event) => event.at));
  });

  it("#4094 waits on a person applying its migration", () => {
    const ticket = demoTicket(context, 4094)!;
    expect(ticket.labels).toEqual(expect.arrayContaining(["needs-migration", "hal-blocked"]));
    expect(ticket.body).toContain(frontier.stuckReasons.find((reason) => reason.number === 4094)!.migration!);
  });
});

describe("a pull request in full", () => {
  it.each(OPEN_PULLS)("#%i agrees with its row in the backlog", (number) => {
    const row = read.pulls!.find((entry) => entry.number === number && entry.repo === undefined)!;
    const { title, state, draft, head, review, additions, deletions, closes, updatedAt, author } = row;
    expect(pull(number)).toMatchObject({ number, title, state, draft, head, review, additions, deletions, closes, updatedAt, author: { login: author }, status: "open", mergedAt: null, closedAt: null });
    expect(pull(number).labels.map((label) => label.name)).toEqual(read.prs!.find((entry) => entry.pr === number && entry.repo === undefined)!.labels);
  });

  it("#7099 agrees with what the backlog remembers of a merged one", () => {
    const status = read.prs!.find((entry) => entry.pr === 7099)!;
    const detail = pull(7099);
    const title = frontier.tree.flatMap((group) => group.roots).find((node) => node.number === 4099)!.title;
    expect(detail).toMatchObject({ title, status: "merged", state: status.state, draft: status.draft, closes: [status.issue], mergedAt: status.mergedAt, closedAt: status.mergedAt, updatedAt: status.mergedAt });
    expect(detail.head).toMatch(/^ada\/4099-/);
    expect(detail.timeline!.find((event) => event.kind === "merged")!.at).toBe(status.mergedAt);
  });

  it.each(PULLS)("#%i has checks that add up to its state, each with a link", (number) => {
    const { checks, state } = pull(number);
    const rollup = checks.map(({ name, result }) => ({ name, status: result === "pending" ? "IN_PROGRESS" : "COMPLETED", conclusion: { pass: "SUCCESS", fail: "FAILURE", pending: null, skipped: "SKIPPED", neutral: "NEUTRAL" }[result] }));
    // A merged one's checks are read as green: GitHub says merged, whatever they said.
    expect(pullState(rollup)).toBe(state === "merged" ? "green" : state);
    for (const check of checks) {
      expect(check.url).toMatch(new RegExp(`^${REPO_URL}/`));
      expect(check.completedAt === null).toBe(check.result === "pending");
      ascending([check.startedAt, check.completedAt ?? new Date(NOW).toISOString()]);
    }
  });

  it.each(PULLS)("#%i has a patch git could have written, of the size it says", (number) => {
    const { files, additions, deletions, changedFiles } = pull(number);
    const parsed = patch(number);
    expect(parsed.map(({ path, additions, deletions }) => ({ path, additions, deletions }))).toEqual(files);
    expect(files).toHaveLength(changedFiles);
    expect(files.reduce((sum, file) => sum + file.additions, 0)).toBe(additions);
    expect(files.reduce((sum, file) => sum + file.deletions, 0)).toBe(deletions);
    for (const file of parsed) {
      let grown = 0;
      let last = 0;
      for (const { header, lines } of file.hunks) {
        const [oldStart, oldCount, newStart, newCount] = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/.exec(header)!.slice(1).map(Number) as [number, number, number, number];
        expect(lines.filter((line) => line.kind !== "add"), `${file.path} ${header}`).toHaveLength(oldCount);
        expect(lines.filter((line) => line.kind !== "del"), `${file.path} ${header}`).toHaveLength(newCount);
        // Hunks stand in order, and each new one is moved by what the ones before it added.
        expect(oldStart).toBeGreaterThanOrEqual(last);
        if (file.status === "modified") expect(newStart - oldStart).toBe(grown);
        grown += newCount - oldCount;
        last = oldStart + oldCount;
      }
    }
  });

  it.each(PULLS)("#%i has its live threads on lines its patch really has", (number) => {
    const detail = pull(number);
    const files = patch(number);
    for (const thread of detail.threads ?? []) {
      expect(files.map((file) => file.path)).toContain(thread.path);
      ascending(thread.comments.map((comment) => comment.at));
    }
    const placed = files.flatMap((file) => {
      const slots = new Set(file.hunks.flatMap((hunk) => hunk.lines.map((line) => (line.kind === "del" ? threadSlot("left", line.old!) : threadSlot("right", line.new!)))));
      const threads = [...threadsByLine(detail.threads ?? [], file.path).placed];
      for (const [slot] of threads) expect(slots.has(slot), `${file.path} ${slot}`).toBe(true);
      // The quoted hunk ends on the line the thread is about.
      const texts = file.hunks.flatMap((hunk) => hunk.lines);
      for (const thread of threads.flatMap(([, entries]) => entries)) {
        const line = texts.find((entry) => (thread.side === "left" ? entry.kind === "del" && entry.old === thread.line : entry.kind !== "del" && entry.new === thread.line))!;
        expect(thread.hunk!.split("\n").at(-1)!.slice(1)).toBe(line.text);
      }
      return threads.flatMap(([, entries]) => entries);
    });
    expect(placed).toHaveLength((detail.threads ?? []).filter((thread) => !thread.outdated).length);
  });

  it.each(PULLS.filter((number) => pull(number).timeline !== null))("#%i has a history in time order, between its loop's claim and its last change", (number) => {
    const detail = pull(number);
    const timeline = detail.timeline!;
    ascending(timeline.map((event) => event.at));
    expect(Date.parse(timeline.at(-1)!.at!)).toBeLessThanOrEqual(Date.parse(detail.updatedAt!));
    const lease = facts.snapshot.claims!.leases!.find((entry) => entry.issue === detail.closes[0]);
    if (lease !== undefined) expect(Date.parse(timeline[0]!.at!)).toBeGreaterThanOrEqual(Date.parse(lease.claimedAt!));
    ascending(detail.comments.map((comment) => comment.at));
    // The same commits and comments, told twice on the page.
    expect(timeline.filter((event) => event.kind === "committed").map((event) => event.ref)).toEqual(detail.commits.map((commit) => commit.oid.slice(0, 7)));
    expect(timeline.filter((event) => event.kind === "commented" || event.kind === "reviewed").map((event) => event.text)).toEqual(detail.comments.map((comment) => comment.body));
  });

  it("has one pull request whose timeline could not be read, with the reason", () => {
    const unread = PULLS.map(pull).filter((detail) => detail.timeline === null);
    expect(unread.map((detail) => detail.number)).toEqual([7107]);
    expect(unread[0]!.problems.timeline).toContain("HTTP 502");
  });

  it("#7102 is the busy one", () => {
    const detail = pull(7102);
    expect(detail.checks).toHaveLength(14);
    expect(tallyChecks(detail.checks)).toEqual({ pass: 10, fail: 2, pending: 1, other: 1 });
    expect(facts.notifications.bo).toContain("web/table.test.ts > keeps the widths after a reload");
    expect(detail.checks.filter((check) => check.result === "fail").map((check) => check.name)).toContain("web/table.test.ts > keeps the widths after a reload");
    expect(detail.comments).toHaveLength(3);
    expect(detail.comments.flatMap((comment) => comment.verdict ?? [])).toEqual(["changes-requested"]);
    expect(detail.threads).toHaveLength(3);
    expect(detail.threads!.filter((thread) => thread.outdated)).toHaveLength(1);
    expect(detail.threads!.some((thread) => thread.comments.length > 1)).toBe(true);
    expect(detail.timeline).toHaveLength(12);
    expect(detail.timeline!.slice(0, 3).map((event) => event.kind)).toEqual(["committed", "committed", "committed"]);
    expect(detail.timeline!.map((event) => event.kind)).toEqual(expect.arrayContaining(["commented", "reviewed", "labeled", "force-pushed"]));
    expect(detail.files).toHaveLength(4);
    expect(minutesAgo(detail.createdAt)).toBe(11);
    expect(patch(7102).flatMap((file) => file.hunks.flatMap((hunk) => hunk.lines)).some((line) => line.text.length >= 110 && line.text.length <= 130)).toBe(true);
  });

  it("is the same for one instant and ages with the clock", () => {
    expect(demoPull(context, 7102)).toEqual(pull(7102));
    expect(demoPull({ ...context, nowMs: NOW + MINUTE }, 7102)!.updatedAt).not.toBe(pull(7102).updatedAt);
  });
});

describe("the demo router's full reads", () => {
  const router = createDemoRouter({ now: () => NOW });
  const get = (path: string, project = SHOWCASE_ID): Promise<Response> => router(new Request(`http://demo.local/api/p/${project}${path}`));
  const REASONS = {
    "/ticket": "A ticket's full view is read from the project's tracker on the machine, and the demo's tickets are simulated.",
    "/pull": "A pull request's full view is read from GitHub on the machine, and the demo's pull requests are simulated.",
    "/pull/diff": "A pull request's patch is read from GitHub on the machine, and the demo's pull requests have no code behind them.",
  } as const;
  const ROUTES = Object.entries(REASONS);
  const refused = async (response: Response, message: string): Promise<void> => {
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "NotInDemo", message });
  };

  it("answers every one of the seven, with and without the home repository named", async () => {
    for (const repo of ["", "&repo=api"]) {
      for (const number of TICKETS) {
        const response = await get(`/ticket?number=${number}${repo}`);
        expect(response.status).toBe(200);
        expect((await response.json()) as TicketDetailView).toEqual(demoTicket(context, number));
      }
      for (const number of PULLS) {
        const detail = await get(`/pull?number=${number}${repo}`);
        expect(detail.status).toBe(200);
        expect((await detail.json()) as PullDetailView).toEqual(pull(number));
        const diff = await get(`/pull/diff?number=${number}${repo}`);
        expect(diff.status).toBe(200);
        expect((await diff.json()) as PullDiffView).toEqual(demoPullDiff(context, number));
      }
    }
  });

  it.each(ROUTES)("%s refuses any other number and project, with its reason", async (path, reason) => {
    const known = path === "/ticket" ? 4102 : 7102;
    await refused(await get(`${path}?number=9999`), reason);
    await refused(await get(`${path}?number=${known}`, "storefront"), reason);
  });

  it.each(["/pull", "/pull/diff"] as const)("%s takes no other repository's number for its own", async (path) => {
    // `web` has a #7102 of its own, which is not this one.
    for (const repo of ["web", "docs"]) await refused(await get(`${path}?number=7102&repo=${repo}`), REASONS[path]);
    // As the live route.
    const unknown = await get(`${path}?number=7102&repo=nope`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "this project has no such repository" });
  });

  it.each(ROUTES)("%s says a malformed number is one, as the live route does", async (path) => {
    for (const query of ["?number=abc", "?number=0", ""]) {
      const response = await get(`${path}${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: `number must be a ${path === "/ticket" ? "ticket" : "pull request"} number` });
    }
  });
});
