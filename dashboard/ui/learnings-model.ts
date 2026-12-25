/**
 * The learnings panel's derivations (#201).
 *
 * The panel answers three questions about the list of things the loops already
 * know: how long is it, which entries keep biting, and which of them is
 * anybody fixing. Loops write these files through the journal publisher and
 * nothing here can edit them, so what matters is reading each entry's shape
 * honestly — and that lives in this file. `.tsx` has no tests, so every
 * decision the panel makes is here.
 */
import type { Dashboard, LearningEntryView, LearningFiledView, LearningFixedView, LearningsSourceView } from "../contracts";

export type LearningScope = "project" | "harness";

/**
 * Where an entry's fix stands, as the panel's chip says it.
 *
 *   - `ticket`: the Fix names an issue. Linked when it is a URL; a bare `#n`
 *     is shown unlinked, since the file does not say whose repository it is.
 *   - `duplicate`: the Fix says this entry is a copy of another.
 *   - `queued`: the Fix still reads `no issue yet`, which the findings filer
 *     turns into a ticket at the next publish or reconciliation.
 *   - `operator`: no ticket, and the Fix names a person's job (an operator, a
 *     human, something done by hand) — not something a ticket would fix.
 *   - `none`: anything else, including no Fix line at all.
 */
export type FixStatus =
  | { kind: "ticket"; label: string; href: string | null }
  | { kind: "duplicate" }
  | { kind: "queued" }
  | { kind: "operator" }
  | { kind: "none" };

/** One open entry as the panel draws it. */
export interface LearningItem {
  /**
   * Unique across both files, for React and for the open/closed state. Never
   * the entry's position: that moves when a loop writes another entry above it.
   */
  key: string;
  /** The entry's `<!-- learning: … -->` slug, or null for an entry written before slugs. */
  slug: string | null;
  scope: LearningScope;
  /** The entry's position in its file: newest first, as the publisher writes them. */
  order: number;
  title: string;
  date: string | null;
  /** Whole days from `date` to the snapshot, or null when undated. */
  ageDays: number | null;
  /** Every sighting: the first, plus each `Seen again`. */
  seenCount: number;
  /** The latest `Seen again`, or null when it was only seen once. */
  lastSeen: string | null;
  /** Seen four times or more: the only count the panel colours. */
  hot: boolean;
  fix: FixStatus;
  /** Change and Verify are both written, so the filer marks its ticket ready-for-agent. */
  readyForCoder: boolean;
  /**
   * The harness can file this entry now: it has a slug, the Seen and
   * Workaround a ticket is written from, and no ticket or duplicate already.
   */
  fileable: boolean;
  seen: string | null;
  workaround: string | null;
  fixText: string | null;
  change: string | null;
  verify: string | null;
  /** The entry in the file on GitHub, or null when the remote is not on GitHub. */
  href: string | null;
}

/** One file's row on the panel. */
export interface LearningsRow {
  scope: LearningScope;
  file: string;
  /** How many entries are open. Zero for a file that is absent. */
  count: number;
  items: LearningItem[];
  fixed: readonly LearningFixedView[];
  /** Where to read the file, or null when the harness remote is not on GitHub. */
  href: string | null;
  /**
   * True when the file is not on the harness's `origin/main` at all. Said
   * apart from `count: 0`, because "nothing learned yet" and "the list is
   * clear" look identical as a number and mean different things — the second
   * is an achievement, the first is a project nobody has written about.
   */
  absent: boolean;
}

export interface LearningsPanelView {
  rows: LearningsRow[];
  /** Both files' open entries added up: the number the panel leads with. */
  total: number;
}

/** A Fix that names a person's job rather than a code change. */
const OPERATOR = /\b(operator|human|person|by hand)\b/i;

/** A GitHub issue or pull request URL anywhere in the Fix. */
const ISSUE_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/(\d+)/;

