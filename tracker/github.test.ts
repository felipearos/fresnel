import { describe, expect, it } from "vitest";

import { classifyRateLimit } from "../frontier/github-rate-limit";
import { emptyStore, recordCandidate } from "../sentinel/store";
import { fileTicket, SENTINEL_LABEL } from "../sentinel/file";
import type { ClosedCensusStore } from "./closed-census";
import { BACKLOG_READ_TIMEOUT_MS, COMMAND_TIMEOUT_MS, CommandError, CommandStoppedError, ghFailure, type GhCall } from "./command";
import { trackerContract, type Seed } from "./contract";
import { createGithubTracker, missingIssueNumber, OPEN_ISSUE_CENSUS_LIMIT, readForeignIssueStates, readOpenIssuesWithBlockers } from "./github";
import { foreignRefKey } from "./types";

const REPO = "acme/widgets";

/**
 * A small GitHub behind the `gh` argv the adapter runs: enough of `issue`,
 * `label`, `api graphql` and the blocked_by REST read to hold the adapter to
 * the contract. It answers like gh does, including failing on removing a
 * label that is not there, and refusing a command not pinned to the repo.
 * `failing` names labels whose add or remove fails, as a flaky write would.
 */
function emulatedGh(seed: Seed, failing: { add?: string[]; remove?: string[] } = {}) {
  const issues = new Map(
    seed.issues.map((issue) => [
      issue.number,
      {
        number: issue.number,
        title: issue.title ?? `Issue ${issue.number}`,
        body: issue.body ?? "",
        state: issue.state === "closed" ? "CLOSED" : "OPEN",
        labels: [...(issue.labels ?? [])],
        assignees: [...(issue.assignees ?? [])],
        author: issue.author ?? null,
        blockers: [...(issue.blockers ?? [])],
        subIssues: [...(issue.subIssues ?? [])],
        comments: [...(issue.comments ?? [])],
        closedAt: issue.closedAt ?? null,
        updatedAt: issue.updatedAt ?? issue.closedAt ?? "2026-10-01T00:00:00Z",
        /** What `gh issue close --reason` recorded, so a test can tell a cancel from a finish. */
        closedAs: undefined as string | undefined,
      },
    ]),
  );
  const labels = new Set(seed.labels);
  const calls: string[][] = [];
  const fail = (message: string): never => {
    throw new CommandError(`gh failed: ${message}`, "");
  };
  const flag = (args: string[], name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  // Shaped as `ghText` reports it: the call, then gh's own stderr line.
  const get = (args: string[]) =>
    issues.get(Number(args[2])) ??
    (() => {
      throw new CommandError(ghFailure(args, `GraphQL: Could not resolve to an issue with the number of ${args[2]}`), "");
    })();
  const shape = (issue: NonNullable<ReturnType<typeof issues.get>>, fields: string) => {
    const full: Record<string, unknown> = {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      labels: issue.labels.map((name) => ({ name })),
      assignees: issue.assignees.map((login) => ({ login })),
      author: issue.author === null ? null : { login: issue.author },
      url: `https://github.com/${REPO}/issues/${issue.number}`,
      // Empty, the shape the adapter has to fold to null, rather than null.
      closedAt: issue.closedAt ?? "",
      // gh's enum for what `--reason` recorded; a closed seed was closed as completed.
      stateReason: issue.state !== "CLOSED" ? "" : issue.closedAs === "not planned" ? "NOT_PLANNED" : "COMPLETED",
      comments: issue.comments.map((comment) => ({ body: comment.body, createdAt: comment.createdAt ?? "2026-10-20T00:00:00Z" })),
      closedByPullRequestsReferences: [],
    };
    return Object.fromEntries(fields.split(",").map((field) => [field, full[field]]));
  };

  const gh = async (args: string[]): Promise<string> => {
    calls.push(args);
    const [group, verb] = args;
    // The batched sub-issue read: one aliased `issue(number:)` per issue,
    // asking either for the count or for the list.
    const subIssueQuery = group === "api" && verb === "graphql" ? args.find((arg) => arg.startsWith("query=") && /\bi\d+: issue\(number: \d+\)/.test(arg)) : undefined;
    if (subIssueQuery !== undefined) {
      expect(args).toContain(`owner=acme`);
      const repository: Record<string, unknown> = {};
      for (const [, alias, number] of subIssueQuery.matchAll(/\b(i\d+): issue\(number: (\d+)\)/g)) {
        const issue = issues.get(Number(number));
        if (issue === undefined) {
          repository[alias!] = null;
          continue;
        }
        repository[alias!] = subIssueQuery.includes("subIssuesSummary")
          ? { subIssuesSummary: { total: issue.subIssues.length } }
          : {
              subIssues: {
                totalCount: issue.subIssues.length,
                nodes: issue.subIssues.map((child) => ({
                  number: child,
                  state: issues.get(child)?.state ?? "OPEN",
                  repository: { nameWithOwner: REPO },
                })),
              },
            };
      }
      return JSON.stringify({ data: { repository } });
    }
    if (group === "api" && verb === "graphql") {
      const open = [...issues.values()].filter((issue) => issue.state === "OPEN").sort((a, b) => b.number - a.number);
      expect(args).toContain(`owner=acme`);
      return `HTTP/2.0 200 OK\n\n${JSON.stringify({
        data: {
          repository: {
            issues: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: open.map((issue) => ({
                number: issue.number,
                title: issue.title,
                body: issue.body,
                author: issue.author === null ? null : { login: issue.author },
                labels: { nodes: issue.labels.map((name) => ({ name })) },
                assignees: { nodes: issue.assignees.map((login) => ({ login })) },
                comments: { nodes: issue.comments.slice(-20) },
                blockedBy: {
                  totalCount: issue.blockers.length,
                  nodes: issue.blockers.map((number) => ({ number, state: issues.get(number)?.state ?? "OPEN" })),
                },
              })),
            },
          },
        },
      })}`;
    }
    // The closed census's delta: one page of the REST listing of issues
    // updated since a time, newest update first, as GitHub returns it.
    if (group === "api") {
      const listing = /^repos\/acme\/widgets\/issues\?state=all&since=(\S+Z)&per_page=(\d+)&page=(\d+)$/.exec(verb ?? "");
      if (listing === null) return fail(`the emulated REST listing cannot read '${verb}'`);
      const since = Date.parse(listing[1]!);
      const size = Number(listing[2]);
      const page = Number(listing[3]);
      return JSON.stringify(
        [...issues.values()]
          .filter((issue) => Date.parse(issue.updatedAt) >= since)
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .slice((page - 1) * size, page * size)
          .map((issue) => ({ number: issue.number, title: issue.title, body: issue.body, state: issue.state.toLowerCase() })),
      );
    }
    if (flag(args, "--repo") !== REPO) fail(`not pinned to ${REPO}: ${args.join(" ")}`);
    if (group === "label" && verb === "list") return JSON.stringify([...labels].map((name) => ({ name })));
    if (group === "label" && verb === "create") {
      labels.add(args[2]!);
      return "";
    }
    if (group !== "issue") return fail(`unexpected gh ${args.join(" ")}`);
    if (verb === "list") {
      const state = flag(args, "--state")!;
      const label = flag(args, "--label");
      const limit = Number(flag(args, "--limit"));
      const search = flag(args, "--search");
      // GitHub's search index tokenises and folds case, so `X in:body` answers
      // with near misses too. Emulated that way on purpose: it is what the
      // adapter's own substring re-check exists for. Any other query shape
      // fails here rather than being answered as if it were understood.
      const query = search === undefined ? undefined : /^(\S+) in:body$/.exec(search);
      const updated = search === undefined ? undefined : /^updated:>=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/.exec(search);
      if (search !== undefined && query === null && updated === null) fail(`the emulated search cannot read '${search}'`);
      const term = query?.[1]!.toLowerCase();
      const since = updated?.[1] === undefined ? undefined : Date.parse(updated[1]);
      const listed = [...issues.values()]
        .filter((issue) => state === "all" || issue.state === state.toUpperCase())
        .filter((issue) => label === undefined || issue.labels.includes(label))
        .filter((issue) => term === undefined || issue.body.toLowerCase().includes(term))
        .filter((issue) => since === undefined || Date.parse(issue.updatedAt) >= since)
        .sort((a, b) => b.number - a.number)
        .slice(0, limit);
      return JSON.stringify(listed.map((issue) => shape(issue, flag(args, "--json")!)));
    }
    if (verb === "create") {
      const number = Math.max(0, ...issues.keys()) + 1;
      const labelled = flag(args, "--label")?.split(",") ?? [];
      for (const name of labelled) if (!labels.has(name)) fail(`'${name}' not found`);
      issues.set(number, {
        number,
        title: flag(args, "--title")!,
        body: flag(args, "--body")!,
        state: "OPEN",
        labels: labelled,
        assignees: [],
        author: seed.self,
        blockers: [],
        subIssues: [],
        comments: [],
        closedAt: null,
        updatedAt: new Date().toISOString(),
        closedAs: undefined,
      });
      return `https://github.com/${REPO}/issues/${number}\n`;
    }
    const issue = get(args);
    switch (verb) {
      case "view":
        return JSON.stringify(shape(issue, flag(args, "--json")!));
      case "edit": {
        const add = flag(args, "--add-label");
        const remove = flag(args, "--remove-label");
        const assignee = flag(args, "--add-assignee");
        const body = flag(args, "--body");
        if (body !== undefined) issue.body = body;
        for (const name of add?.split(",") ?? []) {
          if (!labels.has(name)) fail(`'${name}' not found`);
          if (failing.add?.includes(name)) fail(`HTTP 502: adding '${name}'`);
          if (!issue.labels.includes(name)) issue.labels.push(name);
        }
        for (const name of remove?.split(",") ?? []) {
          if (!issue.labels.includes(name)) fail(`HTTP 404: Label does not exist (${name})`);
          if (failing.remove?.includes(name)) fail(`HTTP 502: removing '${name}'`);
          issue.labels = issue.labels.filter((label) => label !== name);
        }
        if (assignee !== undefined && !issue.assignees.includes(assignee)) issue.assignees.push(assignee);
        // GitHub bumps updatedAt on every edit; the closed-census delta reads by it.
        issue.updatedAt = new Date().toISOString();
        return "";
      }
      case "comment":
        issue.comments.push({ body: flag(args, "--body")!, createdAt: "2026-10-20T12:00:00Z" });
        issue.updatedAt = new Date().toISOString();
        return "";
      case "close":
        if (issue.state === "CLOSED") fail(`issue #${issue.number} is already closed`);
        issue.state = "CLOSED";
        issue.closedAt = new Date().toISOString();
        issue.closedAs = flag(args, "--reason") ?? "completed";
        issue.updatedAt = new Date().toISOString();
        return "";
      case "reopen":
        if (issue.state !== "CLOSED") fail(`issue #${issue.number} is already open`);
        issue.state = "OPEN";
        issue.closedAt = null;
        issue.closedAs = undefined;
        issue.updatedAt = new Date().toISOString();
        return "";
      default:
        return fail(`unexpected gh ${args.join(" ")}`);
    }
  };
  return { gh, calls, issues };
}

trackerContract("github (emulated gh)", {
  kind: "github",
  ref: (number) => `#${number}`,
  movesStates: false,
  openState: null,
  createsLabels: true,
  cancelsAs: "canceled",
  listsPullRequests: false,
  raisesNotFound: true,
  make: (seed) => {
    const { gh } = emulatedGh(seed);
    return createGithubTracker({ repo: REPO, owner: seed.self, gh, read: gh });
  },
});

/** A cache that lives as long as one tracker, as the file does across a loop's reads. */
function memoryStore(): ClosedCensusStore & { text: string | null } {
  const store = {
    text: null as string | null,
    load: () => store.text,
    save: (text: string) => {
      store.text = text;
    },
  };
  return store;
}

trackerContract("github (emulated gh, warm closed-census cache)", {
  kind: "github",
  ref: (number) => `#${number}`,
  movesStates: false,
  openState: null,
  createsLabels: true,
  cancelsAs: "canceled",
  listsPullRequests: false,
  raisesNotFound: true,
  make: (seed) => {
    const { gh } = emulatedGh(seed);
    // Only the first closed read may be the full one. The sync falls back to
    // it on any delta failure, so without this a broken delta would still
    // pass every case here on the full read's answer.
    let fullReads = 0;
    const read = async (args: string[]): Promise<string> => {
      if (args[0] === "issue" && args[1] === "list" && args.at(-1) === "number,title,body" && !args.includes("--label") && !args.includes("--search") && ++fullReads > 1) {
        throw new Error("a warm closed census fell back to the full read");
      }
      return gh(args);
    };
    return createGithubTracker({ repo: REPO, owner: seed.self, gh, read, closedCensus: memoryStore() });
  },
});

describe("github tracker", () => {
  const seed: Seed = { self: "felipe", labels: ["ralph-wip"], issues: [{ number: 9, title: "Nine" }] };

  it("gives the read of the whole closed backlog longer than one call gets (#1250)", async () => {
    const limits: Parameters<GhCall>[1][] = [];
    const gh: GhCall = async (_args, limit) => {
      limits.push(limit);
      return "[]";
    };
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh });
    await tracker.closedIssues();
    await tracker.comments(9).catch(() => {});
    expect(limits).toEqual([{ timeoutMs: BACKLOG_READ_TIMEOUT_MS }, undefined]);
    expect(BACKLOG_READ_TIMEOUT_MS).toBeGreaterThan(COMMAND_TIMEOUT_MS);
  });

  it("asks for sub-issues once when the call had to be ended, neither in halves nor for the next chunk (#1250)", async () => {
    let calls = 0;
    const read: GhCall = async () => {
      calls += 1;
      throw new CommandStoppedError("gh api graphql failed: timed out after 120s; if it was a write, it may have landed", "");
    };
    const numbers = Array.from({ length: 250 }, (_, at) => at + 1);
    const answer = await createGithubTracker({ repo: REPO, owner: "felipe", gh: read, read }).subIssues!(numbers);
    expect(calls).toBe(1);
    expect([...answer.values()]).toEqual(numbers.map(() => null));
  });

  it("reads an issue's label edits from its events, oldest first, and nothing else", async () => {
    const calls: string[][] = [];
    const gh = async (args: string[]) => {
      calls.push(args);
      return [
        '{"label":"ready-for-agent","action":"added","actor":"felipe","at":"2026-12-13T17:33:36Z"}',
        '{"label":"ralph-wip","action":"added","actor":null,"at":"2026-12-15T04:07:00Z"}',
        "",
      ].join("\n");
    };
    const events = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).labelHistory!(9);
    expect(events).toEqual([
      { label: "ready-for-agent", action: "added", actor: "felipe", at: "2026-12-13T17:33:36Z" },
      { label: "ralph-wip", action: "added", actor: null, at: "2026-12-15T04:07:00Z" },
    ]);
    expect(calls[0]!.slice(0, 3)).toEqual(["api", "--paginate", `repos/${REPO}/issues/9/events?per_page=100`]);
  });

  it("reads sub-issues by count first, and lists only the issues that have some", async () => {
    const { gh, calls } = emulatedGh({
      ...seed,
      issues: [
        { number: 9, title: "Nine", subIssues: [10, 11] },
        { number: 10, title: "Ten", state: "closed" },
        { number: 11, title: "Eleven" },
        { number: 12, title: "Twelve" },
      ],
    });
    const read = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).subIssues!([9, 12]);
    expect(read.get(9)).toEqual([
      { number: 10, state: "closed" },
      { number: 11, state: "open" },
    ]);
    expect(read.get(12)).toEqual([]);
    const queries = calls.map((args) => args.find((arg) => arg.startsWith("query=")) ?? "");
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("subIssuesSummary");
    // Twelve has none, so only Nine's list is read.
    expect(queries[1]).toContain("i9: issue(number: 9)");
    expect(queries[1]).not.toContain("i12:");
  });

  it("reads a failed sub-issue read as unknown, never as none, and never throws", async () => {
    const gh = async (): Promise<string> => {
      throw new CommandError("gh api graphql failed: HTTP 502", "");
    };
    const read = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).subIssues!([9, 12]);
    expect(read.get(9)).toBeNull();
    expect(read.get(12)).toBeNull();
  });

  it("isolates one issue that fails its chunk, so the rest of the chunk is still read", async () => {
    const { gh: emulated } = emulatedGh({
      ...seed,
      issues: [9, 10, 11, 12, 13, 14].map((number) => ({ number, title: `Issue ${number}`, ...(number === 9 ? { subIssues: [10] } : {}) })),
    });
    let queries = 0;
    // GitHub fails the whole aliased query for one bad alias.
    const gh = async (args: string[]): Promise<string> => {
      queries++;
      if (args.some((arg) => arg.startsWith("query=") && arg.includes("i13:"))) throw new CommandError("GraphQL: Could not resolve to an Issue with the number of 13.", "");
      return emulated(args);
    };
    const read = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).subIssues!([9, 11, 12, 13, 14]);
    expect(read.get(13)).toBeNull();
    expect(read.get(9)).toEqual([{ number: 10, state: "open" }]);
    expect(read.get(11)).toEqual([]);
    expect(read.get(14)).toEqual([]);
    expect(queries).toBeLessThan(10);
  });

  it("does not read a failing chunk one issue at a time when every half fails too", async () => {
    let queries = 0;
    const gh = async (): Promise<string> => {
      queries++;
      throw new CommandError("gh api graphql failed: HTTP 502", "");
    };
    const numbers = Array.from({ length: 40 }, (_, at) => at + 1);
    const read = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).subIssues!(numbers);
    expect(numbers.every((number) => read.get(number) === null)).toBe(true);
    expect(queries).toBe(3);
  });

  it("ignores a closed sub-issue in another repository, and reads an open one there as unknown", async () => {
    const node = (number: number, state: string, nameWithOwner: string) => ({ number, state, repository: { nameWithOwner } });
    const gh = async (args: string[]): Promise<string> => {
      const query = args.find((arg) => arg.startsWith("query=")) ?? "";
      if (query.includes("subIssuesSummary")) {
        return JSON.stringify({ data: { repository: { i9: { subIssuesSummary: { total: 2 } }, i12: { subIssuesSummary: { total: 2 } } } } });
      }
      return JSON.stringify({
        data: {
          repository: {
            i9: { subIssues: { totalCount: 2, nodes: [node(10, "CLOSED", REPO), node(3, "CLOSED", "acme/other")] } },
            i12: { subIssues: { totalCount: 2, nodes: [node(13, "CLOSED", REPO), node(3, "OPEN", "acme/other")] } },
          },
        },
      });
    };
    const read = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).subIssues!([9, 12]);
    expect(read.get(9)).toEqual([{ number: 10, state: "closed" }]);
    expect(read.get(12)).toBeNull();
  });

  it("reads a sub-issue list longer than one page as unknown", async () => {
    const gh = async (args: string[]): Promise<string> => {
      const query = args.find((arg) => arg.startsWith("query=")) ?? "";
      if (query.includes("subIssuesSummary")) return JSON.stringify({ data: { repository: { i9: { subIssuesSummary: { total: 80 } } } } });
      return JSON.stringify({ data: { repository: { i9: { subIssues: { totalCount: 80, nodes: [{ number: 10, state: "CLOSED", repository: { nameWithOwner: REPO } }] } } } } });
    };
    expect((await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).subIssues!([9])).get(9)).toBeNull();
  });

  it("links to the issue on the project's repo", () => {
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh: async () => "" });
    expect(tracker.url(184)).toBe("https://github.com/acme/widgets/issues/184");
  });

  it("claims with exactly the label edit the frontier writes today", async () => {
    const { gh, calls } = emulatedGh(seed);
    await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).claim(9, "ralph-wip");
    expect(calls).toEqual([["issue", "edit", "9", "--repo", REPO, "--add-label", "ralph-wip"]]);
  });

  it("when the stuck-label write fails, blocked keeps the ticket fenced", async () => {
    // Writes are not retried, so the stuck label goes on before the claim comes off (#279).
    const { gh, issues } = emulatedGh(
      { ...seed, labels: ["ralph-wip", "ralph-blocked"], issues: [{ number: 9, title: "Nine", labels: ["ralph-wip"] }] },
      { add: ["ralph-blocked"] },
    );
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh });
    await expect(tracker.blocked(9, "ralph-blocked", "ralph-wip")).rejects.toThrow(/adding 'ralph-blocked'/);
    expect(issues.get(9)!.labels).toEqual(["ralph-wip"]);
  });

  it("when removing the claim fails, blocked leaves the stuck label on", async () => {
    const { gh, issues } = emulatedGh(
      { ...seed, labels: ["ralph-wip", "ralph-blocked"], issues: [{ number: 9, title: "Nine", labels: ["ralph-wip"] }] },
      { remove: ["ralph-wip"] },
    );
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh });
    await expect(tracker.blocked(9, "ralph-blocked", "ralph-wip")).rejects.toThrow(/removing 'ralph-wip'/);
    expect(issues.get(9)!.labels).toEqual(["ralph-wip", "ralph-blocked"]);
  });

  it("keeps a label-not-found error whose label is named after the missing-issue phrase", async () => {
    const { gh } = emulatedGh(seed);
    const label = "Could not resolve to an issue with the number of 9";
    const error = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh })
      .addLabels(9, [label])
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toContain(`'${label}' not found`);
  });

  it("cancels by closing as not planned, and leaves an already-closed issue alone", async () => {
    const { gh, calls, issues } = emulatedGh({ ...seed, issues: [{ number: 9, title: "Nine" }, { number: 10, title: "Ten", state: "closed" }] });
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh });
    expect(await tracker.cancel(9)).toEqual({ movedTo: null, warning: null });
    expect(issues.get(9)!.closedAs).toBe("not planned");
    expect(await tracker.cancel(10)).toEqual({ movedTo: null, warning: null });
    // No second close: `gh issue close` fails on a closed issue.
    expect(calls.filter((args) => args[1] === "close")).toHaveLength(1);
  });

  it("creates an issue and reads its number out of the URL gh prints", async () => {
    const { gh, calls } = emulatedGh({ ...seed, labels: ["ralph-wip", "slack-intake"] });
    const created = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).create({
      title: "A report",
      body: "Reported in Slack.",
      labels: ["slack-intake"],
      // GitHub has no workflow states, so a state named here is ignored rather than warned about.
      state: "Backlog",
    });
    expect(created).toEqual({ number: 10, url: "https://github.com/acme/widgets/issues/10", movedTo: null, warning: null });
    expect(calls.at(-1)).toEqual(["issue", "create", "--repo", REPO, "--title", "A report", "--body", "Reported in Slack.", "--label", "slack-intake"]);
  });

  it("does not report a search near-miss as a marker hit", async () => {
    // The emulated search folds case, as GitHub's index does. The marker is
    // only a hit if the body really contains it, which is the adapter's check.
    const { gh } = emulatedGh({ ...seed, issues: [{ number: 9, title: "Nine", body: "<!-- RALPHINTAKE7F3A9B2C -->" }] });
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh });
    expect(await tracker.findByBodyMarker("ralphintake7f3a9b2c")).toEqual([]);
    expect(await tracker.findByBodyMarker("RALPHINTAKE7F3A9B2C")).toEqual([{ number: 9, title: "Nine" }]);
  });

  it("reads a truncated blocker list over REST rather than trusting the page", async () => {
    const calls: string[][] = [];
    const gh = async (args: string[]): Promise<string> => {
      calls.push(args);
      if (args[1] === "graphql") {
        return `HTTP/2.0 200 OK\n\n${JSON.stringify({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    number: 3,
                    title: "Many blockers",
                    body: "",
                    author: null,
                    labels: { nodes: [] },
                    assignees: { nodes: [] },
                    blockedBy: { totalCount: 101, nodes: [{ number: 1, state: "OPEN" }] },
                  },
                ],
              },
            },
          },
        })}`;
      }
      return `HTTP/2.0 200 OK\n\n${JSON.stringify([{ number: 1, state: "open" }, { number: 2, state: "closed" }])}`;
    };
    const { issues: [issue] } = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).openIssues();
    expect(issue!.blockers).toEqual([
      { number: 1, state: "open" },
      { number: 2, state: "closed" },
    ]);
    expect(calls[1]).toEqual([
      "api",
      "--include",
      `repos/${REPO}/issues/3/dependencies/blocked_by`,
      "--jq",
      "[.[] | {number, state, repository_url}]",
    ]);
  });

  it("leaves a REST blocker in another repository out of the local list (#577)", async () => {
    const gh = async (args: string[]): Promise<string> => {
      if (args[1] === "graphql") return censusPage([{ number: 3, blockedBy: { totalCount: 101, nodes: [] } }]);
      return `HTTP/2.0 200 OK\n\n${JSON.stringify([
        { number: 1, state: "open", repository_url: `https://api.github.com/repos/${REPO}` },
        { number: 7, state: "open", repository_url: "https://api.github.com/repos/example-org/other" },
        { number: 2, state: "closed" },
      ])}`;
    };
    const { issues: [issue] } = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).openIssues();
    expect(issue!.blockers).toEqual([
      { number: 1, state: "open" },
      { number: 2, state: "closed" },
    ]);
  });

  it("says whether the open read was cut at its bound (#612)", async () => {
    for (const [total, cut] of [[OPEN_ISSUE_CENSUS_LIMIT + 1, true], [OPEN_ISSUE_CENSUS_LIMIT, false]] as const) {
      const gh = async (): Promise<string> =>
        censusPage(Array.from({ length: total }, (_, at) => ({ number: total - at, blockedBy: { totalCount: 0, nodes: [] } })));
      const open = await createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }).openIssues();
      expect(open.issues).toHaveLength(OPEN_ISSUE_CENSUS_LIMIT);
      expect(open.cut).toBe(cut);
    }
  });

  it("classifies a GitHub secondary rate limit as throttling", () => {
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh: async () => "" });
    const error = new CommandError("gh: You have exceeded a secondary rate limit (HTTP 403)", "HTTP/2.0 403 Forbidden\nX-Ratelimit-Remaining: 4870\n\n{}");
    expect(tracker.classifyFailure(error)).toEqual({ kind: "secondary", retryAfterSeconds: null });
    expect(tracker.classifyFailure(new Error("gh: Not Found (HTTP 404)"))).toBeNull();
  });
});

/** One census page over `nodes`, each filled out to the query's shape. */
function censusPage(nodes: { number: number; blockedBy: unknown }[], nameWithOwner: string | null = REPO): string {
  return `HTTP/2.0 200 OK\n\n${JSON.stringify({
    data: {
      repository: {
        ...(nameWithOwner === null ? {} : { nameWithOwner }),
        issues: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: nodes.map((node) => ({
            title: `Issue ${node.number}`,
            body: "",
            author: null,
            labels: { nodes: [] },
            assignees: { nodes: [] },
            ...node,
          })),
        },
      },
    },
  })}`;
}

describe("cross-repository blockers (#577)", () => {
  it("reads a native blocker in another repository as foreign, never as the local number", async () => {
    const gh = async (): Promise<string> =>
      censusPage([
        {
          number: 9,
          blockedBy: {
            totalCount: 3,
            nodes: [
              { number: 4, state: "OPEN", repository: { nameWithOwner: "Acme/Widgets" } },
              { number: 12, state: "OPEN", repository: { nameWithOwner: "example-org/other" } },
              { number: 5, state: "CLOSED" },
            ],
          },
        },
      ]);
    const { natives, foreignNatives } = await readOpenIssuesWithBlockers({ gh });
    expect(natives.get(9)).toEqual([
      { number: 4, state: "open" },
      { number: 5, state: "closed" },
    ]);
    expect(foreignNatives.get(9)).toEqual([{ repo: "example-org/other", number: 12, state: "open" }]);
  });

  it("reads every blocker as local when the census does not name its repository", async () => {
    const gh = async (): Promise<string> =>
      censusPage(
        [{ number: 9, blockedBy: { totalCount: 1, nodes: [{ number: 12, state: "OPEN", repository: { nameWithOwner: "example-org/other" } }] } }],
        null,
      );
    const { natives, foreignNatives } = await readOpenIssuesWithBlockers({ gh });
    expect(natives.get(9)).toEqual([{ number: 12, state: "open" }]);
    expect(foreignNatives.size).toBe(0);
  });

  const graphqlBody = (body: unknown): string => `HTTP/2.0 200 OK\n\n${JSON.stringify(body)}`;

  it("makes no read for no refs, and one read for many", async () => {
    const calls: string[][] = [];
    const read = async (args: string[]): Promise<string> => {
      calls.push(args);
      return graphqlBody({ data: { f0: { issueOrPullRequest: { state: "OPEN" } }, f1: { issueOrPullRequest: { state: "CLOSED" } } } });
    };
    expect((await readForeignIssueStates(read, [])).size).toBe(0);
    expect(calls).toHaveLength(0);

    const states = await readForeignIssueStates(read, [
      { repo: "example-org/other", number: 12 },
      { repo: "Example-Org/Other", number: 12 },
      { repo: "example-org/third", number: 3 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(states.get(foreignRefKey({ repo: "example-org/other", number: 12 }))).toEqual({ state: "open" });
    expect(states.get("example-org/third#3")).toEqual({ state: "closed" });
  });

  it("marks only the errored alias unreadable when gh exits non-zero on a partial error", async () => {
    const read = async (): Promise<string> => {
      throw new CommandError(
        "gh api graphql failed: gh: Could not resolve to a Repository",
        graphqlBody({
          data: { f0: null, f1: { issueOrPullRequest: { state: "CLOSED" } }, f2: { issueOrPullRequest: null } },
          errors: [
            { type: "NOT_FOUND", path: ["f0"], message: "Could not resolve to a Repository" },
            { type: "SOMETHING_ELSE", path: ["f2", "issue"], message: "boom" },
          ],
        }),
      );
    };
    const states = await readForeignIssueStates(read, [
      { repo: "example-org/gone", number: 1 },
      { repo: "example-org/other", number: 2 },
      { repo: "example-org/flaky", number: 3 },
    ]);
    expect(states.get("example-org/gone#1")).toEqual({ state: "unreadable", reason: "not found or no access" });
    expect(states.get("example-org/other#2")).toEqual({ state: "closed" });
    expect(states.get("example-org/flaky#3")).toEqual({ state: "unreadable", reason: "read failed" });
  });

  it("throws when the whole read fails, and never puts a bad name in the query", async () => {
    const calls: string[][] = [];
    const failing = async (args: string[]): Promise<string> => {
      calls.push(args);
      throw new Error("gh: connection reset");
    };
    await expect(readForeignIssueStates(failing, [{ repo: "example-org/other", number: 1 }])).rejects.toThrow("connection reset");
    const states = await readForeignIssueStates(failing, [{ repo: 'evil") { x } #/repo', number: 1 }]);
    expect([...states.values()]).toEqual([{ state: "unreadable", reason: "read failed" }]);
    expect(calls).toHaveLength(1);
  });

  it("reads a merged pull request as closed, and refuses a number GraphQL cannot hold", async () => {
    const calls: string[][] = [];
    const read = async (args: string[]): Promise<string> => {
      calls.push(args);
      return graphqlBody({ data: { f0: { issueOrPullRequest: { state: "MERGED" } } } });
    };
    const states = await readForeignIssueStates(read, [
      { repo: "example-org/lib", number: 45 },
      { repo: "example-org/lib", number: 99999999999 },
    ]);
    expect(states.get("example-org/lib#45")).toEqual({ state: "closed" });
    expect(states.get("example-org/lib#99999999999")).toEqual({ state: "unreadable", reason: "read failed" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.join(" ")).not.toContain("99999999999");
  });

  it("is on the GitHub adapter, through its read", async () => {
    const read = async (): Promise<string> => graphqlBody({ data: { f0: { issueOrPullRequest: { state: "CLOSED" } } } });
    const tracker = createGithubTracker({ repo: REPO, owner: "felipe", gh: read, read });
    const states = await tracker.foreignIssueStates!([{ repo: "example-org/other", number: 2 }]);
    expect(states.get("example-org/other#2")).toEqual({ state: "closed" });
  });
});

describe("missingIssueNumber", () => {
  it("reads the number from both of gh's wordings of a missing issue", () => {
    expect(missingIssueNumber("GraphQL: Could not resolve to an issue or pull request with the number of 999.")).toBe(999);
    expect(missingIssueNumber("warning: something\nCould not resolve to an issue with the number of 42")).toBe(42);
  });

  it("is null for every other failure", () => {
    expect(missingIssueNumber("HTTP 401: Bad credentials")).toBeNull();
    expect(missingIssueNumber("API rate limit exceeded")).toBeNull();
    expect(missingIssueNumber("")).toBeNull();
    // A label-not-found error echoing a label named after the phrase.
    expect(missingIssueNumber("'Could not resolve to an issue with the number of 1' not found")).toBeNull();
  });
});

/**
 * A GitHub that keeps what is written, for a write whose answer never comes
 * (#1251). `write` says how the next write ends: with its answer, stopped after
 * it landed, stopped before, or refused. `look` is thrown by the next read of
 * comments or of the plain issue list, or of the labels once a removal
 * was sent. `indexed` false is the search index not
 * having caught up.
 */
function flakyGithub() {
  interface Stored {
    number: number;
    title: string;
    body: string;
    createdAt: string;
    state: "OPEN" | "CLOSED";
  }
  const issues: Stored[] = [];
  const comments: { body: string; createdAt: string }[] = [];
  /** The labels of the one ticket `issue edit` is asked about. */
  const labels = new Set<string>();
  const calls: string[][] = [];
  const next = { write: "answers" as "answers" | "lands" | "lost" | "refused", look: null as Error | null, indexed: true };
  const value = (args: string[], name: string): string => args[args.indexOf(name) + 1]!;

  const written = (args: string[], land: () => string): string => {
    const how = next.write;
    next.write = "answers";
    if (how === "refused") throw new CommandError("gh failed: HTTP 502", "");
    const answer = how === "lost" ? "" : land();
    if (how === "answers") return answer;
    throw new CommandStoppedError(`gh ${args.slice(0, 2).join(" ")} failed: timed out after 120s; if it was a write, it may have landed`, "");
  };

  const count = (verb: string): number => calls.filter((args) => args.slice(0, 2).join(" ") === verb).length;
  const labelsView = (): string => JSON.stringify({ labels: [...labels].map((name) => ({ name })) });

  const gh: GhCall = async (args) => {
    calls.push(args);
    const verb = args.slice(0, 2).join(" ");
    if (verb === "label list") return JSON.stringify([{ name: SENTINEL_LABEL }]);
    if (verb === "issue create") {
      return written(args, () => {
        const number = issues.length + 1;
        issues.push({ number, title: value(args, "--title"), body: value(args, "--body"), createdAt: new Date().toISOString(), state: "OPEN" });
        return `https://github.com/${REPO}/issues/${number}\n`;
      });
    }
    if (verb === "issue comment") {
      return written(args, () => {
        comments.push({ body: value(args, "--body"), createdAt: new Date().toISOString() });
        return "";
      });
    }
    if (verb === "issue edit") {
      return written(args, () => {
        for (const label of value(args, "--remove-label").split(",")) labels.delete(label);
        return "";
      });
    }
    // The read before a removal is not the look, so it leaves `look` for the one after.
    if (verb === "issue view" && value(args, "--json") === "labels" && count("issue edit") === 0) return labelsView();
    if (verb === "issue list" && args.includes("--search")) {
      const marker = value(args, "--search").replace(" in:body", "");
      return JSON.stringify(next.indexed ? issues.filter((issue) => issue.body.includes(marker)) : []);
    }
    if (verb === "issue list" || verb === "issue view") {
      const failure = next.look;
      next.look = null;
      if (failure !== null) throw failure;
      if (verb === "issue view" && value(args, "--json") === "labels") return labelsView();
      return JSON.stringify(verb === "issue view" ? { comments } : [...issues].reverse().slice(0, Number(value(args, "--limit"))));
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { tracker: createGithubTracker({ repo: REPO, owner: "felipe", gh, read: gh }), issues, comments, labels, calls, next, count };
}

