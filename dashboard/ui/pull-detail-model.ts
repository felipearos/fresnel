/**
 * The PR tab's model: the unified diff cut into files, hunks and numbered
 * lines for the Code tab, review threads matched to the line they sit on, the
 * checks summed up, a label's colour made readable, and what a header may say
 * before or without its read. Pure: the component (`pull-detail.tsx`) reads
 * the PR and its patch and hands them here.
 */
import { discountLeftoverRules } from "../check-reading";
import type { PullCheckView, PullDetailView, PullRowView, PullThreadView } from "../contracts";
import type { Repositories } from "./repositories";

/* ----------------------------------------------------------------- headers */

export type PullHeaderStatus = "open" | "draft" | "merged" | "closed";

/**
 * The status the PR header's badge names. The full read wins over the row,
 * which may be older; the row is in the open list, so on its own it says open
 * or draft. Null with neither: nothing was read, so no badge may claim "Open".
 */
export function pullHeaderStatus(detail: Pick<PullDetailView, "status" | "draft"> | null, row: Pick<PullRowView, "draft"> | null): PullHeaderStatus | null {
  if (detail !== null && detail.status !== "open") return detail.status;
  const open = detail ?? row;
  if (open === null) return null;
  return open.draft ? "draft" : "open";
}

/**
 * A PR's or ticket's header title. Null means draw the skeleton, only while
 * the first read is out (`pending`): once it settled without a title, `ref`
 * (the number as its tracker spells it) stands in, since a skeleton would
 * promise a title that is not coming.
 */
export function headerTitle(title: string | null, pending: boolean, ref: string): string | null {
  // `||`: the adapters answer "" for a title they could not find, and that would draw an empty header.
  return title || (pending ? null : ref);
}

/* -------------------------------------------------------------------- diff */

export type DiffLineKind = "context" | "add" | "del" | "note";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** Its number in the old file; null on an added line or a note. */
  old: number | null;
  /** Its number in the new file; null on a removed line or a note. */
  new: number | null;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export type DiffFileStatus = "added" | "deleted" | "renamed" | "modified";

export interface DiffFile {
  /** The path it has after the change (before it, for a deleted file). */
  path: string;
  /** Its old path, for a rename. */
  from: string | null;
  status: DiffFileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/**
 * A path as git writes it: plain, or quoted with C-style escapes when it holds
 * a quote, a control character or (with the default `core.quotePath`) any
 * non-ASCII byte, as octal: `"caf\303\251.ts"` is `café.ts`.
 */
export function unquote(path: string): string {
  const match = /^"(.*)"$/.exec(path);
  if (match === null) return path;
  const bytes: number[] = [];
  const body = match[1]!;
  const NAMED: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };
  for (let at = 0; at < body.length; at++) {
    const char = body[at]!;
    if (char !== "\\") {
      bytes.push(...new TextEncoder().encode(char));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(body.slice(at + 1));
    if (octal !== null) {
      bytes.push(parseInt(octal[0], 8));
      at += 3;
    } else {
      const next = body[at + 1] ?? "";
      bytes.push(NAMED[next] ?? next.charCodeAt(0));
      at += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
const strip = (path: string): string => unquote(path).replace(/^[ab]\//, "");

/** A `git diff` / `gh pr diff` patch as files, in patch order. Anything it cannot place is skipped, never thrown. */
export function parseDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git (\S+|"(?:[^"\\]|\\.)+") (\S+|"(?:[^"\\]|\\.)+")$/.exec(line);
      const path = match ? strip(match[2]!) : line.slice("diff --git ".length);
      file = { path, from: null, status: "modified", binary: false, additions: 0, deletions: 0, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (file === null) continue;
    if (hunk === null) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("rename from ")) {
        file.status = "renamed";
        file.from = unquote(line.slice("rename from ".length));
      } else if (line.startsWith("rename to ")) file.path = unquote(line.slice("rename to ".length));
      else if (line.startsWith("Binary files ")) file.binary = true;
      else if (line.startsWith("--- ") && file.status === "deleted") file.path = strip(line.slice(4));
    }
    const header = HUNK.exec(line);
    if (header !== null) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (hunk === null) continue;
    if (line.startsWith("+")) {
      hunk.lines.push({ kind: "add", text: line.slice(1), old: null, new: newLine++ });
      file.additions++;
    } else if (line.startsWith("-")) {
      hunk.lines.push({ kind: "del", text: line.slice(1), old: oldLine++, new: null });
      file.deletions++;
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ kind: "context", text: line.slice(1), old: oldLine++, new: newLine++ });
    } else if (line.startsWith("\\")) {
      hunk.lines.push({ kind: "note", text: line.slice(1).trim(), old: null, new: null });
    }
    // A blank line ends the patch or separates files; nothing to draw.
  }
  return files;
}

/** Where a thread sits in a file's diff: a removed line by its old number, any other by its new one. */
export const threadSlot = (side: PullThreadView["side"], line: number): string => `${side}:${line}`;

/** The review threads that sit on a file, keyed by `threadSlot`. Outdated or unplaced ones are kept apart. */
export function threadsByLine(threads: readonly PullThreadView[], path: string): { placed: Map<string, PullThreadView[]>; loose: PullThreadView[] } {
  const placed = new Map<string, PullThreadView[]>();
  const loose: PullThreadView[] = [];
  for (const thread of threads) {
    if (thread.path !== path) continue;
    if (thread.outdated || thread.line === null) {
      loose.push(thread);
      continue;
    }
    const slot = threadSlot(thread.side, thread.line);
    placed.set(slot, [...(placed.get(slot) ?? []), thread]);
  }
  return { placed, loose };
}

