// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RALPH_HOME } from "../loop/paths";
import { ghFailed, ghOk } from "../test-support/gh-run";
import * as command from "../tracker/command";
import type { GhRun } from "../tracker/command";
import { main, openThreads, parseArgs, parsePage, parseReplyArgs, priorityOf, render, titleOf, type ReviewThread } from "./review-threads";

vi.mock("../tracker/command", async (original) => ({ ...(await original<typeof command>()), gh: vi.fn() }));

const REVIEW_THREADS = join(RALPH_HOME, "review/review-threads.ts");
const CODEX = "chatgpt-codex-connector";
const SELF = "felipearosr";

const body = (priority: string, title: string): string =>
  `**<sub><sub>![${priority} Badge](https://img.shields.io/badge/${priority}-orange)</sub></sub>  ${title}**\n\nWhy it matters.\n\nUseful? React with 👍 / 👎.`;

const thread = (over: Partial<ReviewThread> & { latestAuthor?: string | null; firstAuthor?: string | null } = {}): ReviewThread => {
  const { latestAuthor, firstAuthor, ...rest } = over;
  const first = { author: firstAuthor === undefined ? CODEX : firstAuthor, body: body("P1", "Keep the gate"), url: "https://x/1", databaseId: 11 };
  return {
    isResolved: false,
    isOutdated: false,
    path: "src/a.ts",
    line: 7,
    comments: 1,
    first,
    latest: { ...first, author: latestAuthor === undefined ? first.author : latestAuthor },
    ...rest,
  };
};

describe("openThreads", () => {
  it("lists a reviewer's finding nobody has answered", () => {
    expect(openThreads([thread()], SELF)).toEqual([
      { id: 11, priority: "P1", title: "Keep the gate", path: "src/a.ts", line: 7, outdated: false, reviewer: CODEX, url: "https://x/1" },
    ]);
  });

  it("drops a resolved thread, and one the loop has replied to last", () => {
    expect(openThreads([thread({ isResolved: true })], SELF)).toEqual([]);
    expect(openThreads([thread({ comments: 2, latestAuthor: SELF })], SELF)).toEqual([]);
  });

  it("reopens a thread when the reviewer speaks again after the reply", () => {
    expect(openThreads([thread({ comments: 3, latestAuthor: CODEX })], SELF)).toHaveLength(1);
  });

  it("keeps the operator's own note open until somebody replies to it", () => {
    // The loops post as the operator's account, so authorship alone cannot
    // tell the operator's note from the loop's reply.
    expect(openThreads([thread({ firstAuthor: SELF })], SELF)).toHaveLength(1);
    expect(openThreads([thread({ firstAuthor: SELF, comments: 2 })], SELF)).toEqual([]);
  });

  it("still counts an outdated thread, and says so", () => {
    expect(openThreads([thread({ isOutdated: true })], SELF)[0]!.outdated).toBe(true);
  });
});

describe("the finding's headline", () => {
  it("reads Codex's badge and bold title", () => {
    expect(priorityOf(body("P2", "x"))).toBe("P2");
    expect(titleOf(body("P2", "Include every rendered dependency in the ETag"))).toBe(
      "Include every rendered dependency in the ETag",
    );
  });

  it("reads the Claude review's badge, whose alt text arrives empty", () => {
    // Verbatim from example-org/acme-backoffice#178, 2026-10-28.
    const claude = "![](https://img.shields.io/badge/P2-orange?style=flat)\n**Los loops no esperan a este revisor**\n\nDetalle.";
    expect(priorityOf(claude)).toBe("P2");
    expect(titleOf(claude)).toBe("Los loops no esperan a este revisor");
    // A shields badge that is not a priority is not one.
    expect(priorityOf("![](https://img.shields.io/badge/build-passing-green)")).toBeNull();
  });

  it("falls back to the first line for a reviewer without a badge", () => {
    expect(priorityOf("nit: rename this")).toBeNull();
    expect(titleOf("\nnit: rename this\nmore")).toBe("nit: rename this");
  });
});

