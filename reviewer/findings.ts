/**
 * The reviewer's findings, as text in and text out (loggd#3618): reading one
 * reviewer's report, merging the findings two reviewers agree on, telling
 * which lines of a pull request GitHub will take an inline comment on, and
 * writing the comments.
 *
 * Pure on purpose. Every reviewer is a different model on a different harness,
 * so the one thing that can be relied on is the text it returns; everything
 * the gate and the session do with that text is decided here, where a test
 * can drive it with no model, no `gh` and no git.
 */
import { createHash } from "node:crypto";

import { SEVERITIES, type Finding, type Severity } from "./store";

/** Most findings taken from one reviewer's report: a flood is noise, and the worst come first. */
export const MAX_FINDINGS_PER_REVIEWER = 12;

/** Longest title kept; a comment's first line is scanned, not read. */
export const TITLE_MAX_CHARS = 160;

/** Longest body kept per finding. */
export const BODY_MAX_CHARS = 4000;

/** The marker every comment this role posts carries, so a later pass knows its own. */
export const MARKER_PREFIX = "ralph-reviewer";

/** A finding as one reviewer reported it, before merging. */
export interface RawFinding {
  severity: Severity;
  path: string;
  line: number | null;
  title: string;
  body: string;
}

export type ParsedReport = { ok: true; findings: RawFinding[]; dropped: number } | { ok: false; why: string };

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** `./a`, `a/x` and `b/x` (diff prefixes) and a leading slash all name the same repository path. */
export function normalizePath(path: string): string {
  let out = path.trim().replace(/\\/g, "/");
  out = out.replace(/^\.\//, "").replace(/^\/+/, "");
  if (/^[ab]\//.test(out)) out = out.slice(2);
  return out;
}

function severityOf(value: unknown): Severity | null {
  if (typeof value !== "string") return null;
  const match = /^\s*\**\s*(P[1-3])\b/i.exec(value);
  return match ? (match[1]!.toUpperCase() as Severity) : null;
}

function lineOf(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  const number = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof number === "number" && Number.isInteger(number) && number >= 1) return number;
  return undefined;
}

/**
 * The last fenced JSON block of a report holding a `findings` array, as the
 * brief asks every reviewer to end with. The last, not the first: a reviewer
 * may quote JSON from the code it read before it answers.
 */
function findingsBlock(report: string): unknown {
  const fences = [...report.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/g)].map((match) => match[1]!);
  for (const candidate of fences.reverse()) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { findings?: unknown }).findings)) return parsed;
    } catch {
      // Not JSON; try the one before it.
    }
  }
  return undefined;
}

/**
 * One reviewer's report as findings. A report with no usable block is a
 * failed reviewer — the prose may hold findings, but nothing downstream can
 * place them on a line — and the caller says so in the review's summary.
 * Entries that are malformed are dropped and counted, not fatal: one bad
 * entry must not cost the reviewer its other findings.
 */
export function parseReport(report: string): ParsedReport {
  const block = findingsBlock(report);
  if (block === undefined) return { ok: false, why: "its report ended without the findings JSON block" };
  const entries = (block as { findings: unknown[] }).findings;
  const findings: RawFinding[] = [];
  let dropped = 0;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) {
      dropped += 1;
      continue;
    }
    const raw = entry as Record<string, unknown>;
    const severity = severityOf(raw.severity);
    const path = typeof raw.path === "string" ? normalizePath(raw.path) : "";
    const line = lineOf(raw.line);
    const title = typeof raw.title === "string" ? cut(oneLine(raw.title), TITLE_MAX_CHARS) : "";
    const body = typeof raw.body === "string" ? cut(raw.body.trim(), BODY_MAX_CHARS) : "";
    if (severity === null || path === "" || line === undefined || title === "") {
      dropped += 1;
      continue;
    }
    findings.push({ severity, path, line, title, body });
  }
  findings.sort(bySeverity);
  if (findings.length > MAX_FINDINGS_PER_REVIEWER) {
    dropped += findings.length - MAX_FINDINGS_PER_REVIEWER;
    findings.length = MAX_FINDINGS_PER_REVIEWER;
  }
  return { ok: true, findings, dropped };
}