/** A Fix that leads with `#123` or `owner/repo#123`. */
const ISSUE_REF = /^(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/;

/** A Fix that leads with a tracker key, as Linear and Jira spell a ticket: `POC-538`. Not a longer identifier that only starts like one (`CVE-2024-1234`). */
const TRACKER_KEY = /^([A-Z][A-Z0-9]*-\d+)\b(?!-)/;

/** Where an entry's fix stands; see `FixStatus`. */
export function fixStatus(entry: Pick<LearningEntryView, "fix" | "fixPending">): FixStatus {
  const fix = entry.fix?.trim() ?? "";
  if (fix === "") return { kind: "none" };
  if (/^duplicate\b/i.test(fix)) return { kind: "duplicate" };
  if (entry.fixPending) return { kind: "queued" };
  const url = ISSUE_URL.exec(fix);
  if (url !== null) return { kind: "ticket", label: `#${url[1]}`, href: url[0] };
  const ref = ISSUE_REF.exec(fix);
  if (ref !== null) return { kind: "ticket", label: `#${ref[1]}`, href: null };
  // A Linear or Jira key (`POC-538`, `LED-2051`): a ticket all the same, with no URL to link.
  const key = TRACKER_KEY.exec(fix);
  if (key !== null) return { kind: "ticket", label: key[1]!, href: null };
  if (OPERATOR.test(fix)) return { kind: "operator" };
  return { kind: "none" };
}

/** Whole days between an ISO date and the snapshot's time, never negative. */
function daysSince(date: string | null, nowMs: number): number | null {
  if (date === null) return null;
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at) || Number.isNaN(nowMs)) return null;
  return Math.max(0, Math.floor((nowMs - at) / 86_400_000));
}

/**
 * Each entry's key, in the file's order: its slug, or its title when it has
 * none. Two entries can share either, so a repeat gets a number. The oldest,
 * last in the file, keeps the plain key: counted from the top, a new twin would
 * take over the key of the entry somebody has open.
 */
function entryKeys(entries: readonly LearningEntryView[], scope: LearningScope): string[] {
  const taken = new Set<string>();
  return [...entries]
    .reverse()
    .map((entry) => {
      const plain = `${scope}:${entry.slug ?? `title:${entry.title}`}`;
      let key = plain;
      for (let nth = 2; taken.has(key); nth += 1) key = `${plain}:${nth}`;
      taken.add(key);
      return key;
    })
    .reverse();
}

function item(entry: LearningEntryView, key: string, scope: LearningScope, order: number, fileHref: string | null, nowMs: number): LearningItem {
  const seenAgain = entry.seenAgain;
  const fix = fixStatus(entry);
  return {
    key,
    slug: entry.slug,
    scope,
    order,
    title: entry.title,
    date: entry.date,
    ageDays: daysSince(entry.date, nowMs),
    seenCount: 1 + seenAgain.length,
    lastSeen: seenAgain.at(-1) ?? null,
    hot: seenAgain.length >= 3,
    fix,
    readyForCoder: entry.change !== null && entry.verify !== null,
    fileable: entry.slug !== null && entry.seen !== null && entry.workaround !== null && fix.kind !== "ticket" && fix.kind !== "duplicate",
    seen: entry.seen,
    workaround: entry.workaround,
    fixText: entry.fix,
    change: entry.change,
    verify: entry.verify,
    href: fileHref === null ? null : `${fileHref}#${entry.anchor}`,
  };
}

/** One file's row, or the shape of its absence. */
function row(source: LearningsSourceView, base: string | null, nowMs: number): LearningsRow {
  const href = base === null ? null : `${base}/${source.file}`;
  const keys = entryKeys(source.entries, source.scope);
  return {
    scope: source.scope,
    file: source.file,
    count: source.entries.length,
    items: source.entries.map((entry, index) => item(entry, keys[index]!, source.scope, index, href, nowMs)),
    fixed: source.fixed,
    href,
    absent: !source.present,
  };
}

/**
 * The panel, or null when no adapter supplied the learnings.
 *
 * Null rather than an empty panel, for the reason every other panel here uses
 * it: a read that failed is a question nobody is asking, and drawing "0 open"
 * over it would report a clear list that was never read.
 *
 * A project that opted out is NOT null — its read succeeded and returned the
 * harness's file alone, which is the truth and worth showing.
 */