describe("parsePage", () => {
  const page = (nodes: unknown[], next: string | null = null) =>
    JSON.stringify({
      data: {
        viewer: { login: SELF },
        repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } } },
      },
    });
  const c = (login: string, id: number) => ({ author: { login }, body: body("P3", "t"), url: `u${id}`, databaseId: id });

  it("narrows a thread to its first and latest comment, and carries the cursor", () => {
    const read = parsePage(
      page(
        [
          {
            isResolved: false,
            isOutdated: true,
            path: "p.ts",
            line: null,
            originalLine: 4,
            comments: { totalCount: 2, nodes: [c(CODEX, 1)] },
            last: { nodes: [c(SELF, 2)] },
          },
        ],
        "abc",
      ),
    );
    expect(read.viewer).toBe(SELF);
    expect(read.next).toBe("abc");
    expect(read.threads[0]).toMatchObject({ line: 4, comments: 2, first: { author: CODEX }, latest: { author: SELF } });
  });

  it("reads the repository's name, and says null when the answer has none", () => {
    const answer = JSON.parse(page([])) as { data: { repository: Record<string, unknown> } };
    expect(parsePage(JSON.stringify(answer)).repo).toBeNull();
    answer.data.repository.nameWithOwner = "o/n";
    expect(parsePage(JSON.stringify(answer)).repo).toBe("o/n");
  });

  it("refuses an answer with no threads in it rather than reading it as none", () => {
    expect(() => parsePage(JSON.stringify({ data: { viewer: { login: SELF }, repository: { pullRequest: null } } }))).toThrow(
      /reviewThreads/,
    );
  });
});

describe("the command", () => {
  it("parses a PR and its options, and refuses anything else", () => {
    expect(parseArgs(["12", "--repo", "o/n", "--json"])).toEqual({ pr: 12, repo: "o/n", json: true });
    expect(parseArgs([])).toMatch(/usage/);
    expect(parseArgs(["12", "--repo", "bad"])).toMatch(/owner\/name/);
    const reply = ["12", "11", "--repo", "o/n", "--body-file", "r.md"];
    expect(parseReplyArgs(reply)).toEqual({ pr: 12, thread: 11, repo: "o/n", file: "r.md" });
    expect(parseReplyArgs(reply.slice(1))).toMatch(/usage/);
    expect(parseReplyArgs(reply.slice(0, 4))).toMatch(/usage/);
    expect(parseReplyArgs(["12", "11", "--body-file", "r.md"])).toMatch(/owner\/name/);
  });

  it("prints a reply command for each open thread", () => {
    const out = render(9, "o/n", openThreads([thread()], SELF));
    expect(out).toContain("PR #9: 1 open review thread");
    expect(out).toContain(`reply: bun ${REVIEW_THREADS} reply 9 11 --repo o/n --body-file <file>`);
    expect(render(9, "o/n", [])).toBe("PR #9: no open review threads");
  });
});