const RANK: Record<Severity, number> = { P1: 1, P2: 2, P3: 3 };

function bySeverity(a: { severity: Severity; path: string; line: number | null }, b: { severity: Severity; path: string; line: number | null }): number {
  return RANK[a.severity] - RANK[b.severity] || a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0);
}

const STOP_WORDS = new Set(["the", "a", "an", "is", "are", "of", "to", "in", "on", "for", "and", "or", "when", "not", "be", "it", "this", "that", "with", "can", "may", "if", "at", "by", "as", "from"]);

/** The content words of a text, for telling two phrasings of one finding apart from two findings. */
export function words(text: string): Set<string> {
  return new Set(
    text.toLowerCase().split(/[^a-z0-9_]+/).filter((word) => word.length > 2 && !STOP_WORDS.has(word)),
  );
}

/** Overlap of two word sets, 0..1, over the smaller one: a terse title inside a long one still matches. */
export function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

/** How far apart two reviewers may place one finding and still mean the same lines. */
export const NEAR_LINES = 3;

/** How much two titles must share to be one finding. */
export const SAME_FINDING_OVERLAP = 0.34;

/** Are these two reports the same finding? Same file, nearby lines, and titles that share their words. */
export function sameFinding(a: RawFinding, b: RawFinding): boolean {
  if (a.path !== b.path) return false;
  if ((a.line === null) !== (b.line === null)) return false;
  if (a.line !== null && b.line !== null && Math.abs(a.line - b.line) > NEAR_LINES) return false;
  return overlap(words(a.title), words(b.title)) >= SAME_FINDING_OVERLAP;
}

/**
 * Every reviewer's findings as one list, the ones two reviewers agree on
 * merged into one finding signed by both. Mechanical, so it merges only what
 * is plainly the same — same file, nearby lines, shared title words — and
 * the session refines it (`review.ts draft`). The merged finding keeps the
 * more severe of the two and its wording, and quotes the other title when it
 * differs, so nothing either reviewer said is lost.
 */
export function mergeFindings(byReviewer: ReadonlyArray<{ reviewer: string; findings: readonly RawFinding[] }>): Finding[] {
  const merged: (Finding & { titles: Map<string, string> })[] = [];
  for (const { reviewer, findings } of byReviewer) {
    for (const finding of findings) {
      const twin = merged.find((existing) => !existing.reviewers.includes(reviewer) && sameFinding(existing, finding));
      if (twin === undefined) {
        merged.push({ ...finding, reviewers: [reviewer], titles: new Map([[reviewer, finding.title]]) });
        continue;
      }
      twin.reviewers.push(reviewer);
      twin.titles.set(reviewer, finding.title);
      if (RANK[finding.severity] < RANK[twin.severity]) {
        twin.severity = finding.severity;
        twin.title = finding.title;
        twin.body = finding.body;
        twin.line = finding.line;
      }
    }
  }
  return merged
    .map(({ titles, ...finding }) => {
      const others = [...titles.entries()].filter(([, title]) => title !== finding.title);
      if (others.length === 0) return finding;
      const also = others.map(([name, title]) => `- ${name}: ${title}`).join("\n");
      return { ...finding, body: `${finding.body}\n\nAlso reported as:\n${also}`.trim() };
    })
    .sort(bySeverity);
}

/**
 * The key a posted finding is remembered by, so the next head's review does
 * not post it again: its file and its title's words, which survive the lines
 * moving under it.
 */
export function findingKey(finding: Pick<Finding, "path" | "title">): string {
  const title = [...words(finding.title)].sort().join(" ");
  return createHash("sha256").update(`${finding.path}\n${title}`).digest("hex").slice(0, 16);
}

export const markerFor = (key: string): string => `<!-- ${MARKER_PREFIX}:${key} -->`;

const MARKER = new RegExp(`<!-- ${MARKER_PREFIX}:([0-9a-f]{16}) -->`);

