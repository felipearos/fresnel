import { describe, expect, it } from "vitest";

import {
  alreadyPosted,
  commentBody,
  commentableLines,
  draftProblems,
  findingKey,
  markerOf,
  mergeFindings,
  normalizePath,
  parseReport,
  placeFindings,
  readDraft,
  reviewBody,
  type RawFinding,
} from "./findings";
import { priorityOf, titleOf } from "../review/review-threads";
import type { Finding } from "./store";

const report = (findings: unknown, prose = "## Findings\n\nP1 src/a.ts:10 — it breaks.\n"): string =>
  `${prose}\n\`\`\`json\n${JSON.stringify({ findings })}\n\`\`\`\n`;

const raw = (over: Partial<RawFinding> = {}): RawFinding => ({
  severity: "P2",
  path: "src/sync/queue.ts",
  line: 42,
  title: "Retry drops the idempotency key on the second attempt",
  body: "When the first POST times out, the retry builds a new key.",
  ...over,
});

describe("parseReport", () => {
  it("reads the last fenced findings block, so JSON the reviewer quoted from the code first is not mistaken for it", () => {
    const text = [
      "The config reads:",
      "```json",
      '{"name": "loggd"}',
      "```",
      report([{ severity: "P1", path: "./src/a.ts", line: 10, title: "Crash on empty list", body: "x" }]),
    ].join("\n");
    const parsed = parseReport(text);
    expect(parsed).toEqual({
      ok: true,
      dropped: 0,
      findings: [{ severity: "P1", path: "src/a.ts", line: 10, title: "Crash on empty list", body: "x" }],
    });
  });

  it("is a failed reviewer when the report has no findings block — prose alone cannot be placed on a line", () => {
    expect(parseReport("P1 src/a.ts:10 crashes")).toEqual({ ok: false, why: "its report ended without the findings JSON block" });
  });

  it("accepts an empty review", () => {
    expect(parseReport(report([]))).toEqual({ ok: true, findings: [], dropped: 0 });
  });

  it("drops malformed entries and keeps the rest, the worst first", () => {
    const parsed = parseReport(report([
      { severity: "P3", path: "b.ts", line: 1, title: "Minor", body: "" },
      { severity: "high", path: "c.ts", line: 1, title: "No badge", body: "" },
      { severity: "P1", path: "", line: 1, title: "No path", body: "" },
      { severity: "p2", path: "a/src/x.ts", line: "7", title: "  Two\n lines ", body: "b" },
      { severity: "P2", path: "d.ts", line: 0, title: "Line zero", body: "" },
      "not an object",
    ]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.dropped).toBe(4);
    expect(parsed.findings.map((finding) => [finding.severity, finding.path, finding.line, finding.title])).toEqual([
      ["P2", "src/x.ts", 7, "Two lines"],
      ["P3", "b.ts", 1, "Minor"],
    ]);
  });

  it("keeps at most twelve findings from one reviewer, the most severe", () => {
    const many = Array.from({ length: 15 }, (_, index) => ({ severity: index === 14 ? "P1" : "P3", path: "a.ts", line: index + 1, title: `F${index}`, body: "" }));
    const parsed = parseReport(report(many));
    expect(parsed.ok && parsed.findings.length).toBe(12);
    expect(parsed.ok && parsed.findings[0]!.title).toBe("F14");
    expect(parsed.ok && parsed.dropped).toBe(3);
  });

  it("takes a null line as a finding with no single line", () => {
    const parsed = parseReport(report([{ severity: "P3", path: "a.ts", line: null, title: "Whole file", body: "" }]));
    expect(parsed.ok && parsed.findings[0]!.line).toBeNull();
  });
});

describe("normalizePath", () => {
  it.each([["./src/a.ts", "src/a.ts"], ["a/src/a.ts", "src/a.ts"], ["b/src/a.ts", "src/a.ts"], ["/src/a.ts", "src/a.ts"], ["apps/x.ts", "apps/x.ts"]])(
    "%s is %s",
    (input, output) => expect(normalizePath(input)).toBe(output),
  );
});

describe("mergeFindings", () => {
  it("merges two reviewers' finding on the same file, nearby lines and shared title words, signed by both", () => {
    const merged = mergeFindings([
      { reviewer: "claude", findings: [raw({ severity: "P2" })] },
      { reviewer: "opencode", findings: [raw({ severity: "P1", line: 44, title: "Idempotency key regenerated on retry" })] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ severity: "P1", line: 44, title: "Idempotency key regenerated on retry", reviewers: ["claude", "opencode"] });
    // The other reviewer's wording is kept, not lost.
    expect(merged[0]!.body).toContain("claude: Retry drops the idempotency key on the second attempt");
  });

  it("keeps findings apart when the files, the lines or the subjects differ", () => {
    const merged = mergeFindings([
      { reviewer: "claude", findings: [raw(), raw({ path: "src/other.ts" })] },
      {
        reviewer: "opencode",
        findings: [raw({ line: 90 }), raw({ title: "Unbounded memory growth in the log buffer" })],
      },
    ]);
    expect(merged).toHaveLength(4);
    expect(merged.every((finding) => finding.reviewers.length === 1)).toBe(true);
  });

  it("never merges two findings of one reviewer, and sorts the worst first", () => {
    const merged = mergeFindings([
      { reviewer: "claude", findings: [raw({ severity: "P3" }), raw({ severity: "P1", line: 43 })] },
    ]);
    expect(merged.map((finding) => finding.severity)).toEqual(["P1", "P3"]);
  });
});

describe("commentableLines", () => {
  it("takes the added and context lines of every hunk, never a removed one", () => {
    const patch = [
      "@@ -10,4 +10,5 @@ function a() {",
      " context 10",
      "-removed",
      "+added 11",
      "+added 12",
      " context 13",
      "\\ No newline at end of file",
      "@@ -40,2 +41,2 @@",
      " context 41",
      "+added 42",
    ].join("\n");
    expect([...commentableLines(patch)].sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 41, 42]);
  });
});

describe("placeFindings", () => {
  const finding = (over: Partial<Finding>): Finding => ({ ...raw(), reviewers: ["claude"], ...over });
  it("puts a finding on a diff line inline, and anything else in the body", () => {
    const patches = new Map([["src/sync/queue.ts", "@@ -40,2 +40,3 @@\n a\n+b\n c"]]);
    const { inline, outside } = placeFindings(
      [finding({ line: 41 }), finding({ line: 99 }), finding({ line: null }), finding({ path: "src/untouched.ts" })],
      patches,
    );
    expect(inline.map((entry) => entry.line)).toEqual([41]);
    expect(outside).toHaveLength(3);
  });
});

describe("comments", () => {
  const finding: Finding = { ...raw(), severity: "P1", reviewers: ["claude", "opencode"] };
  const panel = [{ name: "claude", model: "claude-opus-5-5" }, { name: "opencode", model: "opencode-go/deepseek-v4.1-flash" }];

  it("opens with the badge and title, signs it with every reviewer and its model, and carries the marker", () => {
    const body = commentBody(finding, panel);
    expect(body.split("\n")[0]).toBe(`![P1 Badge](https://img.shields.io/badge/P1-red?style=flat) **${finding.title}**`);
    // Read the way ralph reads Codex's threads: the same priority and headline.
    expect(priorityOf(body)).toBe("P1");
    expect(titleOf(body)).toBe(finding.title);
    expect(body).toContain("Found by claude (`claude-opus-5-5`) · opencode (`opencode-go/deepseek-v4.1-flash`) — reviewers agree.");
    expect(markerOf(body)).toBe(findingKey(finding));
  });

  it("knows a finding already posted, by its key or by our own comment near the same line saying the same thing", () => {
    const ours = { path: finding.path, line: 40, body: commentBody({ ...finding, title: "Retry drops the idempotency key" }, panel) };
    expect(alreadyPosted(finding, [ours], new Set())).toBe(true);
    expect(alreadyPosted(finding, [], new Set([findingKey(finding)]))).toBe(true);
    // A person's comment saying the same thing is not ours: it does not stop a post.
    expect(alreadyPosted(finding, [{ ...ours, body: `**P1** ${finding.title}` }], new Set())).toBe(false);
    expect(alreadyPosted(finding, [{ ...ours, line: 200 }], new Set())).toBe(false);
  });

  it("summarises who reviewed, who did not finish, and the findings with no line in the diff", () => {
    const body = reviewBody({
      head: "a".repeat(40),
      runs: [
        { name: "claude", model: "claude-opus-5-5", ok: true, why: null, findings: 2 },
        { name: "opencode", model: "opencode-go/deepseek-v4.1-flash", ok: false, why: "usage limit until 2026-12-09T03:00:00Z", findings: 0 },
      ],
      inline: 1,
      outside: [{ ...finding, line: null, reviewers: ["claude"] }],
      panel,
    });
    expect(body).toContain("advisory, never a required check");
    expect(body).toContain("Reviewed by claude (`claude-opus-5-5`). 1 inline finding.");
    expect(body).toContain("Did not finish: opencode (`opencode-go/deepseek-v4.1-flash`): usage limit until 2026-12-09T03:00:00Z.");
    expect(body).toContain(`- **P1** \`src/sync/queue.ts\` ${finding.title}`);
  });
});

describe("a session's draft", () => {
  const names = ["claude", "opencode"];
  it("is refused with every problem when malformed", () => {
    expect(draftProblems({ nope: [] }, names)).toEqual(["the draft must be a JSON object with a 'findings' array"]);
    expect(draftProblems({ findings: [{ severity: "P4", path: "", line: -1, title: "", body: 1, reviewers: ["gpt"] }] }, names)).toEqual([
      "findings[0].severity must be one of P1, P2, P3",
      "findings[0].path must be a repository path",
      "findings[0].line must be a line number, or null",
      "findings[0].title must be one line of text",
      "findings[0].body must be text",
      "findings[0].reviewers must name the reviewers that made it, from: claude, opencode",
    ]);
  });

  it("is read clean and sorted when it passes", () => {
    const value = { findings: [
      { severity: "P3", path: "./b.ts", line: null, title: "b", body: "", reviewers: ["opencode"] },
      { severity: "P1", path: "a.ts", line: 3, title: "a", body: "x", reviewers: ["claude", "claude", "opencode"] },
    ] };
    expect(draftProblems(value, names)).toEqual([]);
    expect(readDraft(value)).toEqual([
      { severity: "P1", path: "a.ts", line: 3, title: "a", body: "x", reviewers: ["claude", "opencode"] },
      { severity: "P3", path: "b.ts", line: null, title: "b", body: "", reviewers: ["opencode"] },
    ]);
  });
});