export function learningsPanel(data: Dashboard): LearningsPanelView | null {
  const read = data.learnings;
  if (read === null || read.sources.length === 0) return null;
  const nowMs = Date.parse(data.generatedAt);
  const rows = read.sources.map((source) => row(source, source.base === undefined ? read.base : source.base, nowMs));
  return { rows, total: rows.reduce((sum, one) => sum + one.count, 0) };
}

/**
 * True when neither file is even on the ref — so the panel says so in a
 * sentence instead of drawing two empty rows.
 */
export function nothingLearned(panel: LearningsPanelView): boolean {
  return panel.total === 0 && panel.rows.every((row) => row.absent);
}

export const NOTHING_LEARNED = "Nothing has been learned yet. Loops write here when a block has a systemic cause.";

/** Which file's entries the list shows. */
export type LearningsFilter = "all" | LearningScope;

/** The rows the filter keeps. */
export function filteredRows(panel: LearningsPanelView, filter: LearningsFilter): LearningsRow[] {
  return filter === "all" ? panel.rows : panel.rows.filter((row) => row.scope === filter);
}

/**
 * The entries to list, both files merged when the filter is `all`: the ones
 * that keep recurring first, since they cost the loops most, then newest by
 * heading date with undated entries last. Ties keep file order (the
 * publisher's newest-first), project before harness.
 */
export function listedItems(panel: LearningsPanelView, filter: LearningsFilter): LearningItem[] {
  const items = filteredRows(panel, filter).flatMap((row) => row.items);
  const scopeRank = (one: LearningItem) => (one.scope === "project" ? 0 : 1);
  const newest = (a: LearningItem, b: LearningItem) => {
    if (a.date !== b.date) {
      if (a.date === null) return 1;
      if (b.date === null) return -1;
      return a.date < b.date ? 1 : -1;
    }
    return scopeRank(a) - scopeRank(b) || a.order - b.order;
  };
  return [...items].sort((a, b) => b.seenCount - a.seenCount || newest(a, b));
}

/**
 * The entry of a key, for the sheet that is open on it. Looked for in both
 * files whatever the filter, so the sheet keeps an entry another tab hides.
 * Null when it is gone, undefined while there is no panel to look in.
 */
export function openItem(panel: LearningsPanelView | null, key: string): LearningItem | null | undefined {
  if (panel === null) return undefined;
  return panel.rows.flatMap((row) => row.items).find((one) => one.key === key) ?? null;
}

export interface LearningsSummary {
  open: number;
  fixed: number;
}

/** The one muted line beside the title, for the rows the filter keeps. */
export function learningsSummary(panel: LearningsPanelView, filter: LearningsFilter): LearningsSummary {
  const rows = filteredRows(panel, filter);
  return {
    open: rows.reduce((sum, row) => sum + row.items.length, 0),
    fixed: rows.reduce((sum, row) => sum + row.fixed.length, 0),
  };
}

/** What a File ticket answered, as the entry then shows it. */
export type FilingOutcome =
  | { kind: "filed"; label: string; href: string }
  | { kind: "queued" }
  | { kind: "problem"; text: string };

/** A filed outcome's label when its URL ends in no number. */
const NO_NUMBER = "ticket";

export function filingOutcome(view: LearningFiledView): FilingOutcome {
  if (view.problem !== null) return { kind: "problem", text: view.problem };
  if (view.url === null) return { kind: "queued" };
  const number = /\/(\d+)$/.exec(view.url)?.[1];
  return { kind: "filed", label: number === undefined ? NO_NUMBER : `#${number}`, href: view.url };
}

/**
 * The row's last column, which is also where File ticket lives: the outcome
 * of a filing just made, else the ticket that stands, else the button where
 * the harness can file (`canFile`: not the remote page), else what the Fix
 * line says. An entry with nothing to say stays empty, the quiet way.
 */
/** The icon a receipt leads with, drawn from the icon pack: filed, or waiting to be. */
export type FixIcon = "filed" | "queued";

export type FixCell =
  | { kind: "link"; text: string; href: string; tone: "good" | "muted"; icon?: FixIcon }
  | { kind: "text"; text: string; title: string | null; icon?: FixIcon }
  | { kind: "file"; title: string | null }
  | { kind: "retry"; text: string; title: string }
  | { kind: "empty" };