/** The finding key a posted comment carries, or null for a comment this role did not post. */
export function markerOf(body: string): string | null {
  return MARKER.exec(body)?.[1] ?? null;
}

/** A review comment already on the pull request, as GitHub returns it. */
export interface ExistingComment {
  path: string;
  line: number | null;
  body: string;
}

/**
 * Was this finding already posted? Its key on a comment of ours, or one of
 * our comments on the same file, near the same line, saying the same thing —
 * a reviewer rewording its title on the next head must not post it twice.
 */
export function alreadyPosted(finding: Finding, existing: readonly ExistingComment[], postedKeys: ReadonlySet<string>): boolean {
  if (postedKeys.has(findingKey(finding))) return true;
  const title = words(finding.title);
  return existing.some((comment) => {
    const key = markerOf(comment.body);
    if (key === null) return false;
    if (key === findingKey(finding)) return true;
    if (normalizePath(comment.path) !== finding.path) return false;
    if (finding.line !== null && comment.line !== null && Math.abs(comment.line - finding.line) > NEAR_LINES) return false;
    // The badge image's words (P1, Badge, shields…) are not the subject's.
    const firstLine = (comment.body.split("\n")[0] ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "");
    return overlap(title, words(firstLine)) >= 0.5;
  });
}

/**
 * The right-hand lines of a file's patch a review comment may sit on: the
 * added lines and the context lines around them. GitHub refuses an inline
 * comment anywhere else — and refuses the WHOLE review with it — so a finding
 * off these lines goes in the review's body instead.
 */
export function commentableLines(patch: string): Set<number> {
  const lines = new Set<number>();
  let right = 0;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      right = Number(hunk[1]);
      continue;
    }
    if (right === 0) continue;
    if (line.startsWith("-")) continue;
    if (line.startsWith("\\")) continue;
    // `+` added, ` ` context; both are on the right-hand side.
    lines.add(right);
    right += 1;
  }
  return lines;
}

/** Where each finding goes: inline on a line of the diff, or in the review's body. */
export function placeFindings(
  findings: readonly Finding[],
  patches: ReadonlyMap<string, string>,
): { inline: Finding[]; outside: Finding[] } {
  const inline: Finding[] = [];
  const outside: Finding[] = [];
  const cache = new Map<string, Set<number>>();
  for (const finding of findings) {
    const patch = patches.get(finding.path);
    if (patch === undefined || finding.line === null) {
      outside.push(finding);
      continue;
    }
    let lines = cache.get(finding.path);
    if (lines === undefined) {
      lines = commentableLines(patch);
      cache.set(finding.path, lines);
    }
    (lines.has(finding.line) ? inline : outside).push(finding);
  }
  return { inline, outside };
}

/** A panel member as a comment signs it: `opencode (opencode-go/deepseek-v4.1-flash)`. */
export interface Signer {
  name: string;
  model: string;
}

const signature = (finding: Finding, panel: readonly Signer[]): string =>
  finding.reviewers
    .map((name) => {
      const member = panel.find((signer) => signer.name === name);
      return member ? `${name} (\`${member.model}\`)` : name;
    })
    .join(" · ");

const BADGE_COLOR: Readonly<Record<Finding["severity"], string>> = { P1: "red", P2: "orange", P3: "yellow" };

/**
 * A finding's priority badge, spelled as Codex's GitHub connector spells it
 * (`![P1 Badge](…shields.io/badge/P1-…)`), so whatever reads Codex's threads
 * — `review/review-threads.ts`'s `priorityOf` and `titleOf`, a project's
 * skills — reads ours the same way (loggd#3618).
 */
export const badgeOf = (severity: Finding["severity"]): string =>
  `![${severity} Badge](https://img.shields.io/badge/${severity}-${BADGE_COLOR[severity]}?style=flat)`;

/**
 * One inline comment: the badge and the bold title first, so the thread list
 * reads as a list of findings; the reviewers that made it last; the marker
 * hidden.
 */
