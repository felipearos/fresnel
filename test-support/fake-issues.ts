#!/usr/bin/env bun
/**
 * The issues of several GitHub repositories, for a `gh` stand-in (#924):
 * `gh issue`, `gh label` and the few `gh api` reads the tracker makes. The
 * sandbox fake (`fake-gh/`) has pull requests only and refuses these.
 *
 *   FAKE_ISSUES=<file> bun test-support/fake-issues.ts <repo> <gh args...>
 *
 * `<repo>` is the checkout's, for a call that names none, as with the real gh.
 * Each call is one line of `<file>.log`, starting with the repository it
 * reached: what a test of "never another repository's issues" reads. A call or
 * a flag it does not know fails, so nothing passes on an answer nobody wrote.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED";
  labels: string[];
  assignees: string[];
  comments: string[];
  /** The pull requests that say they close it, in any repository. */
  closedBy: { repo: string; number: number }[];
}
export type FakeIssues = Record<string, FakeIssue[]>;

export const fakeIssue = (number: number, over: Partial<FakeIssue> = {}): FakeIssue => ({
  number, title: `Issue ${number}`, body: "", state: "OPEN", labels: [], assignees: [], comments: [], closedBy: [], ...over,
});

/** The `gh issue` verbs that change an issue. */
const WRITES = ["edit", "comment", "close", "reopen"];
const AT = "2026-12-01T00:00:00Z";
const repositoryOf = (slug: string) => ({ name: slug.split("/")[1], owner: { login: slug.split("/")[0] } });