describe("a reply", () => {
  const TEXT = "Fixed in abc1234.\nThe gate is back.";
  const CUT_OFF: GhRun = {
    outcome: "unknown",
    stdout: "",
    reason: "gh api --include failed: timed out after 60s; if it was a write, it may have landed",
    throttle: null,
  };
  const comment = (over: object = {}): object => ({ in_reply_to_id: 11, body: TEXT, created_at: new Date().toISOString(), ...over });
  let dir = "";
  let said: string[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "review-reply-"));
    writeFileSync(join(dir, "reply.md"), `${TEXT}\n`);
    said = [];
    for (const stream of ["log", "error"] as const) vi.spyOn(console, stream).mockImplementation((line: string) => void said.push(line));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Sends the reply over a `gh` that gives these answers in turn; what it was called with, and how that ended. */
  async function send(...answers: GhRun[]): Promise<{ exit: number; posts: number; calls: string[][] }> {
    const calls: string[][] = [];
    vi.mocked(command.gh).mockImplementation(async (args) => {
      calls.push(args);
      return answers[calls.length - 1] ?? ghFailed("no more answers");
    });
    const exit = await main(["reply", "9", "11", "--repo", "o/n", "--body-file", join(dir, "reply.md")]);
    return { exit, posts: calls.filter((args) => args.some((arg) => arg.endsWith("/replies"))).length, calls };
  }

  it("is posted from the file, once", async () => {
    const { exit, calls } = await send(ghOk("{}"));
    expect(exit).toBe(0);
    expect(calls).toEqual([["api", "--include", "repos/o/n/pulls/9/comments/11/replies", "-F", `body=@${join(dir, "reply.md")}`]]);
    expect(readFileSync(join(dir, "reply.md"), "utf8")).toBe(`${TEXT}\n`);
  });

  it("that timed out but landed counts as made, and is not posted twice", async () => {
    const landed = [comment({ body: "newer, elsewhere", in_reply_to_id: 12 }), comment({ body: TEXT.replace("\n", "\r\n") })];
    const { exit, posts, calls } = await send(CUT_OFF, ghOk(JSON.stringify(landed)));
    expect({ exit, posts, calls: calls.length }).toEqual({ exit: 0, posts: 1, calls: 2 });
    expect(said).toEqual(["replied to thread 11 on PR #9"]);
  });

  it.each<[string, GhRun, string]>([
    ["is not there", ghOk("[]"), "looked again and did not find it"],
    ["is only in another thread", ghOk(JSON.stringify([comment({ in_reply_to_id: 12 })])), "looked again and did not find it"],
    ["is only there from before", ghOk(JSON.stringify([comment({ created_at: "2026-10-05T00:00:00Z" })])), "looked again and did not find it"],
    ["cannot be read back", ghFailed("gh: API rate limit exceeded (HTTP 403)"), "it could not be read back"],
    ["is answered with nonsense", ghOk("{}"), "it could not be read back"],
  ])("that timed out and %s ends in doubt, and is not posted twice", async (_, look, why) => {
    const { exit, posts } = await send(CUT_OFF, look);
    expect({ exit, posts }).toEqual({ exit: 6, posts: 1 });
    expect(said.join("\n")).toContain(why);
    expect(said.join("\n")).toContain("Do not send this reply again");
  });

  // `gh` ends by itself here, so the runner calls it failed; GitHub may have stored the reply first.
  it.each<[string, GhRun]>([
    ["a 502", { ...ghFailed("gh: HTTP 502"), stdout: "HTTP/2.0 502 Bad Gateway\r\n\r\n" }],
    ["a dropped connection", ghFailed('Post "https://api.github.com/repos/o/n/pulls/9/comments/11/replies": unexpected EOF')],
  ])("that ended in %s is looked for, and is not posted twice", async (_, answer) => {
    expect(await send(answer, ghOk(JSON.stringify([comment()])))).toMatchObject({ exit: 0, posts: 1 });
    expect(await send(answer, ghOk("[]"))).toMatchObject({ exit: 6, posts: 1 });
  });

  it("that GitHub refused is an error, and one it throttled past the budget is a wait", async () => {
    expect(await send(ghFailed("gh: Not Found (HTTP 404)"))).toMatchObject({ exit: 5, posts: 1 });
    const headed = { ...ghFailed("gh: Validation Failed"), stdout: "HTTP/2.0 422 Unprocessable Entity\r\n\r\n{}" };
    expect((await send(headed)).calls).toHaveLength(1);
    vi.stubEnv("RALPH_FRONTIER_RATE_LIMIT_BUDGET_SECONDS", "0");
    expect(await send(ghFailed("gh: API rate limit exceeded (HTTP 403)"))).toMatchObject({ exit: 75, posts: 1 });
  });

  it("whose file cannot be read sends nothing", async () => {
    rmSync(join(dir, "reply.md"));
    expect(await send()).toMatchObject({ exit: 5, posts: 0 });
  });
});