export function commentBody(finding: Finding, panel: readonly Signer[]): string {
  const agreed = finding.reviewers.length > 1 ? " — reviewers agree" : "";
  return [
    `${badgeOf(finding.severity)} **${finding.title.replace(/\*/g, "")}**`,
    "",
    finding.body,
    "",
    `<sub>Found by ${signature(finding, panel)}${agreed}. Advisory review by the ralph reviewer: reply or resolve this thread.</sub>`,
    markerFor(findingKey(finding)),
  ].join("\n").replace(/\n{3,}/g, "\n\n");
}

/** How one reviewer's run reads in a review summary. */
export interface RunLine {
  name: string;
  model: string;
  ok: boolean;
  why: string | null;
  findings: number;
}

/**
 * The review's body: who reviewed, who could not, and the findings that have
 * no line in the diff to sit on. Short, because the findings are the review.
 */
export function reviewBody(options: {
  head: string;
  runs: readonly RunLine[];
  inline: number;
  outside: readonly Finding[];
  panel: readonly Signer[];
}): string {
  const ran = options.runs.filter((run) => run.ok);
  const failed = options.runs.filter((run) => !run.ok);
  const lines = [
    `**Ralph reviewer** on \`${options.head.slice(0, 7)}\` — advisory, never a required check.`,
    "",
    `Reviewed by ${ran.map((run) => `${run.name} (\`${run.model}\`)`).join(" · ") || "nobody"}. ${options.inline} inline finding${options.inline === 1 ? "" : "s"}.`,
  ];
  if (failed.length > 0) {
    lines.push("", `Did not finish: ${failed.map((run) => `${run.name} (\`${run.model}\`): ${run.why ?? "failed"}`).join("; ")}.`);
  }
  if (options.outside.length > 0) {
    lines.push("", "Findings with no line in this diff:", "");
    for (const finding of options.outside) {
      const at = finding.line === null ? `\`${finding.path}\`` : `\`${finding.path}:${finding.line}\``;
      lines.push(`- **${finding.severity}** ${at} ${finding.title} — ${signature(finding, options.panel)}`);
    }
  }
  return lines.join("\n");
}

/** Is `value` a finding list `review.ts draft` may record? Returns the problems, empty when it is. */
export function draftProblems(value: unknown, panelNames: readonly string[]): string[] {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { findings?: unknown }).findings)) {
    return ["the draft must be a JSON object with a 'findings' array"];
  }
  const problems: string[] = [];
  (value as { findings: unknown[] }).findings.forEach((entry, index) => {
    const at = `findings[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      problems.push(`${at} is not an object`);
      return;
    }
    const raw = entry as Record<string, unknown>;
    if (!(SEVERITIES as readonly unknown[]).includes(raw.severity)) problems.push(`${at}.severity must be one of ${SEVERITIES.join(", ")}`);
    if (typeof raw.path !== "string" || raw.path.trim() === "") problems.push(`${at}.path must be a repository path`);
    if (lineOf(raw.line) === undefined) problems.push(`${at}.line must be a line number, or null`);
    if (typeof raw.title !== "string" || raw.title.trim() === "") problems.push(`${at}.title must be one line of text`);
    if (typeof raw.body !== "string") problems.push(`${at}.body must be text`);
    if (
      !Array.isArray(raw.reviewers) || raw.reviewers.length === 0 ||
      raw.reviewers.some((name) => typeof name !== "string" || !panelNames.includes(name))
    ) {
      problems.push(`${at}.reviewers must name the reviewers that made it, from: ${panelNames.join(", ")}`);
    }
  });
  return problems;
}

/** A draft `draftProblems` accepted, cleaned the way `parseReport` cleans a report. */
export function readDraft(value: unknown): Finding[] {
  return ((value as { findings: Record<string, unknown>[] }).findings).map((raw) => ({
    severity: raw.severity as Severity,
    path: normalizePath(String(raw.path)),
    line: lineOf(raw.line) ?? null,
    title: cut(oneLine(String(raw.title)), TITLE_MAX_CHARS),
    body: cut(String(raw.body).trim(), BODY_MAX_CHARS),
    reviewers: [...new Set(raw.reviewers as string[])],
  })).sort(bySeverity);
}