/** Answer one call, changing `all` where it is a write. Throws what gh would print on stderr. */
export function answer(all: FakeIssues, here: string, args: string[]): { repo: string; out: string } {
  const [group, verb] = args;
  const values = (name: string): string[] => args.flatMap((arg, at) => (arg === name ? [args[at + 1]!] : []));
  const flag = (name: string): string | undefined => values(name)[0];
  const field = (name: string): string | undefined => [...values("-f"), ...values("-F")].find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1);
  const unknown = (): never => { throw new Error(`fake issues: unsupported: gh ${args.join(" ")}`); };
  const known = (...flags: string[]): void => { if (args.some((arg) => arg.startsWith("-") && !flags.includes(arg) && !flags.includes(args[args.indexOf(arg) - 1]!))) unknown(); };
  const labelNodes = (issue: FakeIssue) => issue.labels.map((name) => ({ name }));
  const logins = (issue: FakeIssue) => issue.assignees.map((login) => ({ login }));

  if (group === "api") {
    const endpoint = args.slice(1).find((arg, at, rest) => !arg.startsWith("-") && !["-f", "-F", "--jq", "-H"].includes(rest[at - 1] ?? ""));
    if (endpoint === "graphql") {
      const given = `${field("owner")}/${field("name")}`;
      const repo = given === "{owner}/{repo}" ? here : given;
      const query = field("query") ?? "";
      const issues = all[repo] ?? [];
      if (query.includes("issues(states: OPEN")) {
        const nodes = issues.filter((issue) => issue.state === "OPEN").sort((a, b) => b.number - a.number).map((issue) => ({
          number: issue.number, title: issue.title, body: issue.body, author: { login: "someone" }, labels: { nodes: labelNodes(issue) }, assignees: { nodes: logins(issue) },
          comments: { nodes: issue.comments.map((body) => ({ body, createdAt: AT })) }, blockedBy: { totalCount: 0, nodes: [] },
        }));
        const page = { data: { repository: { nameWithOwner: repo, issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } };
        return { repo, out: `HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 4999\n\n${JSON.stringify(page)}` };
      }
      if (query.includes("subIssuesSummary")) {
        const repository = Object.fromEntries([...query.matchAll(/i(\d+): issue/g)].map(([, number]) => [`i${number}`, { subIssuesSummary: { total: 0 } }]));
        return { repo, out: JSON.stringify({ data: { repository } }) };
      }
      return unknown();
    }
    const listing = /^repos\/([^?]+)\/issues\?state=all&/.exec(endpoint ?? "");
    if (listing === null) return unknown();
    const repo = listing[1] === "{owner}/{repo}" ? here : listing[1]!;
    return { repo, out: JSON.stringify((all[repo] ?? []).map(({ number, title, body, state }) => ({ number, title, body, state: state.toLowerCase() }))) };
  }

  const repo = flag("--repo") ?? flag("-R") ?? here;
  const issues = (all[repo] ??= []);
  const fields = (issue: FakeIssue): Record<string, unknown> => {
    const full: Record<string, unknown> = {
      number: issue.number, title: issue.title, body: issue.body, state: issue.state, stateReason: "", labels: labelNodes(issue), assignees: logins(issue), author: { login: "someone" },
      url: `https://github.com/${repo}/issues/${issue.number}`, closedAt: issue.state === "CLOSED" ? AT : null, createdAt: AT, updatedAt: AT,
      comments: issue.comments.map((body) => ({ body, createdAt: AT, author: { login: "someone" }, url: "" })),
      closedByPullRequestsReferences: issue.closedBy.map((pull) => ({ number: pull.number, repository: repositoryOf(pull.repo) })),
    };
    return Object.fromEntries(flag("--json")!.split(",").map((name) => [name, name in full ? full[name] : unknown()]));
  };

  if (group === "label") {
    known("--repo", "-R", "--limit", "--json", "--color", "--description", "--force");
    if (verb === "list") return { repo, out: JSON.stringify([...new Set(["ralph-wip", "ralph-done", "ralph-blocked", "ready-for-agent", ...issues.flatMap((issue) => issue.labels)])].map((name) => ({ name }))) };
    return verb === "create" ? { repo, out: "" } : unknown();
  }
  if (group !== "issue") return unknown();
  if (verb === "list") {
    known("--repo", "-R", "--state", "--label", "--limit", "--json");
    const state = (flag("--state") ?? "open").toUpperCase();
    const found = issues.filter((issue) => (state === "ALL" || issue.state === state) && values("--label").every((label) => issue.labels.includes(label)));
    return { repo, out: JSON.stringify(found.sort((a, b) => b.number - a.number).map(fields)) };
  }
  const issue = issues.find((each) => String(each.number) === args[2]);
  if (issue === undefined) throw new Error(`GraphQL: Could not resolve to an issue or pull request with the number of ${args[2]}. (repository.issue)`);
  if (verb === "view") {
    known("--repo", "-R", "--json");
    return { repo, out: JSON.stringify(fields(issue)) };
  }
  if (verb === "edit") {
    known("--repo", "-R", "--add-label", "--remove-label", "--add-assignee", "--body");
    const gone = values("--remove-label").flatMap((value) => value.split(","));
    issue.labels = [...new Set([...issue.labels.filter((label) => !gone.includes(label)), ...values("--add-label").flatMap((value) => value.split(","))])];
    issue.assignees = [...new Set([...issue.assignees, ...values("--add-assignee")])];
    issue.body = flag("--body") ?? issue.body;
  } else if (verb === "comment") {
    known("--repo", "-R", "--body");
    issue.comments.push(flag("--body")!);
  } else if (verb === "close" || verb === "reopen") {
    known("--repo", "-R", "--reason");
    issue.state = verb === "close" ? "CLOSED" : "OPEN";
  } else return unknown();
  return { repo, out: `https://github.com/${repo}/issues/${issue.number}` };
}

if (import.meta.main) {
  const file = process.env.FAKE_ISSUES!;
  const [here, ...args] = process.argv.slice(2);
  const all = JSON.parse(readFileSync(file, "utf8")) as FakeIssues;
  try {
    const { repo, out } = answer(all, here!, args);
    appendFileSync(`${file}.log`, `${repo} ${args.slice(0, 3).join(" ")}\n`);
    // Only a write touches the file: the frontier reads twice at once, and a read that wrote back what it
    // had read could undo a write beside it, or lose the rename to the other read and fail (#982).
    // Renamed over, so a reader beside it never meets half a file; the caller holds the lock between two writers.
    if (args[0] === "issue" && WRITES.includes(args[1]!)) {
      writeFileSync(`${file}.next`, JSON.stringify(all));
      renameSync(`${file}.next`, file);
    }
    console.log(out);
  } catch (error) {
    appendFileSync(`${file}.log`, `refused ${args.join(" ").slice(0, 300)}\n`);
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