const QUEUED_BY_FILER = "Queued: the findings filer turns it into a ticket at the next publish";
const QUEUED_BY_STARTUP = "Queued: GitHub did not take the issue, so the next loop startup files it";

export function fixCell(item: LearningItem, filed: FilingOutcome | null, canFile: boolean): FixCell {
  if (filed?.kind === "filed") return { kind: "link", text: `Filed ${filed.label}`, href: filed.href, tone: "good", icon: "filed" };
  if (filed?.kind === "queued") {
    return { kind: "text", text: "Queued", title: QUEUED_BY_STARTUP, icon: "queued" };
  }
  if (filed?.kind === "problem") return { kind: "retry", text: "Couldn't file · Retry", title: filed.text };
  if (item.fix.kind === "ticket") {
    return item.fix.href === null
      ? { kind: "text", text: item.fix.label, title: null }
      : { kind: "link", text: item.fix.label, href: item.fix.href, tone: "muted" };
  }
  // Queued already: the row says so, and the open entry offers filing it now (`fileNow`).
  if (item.fix.kind === "queued") return { kind: "text", text: "Queued", title: QUEUED_BY_FILER, icon: "queued" };
  const fileable = item.fileable && item.slug !== null;
  if (fileable && canFile) return { kind: "file", title: null };
  if (item.fix.kind === "operator") return { kind: "text", text: "operator", title: "The Fix is a person's job, not a ticket's" };
  if (fileable) return { kind: "text", text: "no ticket", title: "File ticket works on the local dashboard" };
  return { kind: "empty" };
}

/** A queued entry the harness can file now rather than wait: offered inside the open entry, the row keeping "Queued". */
export const fileNow = (item: LearningItem, filed: FilingOutcome | null, canFile: boolean): boolean =>
  canFile && filed === null && item.fix.kind === "queued" && item.fileable && item.slug !== null;

/** How many entries the phone's list shows before "Show all". */
export const PHONE_FIRST = 10;

/** A File ticket: on its way, over what the one before it came to, or what it answered. */
export type FilingState = FilingOutcome | { kind: "filing"; before: FilingOutcome | null };

/**
 * The filing that still counts, or null when the entry speaks for itself. A
 * ticket or a duplicate in the file beats an older `queued` or `problem`: the
 * filing may have landed after all, and Retry must not file it twice.
 */
export function standingFiling(item: LearningItem, filing: FilingState | null): FilingState | null {
  if (filing === null || filing.kind === "filing" || filing.kind === "filed") return filing;
  return item.fix.kind === "ticket" || item.fix.kind === "duplicate" ? null : filing;
}

/** `Filed #431`, or the verb alone when the ticket's URL held no number. */
const withNumber = (verb: string, label: string): string => (label === NO_NUMBER ? verb : `${verb} ${label}`);

const seenTimes = (item: LearningItem): string => (item.seenCount === 1 ? "Seen once" : `Seen ${item.seenCount} times`);

/** The mark beside a row's fix: `FixStatus`, and what a filing adds to it. */
export type PhoneMark = FixStatus["kind"] | "filing" | "failed";

export interface PhoneFix {
  mark: PhoneMark;
  text: string;
}

export interface PhoneRow {
  seen: string;
  hot: boolean;
  fix: PhoneFix;
  /** The entry is about the harness, not the project. */
  harness: boolean;
}

function phoneFix(item: LearningItem, filing: FilingState | null): PhoneFix {
  const standing = standingFiling(item, filing);
  switch (standing?.kind) {
    case "filing":
      return { mark: "filing", text: "Filing…" };
    case "filed":
      return { mark: "ticket", text: withNumber("Filed", standing.label) };
    case "queued":
      return { mark: "queued", text: "Queued" };
    case "problem":
      return { mark: "failed", text: "Not filed" };
  }
  switch (item.fix.kind) {
    case "ticket":
      return { mark: "ticket", text: item.fix.label };
    case "queued":
      // The filer skips an entry it has no evidence for: nobody is about to fix it.
      return item.fileable ? { mark: "queued", text: "Queued" } : { mark: "none", text: "No ticket" };
    case "operator":
      return { mark: "operator", text: "Operator" };
    case "duplicate":
      return { mark: "duplicate", text: "Duplicate" };
    case "none":
      return { mark: "none", text: "No ticket" };
  }
}

