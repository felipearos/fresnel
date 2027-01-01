/**
 * The reviewer's findings, as text in and text out (loggd#3618): reading one
 * reviewer's report, merging the findings two reviewers agree on, telling
 * which were already posted, deciding which are filed as a follow-up ticket
 * (#1424), and writing the summary review and that ticket (#347).
 *
 * Pure on purpose. Every reviewer is a different model on a different harness,
 * so the one thing that can be relied on is the text it returns; everything
 * the gate and the session do with that text is decided here, where a test
 * can drive it with no model, no `gh` and no git.
 */
import { createHash } from "node:crypto";

import { SEVERITIES, type Finding, type ReviewerRun, type Severity } from "./store";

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
 * The key a posted finding is remembered by, so a second draft of the
 * head does not post it again: its file and its title's words, which survive the lines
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

/**
 * A finding already on the pull request: a legacy inline review comment as
 * GitHub returns it, or one entry of our summary review read back by
 * {@link summaryEntries}.
 */
export interface ExistingComment {
  path: string;
  line: number | null;
  body: string;
  /** Does our summary's entry name the follow-up ticket it was filed as? Absent on a legacy inline comment, which never says. */
  filed?: boolean;
}

const BADGE_LINE = /^!\[P[1-3] Badge\]\([^)]*\) \*\*/;

/** A summary entry's place line: `` `path:line` `` or `` `path` ``, maybe followed by ` · follow-up ticket #12`. */
const PLACE_LINE = /^`(.+?)(?::(\d+))?`( · follow-up ticket .*)?(?: · .*)?$/;

/**
 * Every finding a summary review of ours lists, read back as an existing
 * comment: its place, and a body whose first line is the badge and bold title
 * and which carries the entry's marker. So the near-line, same-subject rule
 * that catches a reworded finding on a legacy inline comment catches it in a
 * summary too, and a reworded finding is neither posted nor filed twice. A body
 * that is not ours reads as no entries.
 */
export function summaryEntries(body: string): ExistingComment[] {
  const entries: ExistingComment[] = [];
  let current: { title: string; path: string | null; line: number | null; filed: boolean } | null = null;
  for (const line of body.split("\n")) {
    if (BADGE_LINE.test(line)) {
      current = { title: line, path: null, line: null, filed: false };
      continue;
    }
    if (current === null) continue;
    const place = current.path === null ? PLACE_LINE.exec(line.trim()) : null;
    if (place !== null) {
      current.path = place[1]!;
      current.line = place[2] === undefined ? null : Number(place[2]);
      current.filed = place[3] !== undefined;
      continue;
    }
    if (markerOf(line) !== null) {
      if (current.path !== null) entries.push({ path: current.path, line: current.line, body: `${current.title}\n${line.trim()}`, filed: current.filed });
      current = null;
    }
  }
  return entries;
}

/**
 * Was this finding already posted? Its key in the record, or on one of our
 * existing comments (legacy inline ones, and the entries of our summary
 * reviews) — or one of those on the same file, near the same line, saying the
 * same thing: a reviewer rewording its title in a second draft must not post
 * it twice.
 */
export function alreadyPosted(finding: Finding, existing: readonly ExistingComment[], postedKeys: ReadonlySet<string>): boolean {
  return postedKeys.has(findingKey(finding)) || postedAs(finding, existing).length > 0;
}

/**
 * Was this finding posted with no ticket (#1424)? A P1 from OpenCode alone, or
 * a P2 from one reviewer, is only commented; when a second review (a pull request
 * closed and reopened) agrees on it, being posted already must not keep it from its ticket. Only our summary
 * entries can say that, so a legacy comment, or no entry at all, is false.
 */
export function postedUnfiled(finding: Finding, existing: readonly ExistingComment[]): boolean {
  const entries = postedAs(finding, existing);
  return entries.length > 0 && entries.every((entry) => entry.filed === false);
}