/** A path split for display: its folder, dimmed, and its file name. */
export function splitPath(path: string): { dir: string; name: string } {
  const at = path.lastIndexOf("/");
  return at < 0 ? { dir: "", name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) };
}

/* --------------------------------------------------------------- tickets */

/** The PR numbers a tracker's links name on this repository; other repositories' links are left out. */
export function pullNumbersOf(urls: readonly string[], repoUrl: string | null): number[] {
  const numbers: number[] = [];
  for (const url of urls) {
    const match = /^(.*)\/pull\/(\d+)(?:[/?#].*)?$/.exec(url);
    if (match === null) continue;
    if (repoUrl !== null && match[1]!.toLowerCase() !== repoUrl.toLowerCase()) continue;
    numbers.push(Number(match[2]));
  }
  return numbers;
}

/** The same across a project's repositories (#925): each pull request with its repository's key, absent for home. */
export function pullsNamed(urls: readonly string[], repoUrl: string | null, repos: Repositories): { number: number; repo?: string }[] {
  // With several repositories, a link that cannot be told to be home's is not claimed for it.
  const home = repos.length > 1 && repoUrl === null ? [] : pullNumbersOf(urls, repoUrl).map((number) => ({ number }));
  const away = repos.flatMap(({ key, home: isHome, url }) => (isHome || url === null ? [] : pullNumbersOf(urls, url).map((number) => ({ number, repo: key }))));
  return [...home, ...away];
}

/* ------------------------------------------------------------------ checks */

export interface CheckTally {
  pass: number;
  fail: number;
  pending: number;
  /** Skipped or neutral: ran, decided nothing. */
  other: number;
}

/** The checks counted as the PR's standing counts them: a merge queue's leftover rule is not failing here, though the list shows it so. */
export function tallyChecks(checks: readonly PullCheckView[]): CheckTally {
  const tally: CheckTally = { pass: 0, fail: 0, pending: 0, other: 0 };
  for (const { reading } of discountLeftoverRules(checks.map((check) => ({ name: check.name, reading: check.result })))) {
    if (reading === "pass") tally.pass++;
    else if (reading === "fail") tally.fail++;
    else if (reading === "pending") tally.pending++;
    else tally.other++;
  }
  return tally;
}

/** One line for the checks: what failed or runs first, as an operator reads it. */
export function checksLine(tally: CheckTally): string {
  const total = tally.pass + tally.fail + tally.pending + tally.other;
  if (total === 0) return "No checks reported";
  const parts: string[] = [];
  if (tally.fail > 0) parts.push(`${tally.fail} failing`);
  if (tally.pending > 0) parts.push(`${tally.pending} running`);
  if (tally.pass > 0) parts.push(`${tally.pass} passed`);
  if (tally.other > 0) parts.push(`${tally.other} skipped`);
  return parts.join(", ");
}

/** How long a check ran, `1m 20s`; null while it runs or when GitHub did not say. */
export function checkDuration(check: Pick<PullCheckView, "startedAt" | "completedAt">): string | null {
  if (check.startedAt === null || check.completedAt === null) return null;
  const ms = Date.parse(check.completedAt) - Date.parse(check.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/* ------------------------------------------------------------------ labels */

/**
 * A GitHub label's look from its hex colour: a tinted background and a border
 * in the colour, with text dark or light by the colour's luminance, so a pale
 * label stays legible in light mode and a dark one in dark mode.
 */
export function labelStyle(color: string | null): { backgroundColor: string; borderColor: string; color: string } | null {
  if (color === null || !/^[0-9a-f]{6}$/i.test(color)) return null;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return {
    backgroundColor: `rgb(${r} ${g} ${b} / 0.18)`,
    borderColor: `rgb(${r} ${g} ${b} / 0.45)`,
    // Mixed toward the foreground so the text reads on the tint in both themes.
    color: luminance > 0.6 ? `color-mix(in oklab, rgb(${r} ${g} ${b}) 45%, var(--foreground))` : `color-mix(in oklab, rgb(${r} ${g} ${b}) 70%, var(--foreground))`,
  };
}

/* ---------------------------------------------------------------- comments */

/** A GitHub login as people say it: `mergify[bot]` is `mergify`. */
export const displayLogin = (login: string): string => login.replace(/\[bot\]$/, "");

/** Bodies longer than this start folded, with a "Show more". */
export const FOLD_CHARS = 600;

/** Whether a body is long enough to start folded: by length, or by line count. */
export const foldsAt = (body: string): boolean => body.length > FOLD_CHARS || body.split("\n").length > 14;

/** The avatar GitHub serves for a login; bots and apps by their app slug. */
export const avatarUrl = (login: string): string => `https://github.com/${encodeURIComponent(displayLogin(login))}.png?size=48`;

/**
 * What a comment shows once its HTML comments are gone: the loops leave
 * machine markers as `<!-- ralph:… -->`, which GitHub and the Markdown
 * renderer both hide, so a comment holding only markers shows nothing.
 */
export function visibleText(body: string): string {
  return body.replace(/<!--[\s\S]*?-->/g, "").trim();
}