/** The second line of an entry's row on the phone. */
export function phoneRow(item: LearningItem, filing: FilingState | null): PhoneRow {
  return { seen: seenTimes(item), hot: item.hot, fix: phoneFix(item, filing), harness: item.scope === "harness" };
}

/** The sheet's one line on when the entry was seen and written. */
export function sheetFacts(item: LearningItem): string {
  const facts = [seenTimes(item)];
  if (item.lastSeen !== null) facts.push(`last ${item.lastSeen}`);
  if (item.date !== null) facts.push(`written ${item.date}`);
  return facts.join(" · ");
}

export interface SheetNote {
  text: string;
  tone: "plain" | "good" | "bad";
}

export type SheetButton = { kind: "open"; text: string; href: string } | { kind: "file"; text: string; pending: boolean };

export interface SheetAction {
  notes: SheetNote[];
  button: SheetButton | null;
}

const plain = (text: string): SheetNote => ({ text, tone: "plain" });

/** Names only what the entry lacks. Said of a queued entry too: the filer skips it, so it will not become a ticket. */
function cannotBeFiled(item: LearningItem): SheetNote {
  const missing = [
    item.slug === null ? "no id" : null,
    item.seen === null ? "no Seen text" : null,
    item.workaround === null ? "no workaround" : null,
  ].filter((one) => one !== null);
  const last = missing.pop();
  const list = missing.length === 0 ? last : `${missing.join(", ")} and ${last}`;
  return plain(`Cannot be filed yet: the entry has ${list}.`);
}

/** The notes and the button for where the entry stands, before the lock and the operator's note. */
function openAction(item: LearningItem, filing: FilingState | null): SheetAction {
  const file = (text: string, pending = false): SheetButton => ({ kind: "file", text, pending });
  if (filing?.kind === "filing") return { notes: [], button: file("Filing…", true) };
  if (filing?.kind === "filed") {
    return {
      notes: [{ text: withNumber("Filed", filing.label), tone: "good" }],
      button: { kind: "open", text: withNumber("Open ticket", filing.label), href: filing.href },
    };
  }
  if (filing?.kind === "queued") return { notes: [plain("GitHub did not take it. The next loop startup files it.")], button: null };
  if (item.fix.kind === "ticket") {
    const { label, href } = item.fix;
    return href === null ? { notes: [plain(`Ticket ${label}`)], button: null } : { notes: [], button: { kind: "open", text: `Open ticket ${label}`, href } };
  }
  if (item.fix.kind === "duplicate") return { notes: [plain("A copy of another entry. No ticket needed.")], button: null };

  const failed: SheetNote[] = filing?.kind === "problem" ? [{ text: `Not filed: ${filing.text}`, tone: "bad" }] : [];
  if (!item.fileable) return { notes: [...failed, cannotBeFiled(item)], button: null };
  if (failed.length > 0) return { notes: failed, button: file("Retry") };
  if (item.fix.kind === "queued") return { notes: [plain("Queued. It becomes a ticket at the next publish.")], button: file("File now") };
  return { notes: [], button: file("File ticket") };
}

/**
 * The foot of an entry's sheet: what to say about its ticket and the one
 * button that acts on it. `lock` is the filing route's: where it cannot file,
 * the reason stands in the button's place. A link still opens.
 */
export function sheetAction(item: LearningItem, filing: FilingState | null, lock: { disabled: boolean; why: string | null }): SheetAction {
  const { notes, button } = openAction(item, standingFiling(item, filing));
  const all = item.fix.kind === "operator" ? [plain("The fix is a person's job."), ...notes] : notes;
  // A filing already on its way is not stopped by a lock that came after it.
  if (button?.kind !== "file" || button.pending || !lock.disabled) return { notes: all, button };
  return { notes: lock.why === null ? all : [...all, plain(lock.why)], button: null };
}

/** The Fixed rows the filter keeps, newest first (the table is written oldest first). */
export function listedFixed(panel: LearningsPanelView, filter: LearningsFilter): (LearningFixedView & { scope: LearningScope })[] {
  return filteredRows(panel, filter).flatMap((row) => row.fixed.map((one) => ({ ...one, scope: row.scope })).reverse());
}