const rejection = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => expect.fail("it resolved"), (error: unknown) => error);

/** The caller is told of the doubt, in words no caller reads as a throttle and retries. */
const expectDoubt = (error: unknown, words: string): void => {
  expect(error).toBeInstanceOf(CommandStoppedError);
  const { message, cause } = error as CommandStoppedError;
  expect(message).toContain(words);
  expect(classifyRateLimit(message)).toBeNull();
  expect(cause).toBeInstanceOf(CommandStoppedError);
};

const LONG_AGO = "2026-01-01T00:00:00Z";
const UNREADABLE = [
  ["fails", new CommandError("gh failed: HTTP 502", "")],
  ["is throttled", new CommandError("gh failed: API rate limit exceeded (HTTP 429)", "")],
  ["is stopped too", new CommandStoppedError("gh issue failed: timed out after 120s", "")],
] as const;

describe("a create that timed out (#1251)", () => {
  const ticket = { title: "T", body: "text\n\n<!-- acmemarker1end -->", marker: "acmemarker1end" };

  it("returns the issue that landed, though the search index has not caught up", async () => {
    const github = flakyGithub();
    Object.assign(github.next, { write: "lands", indexed: false });
    expect(await github.tracker.create(ticket)).toEqual({
      number: 1,
      url: `https://github.com/${REPO}/issues/1`,
      movedTo: null,
      warning: null,
    });
    expect(github.count("issue create")).toBe(1);
    expect(github.calls[1]).toEqual(["issue", "list", "--repo", REPO, "--state", "all", "--limit", "30", "--json", "number,body,createdAt"]);
  });

  it("rejects with the doubt when the issue is not there", async () => {
    const github = flakyGithub();
    github.next.write = "lost";
    expectDoubt(await rejection(github.tracker.create(ticket)), "did not find it");
    expect(github.count("issue create")).toBe(1);
  });

  it.each(UNREADABLE)("rejects with the doubt when the look %s", async (_how, failure) => {
    const github = flakyGithub();
    Object.assign(github.next, { write: "lands", look: failure });
    expectDoubt(await rejection(github.tracker.create(ticket)), "could not be read back");
    expect(github.count("issue create")).toBe(1);
    expect(github.count("issue list")).toBe(1);
  });

  it("does not adopt an old closed issue with the same marker", async () => {
    const github = flakyGithub();
    github.issues.push({ number: 1, title: "old", body: ticket.body, createdAt: LONG_AGO, state: "CLOSED" });
    github.next.write = "lost";
    expectDoubt(await rejection(github.tracker.create(ticket)), "did not find it");
  });

  it("does not look without a marker", async () => {
    const github = flakyGithub();
    github.next.write = "lands";
    const error = await rejection(github.tracker.create({ title: "T", body: "text" }));
    expect(error).toBeInstanceOf(CommandStoppedError);
    expect((error as Error).cause).toBeUndefined();
    expect(github.calls).toHaveLength(1);
  });

  it("does not look after an ordinary failure", async () => {
    const github = flakyGithub();
    github.next.write = "refused";
    expect(await rejection(github.tracker.create(ticket))).not.toBeInstanceOf(CommandStoppedError);
    expect(github.calls).toHaveLength(1);
  });
});

