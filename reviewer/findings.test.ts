import { describe, expect, it } from "vitest";

import {
  alreadyPosted,
  badgeOf,
  draftProblems,
  filesTicket,
  findingKey,
  followUpTicket,
  markerFor,
  markerOf,
  mergeFindings,
  normalizePath,
  parseReport,
  readDraft,
  SUMMARY_MAX_CHARS,
  summaryBody,
  summaryEntries,
  ticketToken,
  type RawFinding,
} from "./findings";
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

describe("the summary review", () => {
  const finding: Finding = { ...raw(), severity: "P1", reviewers: ["claude", "opencode"] };
  const panel = [{ name: "claude", model: "claude-opus-5-5" }, { name: "opencode", model: "opencode-go/deepseek-v4.1-flash" }];
  const runs = [
    { name: "claude", model: "claude-opus-5-5", ok: true, why: null, findings: 2 },
    { name: "opencode", model: "opencode-go/deepseek-v4.1-flash", ok: false, why: "usage limit until 2026-12-09T03:00:00Z", findings: 0 },
  ];
  const p3: Finding = { ...raw(), severity: "P3", path: "src/b.ts", line: null, title: "Name the constant", reviewers: ["claude"] };

  it("says it is advisory, who reviewed and who did not, and lists every finding with its badge, place, signers and marker", () => {
    const body = summaryBody({ head: "a".repeat(40), runs, findings: [finding, p3], panel, tickets: new Map([[findingKey(finding), "#12"]]) });
    expect(body).toContain("advisory and non-blocking: nothing here needs an answer, and no merge waits on it");
    expect(body).toContain("Reviewed by claude (`claude-opus-5-5`). 2 findings.");
    expect(body).toContain("Did not finish: opencode (`opencode-go/deepseek-v4.1-flash`): usage limit until 2026-12-09T03:00:00Z.");
    expect(body).toContain(`${badgeOf("P1")} **${finding.title}**`);
    expect(body).toContain("`src/sync/queue.ts:42` · follow-up ticket #12");
    expect(body).toContain(finding.body);
    expect(body).toContain("Found by claude (`claude-opus-5-5`) · opencode (`opencode-go/deepseek-v4.1-flash`) — reviewers agree.");
    // A finding with no line is placed by its file alone, and findings keep the draft's order (P1 first there).
    expect(body).toContain("\n`src/b.ts`\n");
    expect(body.indexOf(finding.title)).toBeLessThan(body.indexOf(p3.title));
    expect(body.split("\n")).toContain(markerFor(findingKey(finding)));
    expect(summaryEntries(body).map((entry) => markerOf(entry.body))).toEqual([findingKey(finding), findingKey(p3)]);
  });

  it("says why findings were not filed, when they were not", () => {
    const body = summaryBody({ head: "a".repeat(40), runs, findings: [finding], panel, ticketsNote: "1 finding was not filed as a ticket: no tracker." });
    expect(body).toContain("1 finding was not filed as a ticket: no tracker.");
    expect(body).not.toContain("follow-up ticket");
  });

  it("knows a finding already posted: by key, in a summary review of ours, or on a legacy comment of ours near the same line", () => {
    const legacy = (title: string): string => `${badgeOf("P1")} **${title}**\n\nbody\n${markerFor(findingKey({ path: finding.path, title }))}`;
    const ours = { path: finding.path, line: 40, body: legacy("Retry drops the idempotency key") };
    expect(markerOf(ours.body)).toBe(findingKey({ path: finding.path, title: "Retry drops the idempotency key" }));
    expect(alreadyPosted(finding, [ours], new Set())).toBe(true);
    expect(alreadyPosted(finding, [], new Set([findingKey(finding)]))).toBe(true);
    const summary = summaryBody({ head: "a".repeat(40), runs, findings: [p3, finding], panel });
    expect(alreadyPosted(finding, summaryEntries(summary), new Set())).toBe(true);
    expect(alreadyPosted(finding, summaryEntries(summaryBody({ head: "a".repeat(40), runs, findings: [p3], panel })), new Set())).toBe(false);
    // A person's comment saying the same thing is not ours: it does not stop a post.
    expect(alreadyPosted(finding, [{ ...ours, body: `**P1** ${finding.title}` }], new Set())).toBe(false);
    expect(alreadyPosted(finding, [{ ...ours, line: 200 }], new Set())).toBe(false);
  });

  it("reads each entry of a summary back with its place, title and marker, a follow-up ticket after the place included", () => {
    const body = summaryBody({ head: "a".repeat(40), runs, findings: [finding, p3], panel, tickets: new Map([[findingKey(finding), "#12"]]) });
    expect(summaryEntries(body)).toEqual([
      { path: "src/sync/queue.ts", line: 42, body: `${badgeOf("P1")} **${finding.title}**\n${markerFor(findingKey(finding))}`, filed: true },
      { path: "src/b.ts", line: null, body: `${badgeOf("P3")} **${p3.title}**\n${markerFor(findingKey(p3))}`, filed: false },
    ]);
    // A body that is not ours lists nothing.
    expect(summaryEntries("LGTM\n\n`src/a.ts:3`")).toEqual([]);
  });

  it("knows a reworded finding near its old line in a summary review of ours", () => {
    const posted: Finding = { ...finding, path: "src/q.ts", line: 42, title: "Retry drops the idempotency key" };
    const reworded: Finding = { ...posted, line: 43, title: "Idempotency key dropped on retry" };
    expect(findingKey(reworded)).not.toBe(findingKey(posted));
    const summary = summaryBody({ head: "a".repeat(40), runs, findings: [posted], panel, tickets: new Map([[findingKey(posted), "#12"]]) });
    expect(alreadyPosted(reworded, summaryEntries(summary), new Set())).toBe(true);
    expect(alreadyPosted({ ...reworded, line: 90 }, summaryEntries(summary), new Set())).toBe(false);
  });

  it("stays under GitHub's body limit with many long findings, shrinking each scenario and keeping every marker", () => {
    const many: Finding[] = Array.from({ length: 80 }, (_, index) => ({
      ...finding,
      line: index + 1,
      title: `Finding number ${index} about subject${index}`,
      body: "x".repeat(4000),
    }));
    const body = summaryBody({ head: "a".repeat(40), runs, findings: many, panel });
    expect(body.length).toBeLessThan(65_536);
    expect(body.length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    for (const entry of many) {
      expect(body).toContain(markerFor(findingKey(entry)));
      expect(body).toContain(`**${entry.title}**`);
    }
    expect(body).toContain("x…");
    // A summary that fits is left whole.
    expect(summaryBody({ head: "a".repeat(40), runs, findings: many.slice(0, 2), panel })).toContain("x".repeat(4000));
  });
});

describe("which findings are filed as a ticket (#1424)", () => {
  const runs = [
    { name: "claude", runner: "claude" },
    { name: "deepseek", runner: "opencode" },
    { name: "glm", runner: "opencode" },
  ];
  it.each<[string, Finding["severity"], string[], boolean]>([
    ["a P1 from claude alone", "P1", ["claude"], true],
    // Named apart from its runner: the rule reads the run, not the name.
    ["a P1 from an opencode reviewer alone", "P1", ["deepseek"], false],
    ["a P1 naming one opencode reviewer twice", "P1", ["deepseek", "deepseek"], false],
    ["a P1 from two opencode reviewers", "P1", ["deepseek", "glm"], true],
    ["a P1 whose reviewer has no run", "P1", ["gone"], true],
    ["a P2 from two reviewers", "P2", ["claude", "deepseek"], true],
    ["a P2 from one reviewer", "P2", ["claude"], false],
    ["a P2 naming one reviewer twice", "P2", ["claude", "claude"], false],
    ["a P3 from one reviewer", "P3", ["claude"], false],
    ["a P3 from two reviewers", "P3", ["claude", "deepseek"], false],
  ])("%s", (_, severity, reviewers, filed) => {
    expect(filesTicket({ severity, reviewers }, runs)).toBe(filed);
  });
});

describe("a finding's follow-up ticket", () => {
  it("names the pull request, the head, the finding and who found it, and ends with its one-word token", () => {
    const finding: Finding = { ...raw(), severity: "P1", reviewers: ["claude"] };
    const ticket = followUpTicket(finding, { repo: "example-org/acme-app", pr: 7, head: "a".repeat(40), panel: [{ name: "claude", model: "claude-opus-5-5" }] });
    expect(ticket.token).toBe(ticketToken("example-org/acme-app", 7, findingKey(finding)));
    expect(ticket.token).toBe(`ralphreviewerexampleorgacmeapppr7k${findingKey(finding)}end`);
    expect(ticket.token).toMatch(/^[a-z0-9]+$/);
    expect(ticket.title).toBe(`reviewer P1 on PR #7: ${finding.title}`);
    expect(ticket.body).toContain("https://github.com/example-org/acme-app/pull/7");
    expect(ticket.body).toContain("a".repeat(40));
    expect(ticket.body).toContain("`src/sync/queue.ts:42`");
    expect(ticket.body).toContain("Found by claude (`claude-opus-5-5`).");
    expect(ticket.body.endsWith(`<!-- ${ticket.token} -->`)).toBe(true);
    // The severity is said, and is no part of the token: a changed one adopts the ticket already filed.
    const p2 = followUpTicket({ ...finding, severity: "P2" }, { repo: "example-org/acme-app", pr: 7, head: "a".repeat(40), panel: [] });
    expect(p2.title).toBe(`reviewer P2 on PR #7: ${finding.title}`);
    expect(p2.body).toContain("found a P2 on https://github.com/example-org/acme-app/pull/7");
    expect(p2.token).toBe(ticket.token);
    expect(followUpTicket({ ...finding, title: "x".repeat(300) }, { repo: "r/r", pr: 7, head: "a", panel: [] }).title.length).toBeLessThanOrEqual(120);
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