/** What a tap on the phone's summary strip narrows the list to. `open` is the whole list. */
export type PhoneFilter = "recurring" | "no-ticket" | "operator" | "queued" | "open" | LearningScope;

export interface PhoneCounter {
  id: PhoneFilter | "fixed";
  count: number;
  label: string;
  /** Drawn as a problem: only the entries that keep biting. */
  bad: boolean;
}

/** The strip's filters in its order; `fixed` comes after them, since it counts no open entry. */
const PHONE_FILTERS: readonly { id: PhoneFilter; label: string }[] = [
  { id: "recurring", label: "recurring" },
  { id: "no-ticket", label: "no ticket" },
  { id: "operator", label: "operator" },
  { id: "queued", label: "queued" },
  { id: "open", label: "open" },
  { id: "project", label: "project" },
  { id: "harness", label: "harness" },
];

const isScope = (filter: PhoneCounter["id"]): filter is LearningScope => filter === "project" || filter === "harness";

/** Read off the mark the row has from the file. A filing made here changes the counts once the file has it, so a row does not leave the list under the finger. */
function phoneKeeps(item: LearningItem, filter: PhoneFilter): boolean {
  switch (filter) {
    case "recurring":
      return item.hot;
    case "no-ticket":
      return phoneFix(item, null).mark === "none";
    case "operator":
    case "queued":
      return phoneFix(item, null).mark === filter;
    case "open":
      return true;
    case "project":
    case "harness":
      return item.scope === filter;
  }
}

/** The entries a counter counts, in the list's order. */
export function phoneItems(panel: LearningsPanelView, filter: PhoneFilter): LearningItem[] {
  return listedItems(panel, "all").filter((one) => phoneKeeps(one, filter));
}

/** The Fixed rows under the filter. Only a file narrows them: a fixed entry has no mark left to filter by. */
export function phoneFixed(panel: LearningsPanelView, filter: PhoneFilter): ReturnType<typeof listedFixed> {
  return listedFixed(panel, isScope(filter) ? filter : "all");
}

/**
 * The phone's summary strip: the whole page's counts, whatever is chosen,
 * without the zeros. The two files are told apart only when both have open
 * entries; with one, its counter would repeat `open`.
 */
export function phoneCounters(panel: LearningsPanelView): PhoneCounter[] {
  const counters: PhoneCounter[] = PHONE_FILTERS.map(({ id, label }) => ({ id, count: phoneItems(panel, id).length, label, bad: id === "recurring" }));
  const bothFiles = counters.every((one) => !isScope(one.id) || one.count > 0);
  counters.push({ id: "fixed", count: phoneFixed(panel, "open").length, label: "fixed", bad: false });
  return counters.filter((one) => one.count > 0 && (bothFiles || !isScope(one.id)));
}

/**
 * The filter that still holds after a refresh: one whose counter is gone has
 * no way left to be turned off, so the list goes back to every open entry.
 * With no panel nothing was read, so nothing was emptied.
 */
export function standingFilter(panel: LearningsPanelView | null, chosen: PhoneFilter): PhoneFilter {
  if (panel === null) return chosen;
  return phoneCounters(panel).some((one) => one.id === chosen) ? chosen : "open";
}

/** One run of an entry's text: plain, `code`, or **bold**. */
export interface InlinePiece {
  kind: "text" | "code" | "bold";
  text: string;
}

/**
 * The two marks these files use inside a line — backtick code and double-star
 * bold — as pieces the panel draws without injecting HTML. Code wins: stars
 * inside backticks stay literal. An unclosed mark is plain text.
 */
export function inlinePieces(text: string): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > at) pieces.push({ kind: "text", text: text.slice(at, start) });
    pieces.push(match[1] !== undefined ? { kind: "code", text: match[1] } : { kind: "bold", text: match[2] as string });
    at = start + match[0].length;
  }
  if (at < text.length) pieces.push({ kind: "text", text: text.slice(at) });
  return pieces;
}

/** A text without its code and bold marks, for where only a string fits. */
export const plainText = (text: string): string =>
  inlinePieces(text)
    .map((piece) => piece.text)
    .join("");