describe("a comment that timed out (#1251)", () => {
  const body = "loop starting on this";

  it("counts as posted when it landed", async () => {
    const github = flakyGithub();
    github.next.write = "lands";
    await github.tracker.comment(9, body);
    expect(github.comments).toHaveLength(1);
    expect(github.count("issue comment")).toBe(1);
    expect(github.count("issue view")).toBe(1);
  });

  it("rejects with the doubt when only an older identical comment is there", async () => {
    const github = flakyGithub();
    github.comments.push({ body, createdAt: LONG_AGO });
    github.next.write = "lost";
    expectDoubt(await rejection(github.tracker.comment(9, body)), "did not find it");
    expect(github.count("issue comment")).toBe(1);
  });

  it.each(UNREADABLE)("rejects with the doubt when the look %s", async (_how, failure) => {
    const github = flakyGithub();
    Object.assign(github.next, { write: "lands", look: failure });
    expectDoubt(await rejection(github.tracker.comment(9, body)), "could not be read back");
    expect(github.count("issue comment")).toBe(1);
  });

  it("does not look after an ordinary failure", async () => {
    const github = flakyGithub();
    github.next.write = "refused";
    expect(await rejection(github.tracker.comment(9, body))).not.toBeInstanceOf(CommandStoppedError);
    expect(github.calls).toHaveLength(1);
  });
});