/** The comments on the pull request that already say this finding. */
function postedAs(finding: Finding, existing: readonly ExistingComment[]): ExistingComment[] {
  const own = findingKey(finding);
  const title = words(finding.title);
  return existing.filter((comment) => {
    const key = markerOf(comment.body);
    if (key === null) return false;
    if (key === own) return true;
    if (normalizePath(comment.path) !== finding.path) return false;
    if (finding.line !== null && comment.line !== null && Math.abs(comment.line - finding.line) > NEAR_LINES) return false;
    // The badge image's words (P1, Badge, shields…) are not the subject's.
    const firstLine = (comment.body.split("\n")[0] ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "");
    return overlap(title, words(firstLine)) >= 0.5;
  });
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
 * (`![P1 Badge](…shields.io/badge/P1-…)`), so whatever reads Codex's reviews
 * — `review/review-threads.ts`'s `priorityOf` and `titleOf`, a project's
 * skills — reads ours the same way (loggd#3618).
 */
export const badgeOf = (severity: Finding["severity"]): string =>
  `![${severity} Badge](https://img.shields.io/badge/${severity}-${BADGE_COLOR[severity]}?style=flat)`;

const placeOf = (finding: Pick<Finding, "path" | "line">): string =>
  finding.line === null ? `\`${finding.path}\`` : `\`${finding.path}:${finding.line}\``;

/** Longest summary review body: under GitHub's 65,536-character limit, with room to spare. */
export const SUMMARY_MAX_CHARS = 60_000;

/** How one reviewer's run reads in a review summary. */
export interface RunLine {
  name: string;
  model: string;
  ok: boolean;
  why: string | null;
  findings: number;
}

/**
 * The review's one body, every fresh finding in it (#347). A body-only
 * COMMENT review opens no review thread, and a thread is what a merge rule
 * waits on: the reviewer is advisory, so nothing it says may hold a green
 * pull request. Each finding carries its badge, bold title, place, scenario,
 * signers and its hidden marker on a line of its own, so a retry after a
 * failed post reads it back and never posts it twice. `tickets` names the follow-up
 * ticket a finding was filed as, by finding key; `ticketsNote` says why the
 * findings {@link filesTicket} picks were not filed, when they were not.
 */
export function summaryBody(options: {
  head: string;
  runs: readonly RunLine[];
  findings: readonly Finding[];
  panel: readonly Signer[];
  tickets?: ReadonlyMap<string, string>;
  ticketsNote?: string | null;
}): string {
  const ran = options.runs.filter((run) => run.ok);
  const failed = options.runs.filter((run) => !run.ok);
  const count = options.findings.length;
  const lines = [
    `**Ralph reviewer** on \`${options.head.slice(0, 7)}\` — advisory and non-blocking: nothing here needs an answer, and no merge waits on it.`,
    "",
    `Reviewed by ${ran.map((run) => `${run.name} (\`${run.model}\`)`).join(" · ") || "nobody"}. ${count} finding${count === 1 ? "" : "s"}.`,
  ];
  if (failed.length > 0) {
    lines.push("", `Did not finish: ${failed.map((run) => `${run.name} (\`${run.model}\`): ${run.why ?? "failed"}`).join("; ")}.`);
  }
  if (options.ticketsNote) lines.push("", options.ticketsNote);
  const render = (scenario: (finding: Finding) => string): string => {
    const out = [...lines];
    for (const finding of options.findings) {
      const key = findingKey(finding);
      const ticket = options.tickets?.get(key);
      const agreed = finding.reviewers.length > 1 ? " — reviewers agree" : "";
      out.push(
        "",
        "---",
        "",
        `${badgeOf(finding.severity)} **${finding.title.replace(/\*/g, "")}**`,
        "",
        `${placeOf(finding)}${ticket === undefined ? "" : ` · follow-up ticket ${ticket}`}`,
        "",
        scenario(finding),
        "",
        `<sub>Found by ${signature(finding, options.panel)}${agreed}.</sub>`,
        markerFor(key),
      );
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n");
  };
  const full = render((finding) => finding.body);
  if (full.length <= SUMMARY_MAX_CHARS) return full;
  // GitHub refuses a review body past 65,536 characters, and a refused post
  // is retried every poll. Shrink every scenario evenly rather than drop a
  // finding: each keeps its badge, title, place and marker, which are what
  // the next poll reads back.
  // Measured with a one-character scenario: an empty one would collapse its
  // blank lines and undercount what every entry costs around it.
  const fixed = render(() => "x").length - options.findings.length;
  const each = Math.min(BODY_MAX_CHARS, Math.floor(Math.max(0, SUMMARY_MAX_CHARS - fixed) / Math.max(1, options.findings.length)));
  return render((finding) => (finding.body.length <= each ? finding.body : each < 2 ? "" : cut(finding.body, each)));
}

/** The runner whose P1 needs a second reviewer before it is worth a ticket. */
const UNTRUSTED_ALONE_RUNNER = "opencode";

/**
 * Is this finding filed as a follow-up ticket, or left in the review's comment
 * only (#1424)? A ticket costs a triager's turn and maybe a coder's, so it
 * takes a finding likely to be real: a P2 two different reviewers reported, or
 * a P1, unless OpenCode alone reported it. A P1 whose only reviewer has no run
 * in the draft is filed: a gap in the record must not hide a serious bug.
 */
export function filesTicket(finding: Pick<Finding, "severity" | "reviewers">, runs: readonly Pick<ReviewerRun, "name" | "runner">[]): boolean {
  const names = [...new Set(finding.reviewers)];
  if (finding.severity === "P3") return false;
  if (names.length > 1) return true;
  if (finding.severity === "P2") return false;
  return runs.find((run) => run.name === names[0])?.runner !== UNTRUSTED_ALONE_RUNNER;
}

/**
 * The search token a finding's follow-up ticket carries: one word of letters and
 * digits, as `Tracker.findByBodyMarker` asks, so a retry after a failed post
 * adopts the ticket it already filed instead of filing a second. The repo is
 * in it, as in `verifier/report.ts`'s `fixMarker`: two repositories filing
 * into one tracker each have a pull request #7.
 */
export const ticketToken = (repo: string, pr: number, key: string): string =>
  `ralphreviewer${repo.toLowerCase().replace(/[^a-z0-9]/g, "")}pr${pr}k${key}end`;

/** Longest follow-up ticket title. */
const TICKET_TITLE_CHARS = 120;

/** The follow-up ticket a finding is filed as: its severity, the finding, where it was found, and the token at the end. */
export function followUpTicket(
  finding: Finding,
  options: { repo: string; pr: number; head: string; panel: readonly Signer[] },
): { title: string; body: string; token: string } {
  const token = ticketToken(options.repo, options.pr, findingKey(finding));
  const title = cut(oneLine(`reviewer ${finding.severity} on PR #${options.pr}: ${finding.title}`), TICKET_TITLE_CHARS);
  const body = [
    `The ralph reviewer found a ${finding.severity} on https://github.com/${options.repo}/pull/${options.pr} at head \`${options.head}\`.`,
    "",
    `**${finding.title.replace(/\*/g, "")}**`,
    "",
    placeOf(finding),
    "",
    finding.body,
    "",
    `Found by ${signature(finding, options.panel)}.`,
    "",
    `<!-- ${token} -->`,
  ].join("\n").replace(/\n{3,}/g, "\n\n");
  return { title, body, token };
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