describe("a label removal that timed out (#1261)", () => {
  /** One ticket that carries a claim and a label no removal here asks for. */
  const claimed = () => {
    const github = flakyGithub();
    for (const label of ["spec", "tessa-wip"]) github.labels.add(label);
    return github;
  };

  it("counts as made when the label is gone", async () => {
    const github = claimed();
    github.next.write = "lands";
    await github.tracker.removeLabels(9, ["tessa-wip"]);
    expect([...github.labels]).toEqual(["spec"]);
    expect(github.count("issue edit")).toBe(1);
    expect(github.count("issue view")).toBe(2);
  });

  it("rejects with the doubt when the label is still there", async () => {
    const github = claimed();
    github.next.write = "lost";
    expectDoubt(await rejection(github.tracker.removeLabels(9, ["tessa-wip"])), "did not find it");
    expect(github.count("issue edit")).toBe(1);
  });

  it.each(UNREADABLE)("rejects with the doubt when the look %s", async (_how, failure) => {
    const github = claimed();
    Object.assign(github.next, { write: "lands", look: failure });
    expectDoubt(await rejection(github.tracker.removeLabels(9, ["tessa-wip"])), "could not be read back");
    expect(github.count("issue edit")).toBe(1);
  });

  it("does not look after an ordinary failure", async () => {
    const github = claimed();
    github.next.write = "refused";
    expect(await rejection(github.tracker.removeLabels(9, ["tessa-wip"]))).not.toBeInstanceOf(CommandStoppedError);
    expect(github.count("issue edit")).toBe(1);
    expect(github.count("issue view")).toBe(1);
  });
});

describe("a sentinel ticket whose create timed out, over two polls (#1251)", () => {
  const draft = { title: "Fix the page", body: "It breaks.", at: "2026-11-04T10:00:00.000Z" };
  const record = recordCandidate(
    emptyStore(),
    "sentry",
    {
      id: "12",
      title: "TypeError",
      culprit: "app/page.tsx",
      level: "error",
      status: "unresolved",
      regressed: false,
      firstSeen: draft.at,
      lastSeen: draft.at,
      events: 3,
      users: 1,
      permalink: "https://sentry.example/issues/12",
    },
    "file",
    new Date(draft.at),
  );

  it("adopts on the second poll the ticket the first could not read back", async () => {
    const github = flakyGithub();
    Object.assign(github.next, { write: "lands", look: new CommandError("gh failed: HTTP 502", "") });
    expectDoubt(await rejection(fileTicket(github.tracker, record, draft)), "could not be read back");
    expect(await fileTicket(github.tracker, record, draft)).toEqual({ kind: "adopted", number: 1 });
    expect(github.count("issue create")).toBe(1);
  });

  it("files on the second poll the ticket that never landed", async () => {
    const github = flakyGithub();
    github.next.write = "lost";
    expectDoubt(await rejection(fileTicket(github.tracker, record, draft)), "did not find it");
    expect(await fileTicket(github.tracker, record, draft)).toEqual({ kind: "created", number: 1 });
    expect(github.issues).toHaveLength(1);
  });
});
