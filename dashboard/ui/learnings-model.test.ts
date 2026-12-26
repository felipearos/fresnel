// @vitest-environment node
/**
 * The learnings panel's decisions (#201). `.tsx` has no tests, so what the
 * panel will show is pinned here: when it renders nothing at all, what it says
 * instead of a bare zero, where each entry's fix stands, and the order the
 * list reads in.
 */
import { describe, expect, it } from "vitest";

import type { Dashboard, LearningEntryView, LearningsRead, LearningsSourceView } from "../contracts";
import {
  fileNow,
  fixCell,
  filingOutcome,
  fixStatus,
  inlinePieces,
  learningsPanel,
  learningsSummary,
  listedFixed,
  listedItems,
  nothingLearned,
  openItem,
  PHONE_FIRST,
  phoneCounters,
  phoneFixed,
  phoneItems,
  phoneRow,
  plainText,
  sheetAction,
  sheetFacts,
  standingFilter,
  standingFiling,
  type FilingState,
  type LearningItem,
  type PhoneFilter,
} from "./learnings-model";
import { shownGroups } from "./record-list-model";

const dashboard = (learnings: LearningsRead | null): Dashboard => ({
  generatedAt: "2026-10-06T01:00:00.000Z",
  loops: [],
  reconciliation: { orphaned: [], prunable: [] },
  unattributed: [],
  ownership: { issues: [], contested: [], sources: { leases: "ok", github: "ok" } },
  frontier: null,
  ciHealth: null,
  following: null,
  learnings,
});

const BASE = "https://github.com/felipearos/ralph/blob/main";

const read = (sources: LearningsRead["sources"], base: string | null = BASE): LearningsRead => ({ base, sources });

const entry = (title: string, extra: Partial<LearningEntryView> = {}): LearningEntryView => ({
  slug: title.toLowerCase().replace(/\W+/g, "-"),
  title,
  date: null,
  anchor: title.toLowerCase().replace(/\s/g, "-"),
  seen: null,
  workaround: null,
  fix: null,
  change: null,
  verify: null,
  seenAgain: [],
  fixPending: false,
  ...extra,
});

const project: LearningsSourceView = {
  scope: "project",
  file: "learnings/loggd.md",
  entries: [
    entry("A missing TMDB fixture parks PRs", { date: "2026-09-30", fix: "#1890.", seenAgain: ["2026-10-01", "2026-10-02", "2026-10-03"] }),
    entry("CI is sensitive to host load"),
  ],
  fixed: [
    { problem: "Older", fixedBy: "#1" },
    { problem: "Newer", fixedBy: "#2" },
  ],
  present: true,
};
const harness: LearningsSourceView = {
  scope: "harness",
  file: "learnings/harness.md",
  entries: [entry("Parked PRs starve the loops", { date: "2026-10-04", fix: "no issue yet.", fixPending: true, seenAgain: ["2026-10-05"] })],
  fixed: [],
  present: true,
};
const absent = (source: LearningsSourceView): LearningsSourceView => ({ ...source, entries: [], fixed: [], present: false });
const empty = (source: LearningsSourceView): LearningsSourceView => ({ ...source, entries: [], fixed: [], present: true });

describe("learningsPanel", () => {
  it("counts both files, keeps their order, and links each entry to its heading on GitHub", () => {
    const panel = learningsPanel(dashboard(read([project, harness])));
    expect(panel?.total).toBe(3);
    expect(panel?.rows.map((row) => [row.scope, row.count])).toEqual([
      ["project", 2],
      ["harness", 1],
    ]);
    expect(panel?.rows[0]?.href).toBe(`${BASE}/learnings/loggd.md`);
    expect(panel?.rows[0]?.items[1]?.href).toBe(`${BASE}/learnings/loggd.md#ci-is-sensitive-to-host-load`);
  });

  it("reads sightings, age and readiness off each entry", () => {
    const [tmdb, ci] = learningsPanel(dashboard(read([project])))?.rows[0]?.items ?? [];
    expect(tmdb).toMatchObject({ seenCount: 4, lastSeen: "2026-10-03", hot: true, ageDays: 6, readyForCoder: false, fileable: false });
    expect(ci).toMatchObject({ seenCount: 1, lastSeen: null, hot: false, ageDays: null });
    const ready = learningsPanel(dashboard(read([{ ...harness, entries: [entry("x", { change: "c", verify: "v" })] }])));
    expect(ready?.rows[0]?.items[0]?.readyForCoder).toBe(true);
  });

  it("is null when no adapter supplied the learnings, so a failed read never reads as a clear list", () => {
    expect(learningsPanel(dashboard(null))).toBeNull();
    expect(learningsPanel(dashboard(read([])))).toBeNull();
  });

  it("shows the harness file alone for a project that opted out", () => {
    expect(learningsPanel(dashboard(read([harness])))?.rows.map((row) => row.scope)).toEqual(["harness"]);
  });

  it("leaves the entries unlinked rather than dead when the remote is not readable", () => {
    const panel = learningsPanel(dashboard(read([project, harness], null)));
    expect(panel?.rows.map((row) => row.href)).toEqual([null, null]);
    expect(panel?.rows[0]?.items.map((one) => one.href)).toEqual([null, null]);
  });
});

describe("fixStatus", () => {
  it("links a ticket URL and keeps a bare #n unlinked", () => {
    expect(fixStatus({ fix: "https://github.com/felipearos/loggd/issues/2818 — needs a check", fixPending: false })).toEqual({
      kind: "ticket",
      label: "#2818",
      href: "https://github.com/felipearos/loggd/issues/2818",
    });
    expect(fixStatus({ fix: "#168 includes an opt-in live test.", fixPending: false })).toEqual({ kind: "ticket", label: "#168", href: null });
    // A Linear or Jira key leads the line the same way, and reads as a ticket with nothing to link.
    expect(fixStatus({ fix: "POC-538: wait on the property in the test setup", fixPending: false })).toEqual({ kind: "ticket", label: "POC-538", href: null });
    expect(fixStatus({ fix: "LED-2051: blocked by LED-2044", fixPending: false })).toEqual({ kind: "ticket", label: "LED-2051", href: null });
    expect(fixStatus({ fix: "Re-run it; UTF-8 is not a ticket", fixPending: false })).toEqual({ kind: "none" });
    expect(fixStatus({ fix: "CVE-2024-1234 in the image library", fixPending: false })).toEqual({ kind: "none" });
  });

  it("says queued for the placeholder the filer will turn into a ticket, whatever follows it", () => {
    expect(fixStatus({ fix: "no issue yet — an operator must restore access.", fixPending: true })).toEqual({ kind: "queued" });
  });

  it("tells a duplicate and an operator's job apart from an unfiled fix", () => {
    expect(fixStatus({ fix: "duplicate; close together with `prod-ledger`.", fixPending: false })).toEqual({ kind: "duplicate" });
    expect(fixStatus({ fix: "operator side, no issue yet. Apply it by hand.", fixPending: false })).toEqual({ kind: "operator" });
    expect(fixStatus({ fix: "strip ANSI in `parseConfigProblems`", fixPending: false })).toEqual({ kind: "none" });
    expect(fixStatus({ fix: null, fixPending: false })).toEqual({ kind: "none" });
  });
});

describe("listedItems", () => {
  const panel = learningsPanel(dashboard(read([project, harness])))!;

  it("puts the most-seen first, then newest, undated last", () => {
    expect(listedItems(panel, "all").map((one) => [one.title, one.seenCount])).toEqual([
      ["A missing TMDB fixture parks PRs", 4],
      ["Parked PRs starve the loops", 2],
      ["CI is sensitive to host load", 1],
    ]);
  });

  it("keeps one file when filtered", () => {
    expect(listedItems(panel, "harness").map((one) => one.scope)).toEqual(["harness"]);
  });
});

describe("learningsSummary and listedFixed", () => {
  const panel = learningsPanel(dashboard(read([project, harness])))!;

  it("counts open and fixed for the filter", () => {
    expect(learningsSummary(panel, "all")).toEqual({ open: 3, fixed: 2 });
    expect(learningsSummary(panel, "harness")).toEqual({ open: 1, fixed: 0 });
  });

  it("lists the Fixed rows newest first", () => {
    expect(listedFixed(panel, "all").map((one) => one.problem)).toEqual(["Newer", "Older"]);
  });
});

describe("filing a ticket", () => {
  const withEvidence = (fix: string | null, fixPending = false) =>
    learningsPanel(dashboard(read([{ ...harness, entries: [entry("x", { seen: "s", workaround: "w", fix, fixPending })] }])))!.rows[0]!.items[0]!;

  it("offers File ticket on an entry with its evidence and no ticket, queued or not", () => {
    expect(withEvidence(null).fileable).toBe(true);
    expect(withEvidence("operator side. By hand.").fileable).toBe(true);
    expect(withEvidence("no issue yet.", true).fileable).toBe(true);
  });

  it("never offers it where a ticket or a duplicate already stands, or the evidence is missing", () => {
    expect(withEvidence("https://github.com/o/r/issues/9").fileable).toBe(false);
    expect(withEvidence("duplicate; see `y`.").fileable).toBe(false);
    const thin = learningsPanel(dashboard(read([{ ...harness, entries: [entry("x", { seen: "s" })] }])))!.rows[0]!.items[0]!;
    expect(thin.fileable).toBe(false);
  });

  it("reads the harness's answer as filed, queued or refused", () => {
    expect(filingOutcome({ slug: "x", url: "https://github.com/o/r/issues/2901", problem: null })).toEqual({
      kind: "filed",
      label: "#2901",
      href: "https://github.com/o/r/issues/2901",
    });
    expect(filingOutcome({ slug: "x", url: null, problem: null })).toEqual({ kind: "queued" });
    expect(filingOutcome({ slug: "x", url: null, problem: "already reads #9" })).toEqual({ kind: "problem", text: "already reads #9" });
  });

  it("puts File ticket in the row where it can act, and says what happened in the same place", () => {
    const open = withEvidence(null);
    expect(fixCell(open, null, true)).toEqual({ kind: "file", title: null });
    expect(fixCell(open, null, false)).toEqual({ kind: "text", text: "no ticket", title: "File ticket works on the local dashboard" });
    expect(fixCell(open, { kind: "filed", label: "#431", href: "https://github.com/o/r/issues/431" }, true)).toEqual({
      kind: "link",
      text: "Filed #431",
      href: "https://github.com/o/r/issues/431",
      tone: "good",
      icon: "filed",
    });
    expect(fixCell(open, { kind: "queued" }, true)).toMatchObject({ kind: "text", text: "Queued", icon: "queued" });
    expect(fixCell(open, { kind: "problem", text: "GitHub refused" }, true)).toEqual({ kind: "retry", text: "Couldn't file · Retry", title: "GitHub refused" });
  });

  it("keeps a standing ticket, a queued entry and an operator's job as they read", () => {
    const open = withEvidence(null);
    expect(fixCell(withEvidence("https://github.com/o/r/issues/9"), null, true)).toEqual({ kind: "link", text: "#9", href: "https://github.com/o/r/issues/9", tone: "muted" });
    const queued = withEvidence("no issue yet.", true);
    expect(fixCell(queued, null, true)).toMatchObject({ kind: "text", text: "Queued", icon: "queued" });
    expect(fixCell(queued, null, false)).toMatchObject({ kind: "text", text: "Queued", icon: "queued" });
    // Filing a queued entry now is still offered, inside the open entry.
    expect([fileNow(queued, null, true), fileNow(queued, null, false), fileNow(open, null, true)]).toEqual([true, false, false]);
    const thin = learningsPanel(dashboard(read([{ ...harness, entries: [entry("x", { seen: "s" })] }])))!.rows[0]!.items[0]!;
    expect(fixCell(thin, null, true)).toEqual({ kind: "empty" });
  });

  it("shows a ticket it cannot link, and an operator's job where File ticket cannot act, as text", () => {
    // A bare number does not say whose repository it is, so there is nothing to link.
    expect(fixCell(withEvidence("#9"), null, true)).toEqual({ kind: "text", text: "#9", title: null });
    expect(fixCell(withEvidence("operator side. By hand."), null, false)).toEqual({ kind: "text", text: "operator", title: "The Fix is a person's job, not a ticket's" });
  });
});

describe("nothingLearned", () => {
  it("is true only when neither file is on the ref", () => {
    const panel = learningsPanel(dashboard(read([absent(project), absent(harness)])));
    expect(panel !== null && nothingLearned(panel)).toBe(true);
  });

  it("is false for files that exist and are empty: a clear list is an achievement", () => {
    const panel = learningsPanel(dashboard(read([empty(project), empty(harness)])));
    expect(panel !== null && nothingLearned(panel)).toBe(false);
  });

  it("is false when only one file is absent: the other is a clear list, summed up as 0 open", () => {
    const panel = learningsPanel(dashboard(read([absent(project), empty(harness)])))!;
    expect(nothingLearned(panel)).toBe(false);
    expect(learningsSummary(panel, "all")).toEqual({ open: 0, fixed: 0 });
  });
});

describe("inlinePieces", () => {
  it("splits code and bold, leaving stars inside code and unclosed marks alone", () => {
    expect(inlinePieces("run `a **b**` then **stop** `x")).toEqual([
      { kind: "text", text: "run " },
      { kind: "code", text: "a **b**" },
      { kind: "text", text: " then " },
      { kind: "bold", text: "stop" },
      { kind: "text", text: " `x" },
    ]);
  });
});

/** One file's entries as items, in the file's order. */
const itemsOf = (entries: LearningEntryView[], source = project): LearningItem[] =>
  learningsPanel(dashboard(read([{ ...source, entries }])))!.rows[0]!.items;

/** An entry with everything a ticket is written from, unless `extra` takes it away. */
const evidence = (extra: Partial<LearningEntryView> = {}): LearningItem => itemsOf([entry("x", { seen: "s", workaround: "w", ...extra })])[0]!;

const URL_FIX = "https://github.com/o/r/issues/4138 — needs a check";
const QUEUED_FIX = { fix: "no issue yet.", fixPending: true };
const OPERATOR_FIX = { fix: "operator side. By hand." };

const FILING: FilingState = { kind: "filing", before: null };
const FILED: FilingState = { kind: "filed", label: "#431", href: "https://github.com/o/r/issues/431" };
const FILED_NO_NUMBER = filingOutcome({ slug: "x", url: "https://tracker.example/x", problem: null });
const QUEUED: FilingState = { kind: "queued" };
const FAILED: FilingState = { kind: "problem", text: "GitHub refused" };

describe("an entry's key", () => {
  const keys = (entries: LearningEntryView[]) => itemsOf(entries).map((one) => one.key);

  it("stays when another entry is written above, slug or none", () => {
    const old = [entry("One"), entry("Two", { slug: null })];
    expect(keys([entry("New", { slug: null }), ...old]).slice(1)).toEqual(keys(old));
  });

  it("differs between two entries of one title or one slug, and the older one keeps its own", () => {
    for (const twin of [entry("Twin", { slug: null }), entry("Twin")]) {
      const both = keys([twin, twin]);
      expect(new Set(both).size).toBe(2);
      expect(both[1]).toBe(keys([twin])[0]);
    }
  });

  it("does not take a key that another title already spells", () => {
    const titles = ["Twin", "Twin:2", "Twin"].map((title) => entry(title, { slug: null }));
    expect(new Set(keys(titles)).size).toBe(3);
  });

  it("differs between the two files", () => {
    const panel = learningsPanel(dashboard(read([project, harness].map((source) => ({ ...source, entries: [entry("Same")] })))))!;
    expect(new Set(listedItems(panel, "all").map((one) => one.key)).size).toBe(2);
  });
});

describe("openItem", () => {
  const panelOf = (own: LearningEntryView[]) => learningsPanel(dashboard(read([{ ...project, entries: own }, { ...harness, entries: [entry("Shared")] }])))!;

  it("finds an entry of either file", () => {
    const panel = panelOf([entry("Mine")]);
    expect(openItem(panel, "project:mine")?.title).toBe("Mine");
    expect(openItem(panel, "harness:shared")?.title).toBe("Shared");
  });

  it("tells an entry a refresh took away from a panel that was not read", () => {
    expect(openItem(panelOf([]), "project:mine")).toBeNull();
    expect(openItem(null, "project:mine")).toBeUndefined();
  });
});

describe("standingFiling", () => {
  it("lets a live ticket or duplicate beat a stale queued or failed filing", () => {
    for (const fix of [URL_FIX, "#9", "duplicate; see `y`."]) {
      const live = evidence({ fix });
      expect([QUEUED, FAILED].map((filing) => standingFiling(live, filing))).toEqual([null, null]);
      expect([FILING, FILED].map((filing) => standingFiling(live, filing))).toEqual([FILING, FILED]);
    }
  });

  it("keeps every filing while the entry has no ticket", () => {
    for (const open of [evidence(), evidence(QUEUED_FIX), evidence(OPERATOR_FIX)]) {
      for (const filing of [FILING, FILED, QUEUED, FAILED, null]) expect(standingFiling(open, filing)).toBe(filing);
    }
  });
});

describe("phoneRow", () => {
  it("says how often it was seen, and which file it is from", () => {
    expect(phoneRow(evidence(), null)).toMatchObject({ seen: "Seen once", hot: false, harness: false });
    const often = itemsOf([entry("x", { seenAgain: ["a", "b", "c"] })], harness)[0]!;
    expect(phoneRow(often, null)).toMatchObject({ seen: "Seen 4 times", hot: true, harness: true });
  });

  it.each([
    ["ticket", "#4138", { fix: URL_FIX }],
    ["queued", "Queued", QUEUED_FIX],
    ["operator", "Operator", OPERATOR_FIX],
    ["none", "No ticket", {}],
    ["duplicate", "Duplicate", { fix: "duplicate; see `y`." }],
  ])("marks a fix as %s and says %s", (mark, text, extra) => {
    expect(phoneRow(evidence(extra), null).fix).toEqual({ mark, text });
  });

  it.each<[string, string, FilingState]>([
    ["filing", "Filing…", FILING],
    ["ticket", "Filed #431", FILED],
    ["ticket", "Filed", FILED_NO_NUMBER],
    ["queued", "Queued", QUEUED],
    ["failed", "Not filed", FAILED],
  ])("marks a filing as %s and says %s in place of the fix", (mark, text, filing) => {
    expect(phoneRow(evidence(), filing).fix).toEqual({ mark, text });
  });

  it("does not call an entry queued that the filer would skip", () => {
    expect(phoneRow(evidence({ ...QUEUED_FIX, workaround: null }), null).fix).toEqual({ mark: "none", text: "No ticket" });
  });

  it("goes back to the ticket once the file has one", () => {
    expect(phoneRow(evidence({ fix: URL_FIX }), FAILED).fix).toEqual({ mark: "ticket", text: "#4138" });
  });
});

describe("sheetFacts", () => {
  it("leaves out what the entry lacks", () => {
    const seenAgain = ["2027-01-13", "2027-01-13", "2027-01-14 on main"];
    expect(sheetFacts(evidence({ seenAgain, date: "2027-01-12" }))).toBe("Seen 4 times · last 2027-01-14 on main · written 2027-01-12");
    expect(sheetFacts(evidence({ seenAgain }))).toBe("Seen 4 times · last 2027-01-14 on main");
    expect(sheetFacts(evidence({ date: "2027-01-12" }))).toBe("Seen once · written 2027-01-12");
    expect(sheetFacts(evidence())).toBe("Seen once");
  });
});

describe("sheetAction", () => {
  const OPEN = { disabled: false, why: null };
  const LOCKED = { disabled: true, why: "Only on this machine" };
  const note = (text: string, tone = "plain") => ({ text, tone });
  const file = (text: string, pending = false) => ({ kind: "file", text, pending });
  const PERSON = note("The fix is a person's job.");
  const NOT_FILED = note("Not filed: GitHub refused", "bad");
  const NO_WORKAROUND = note("Cannot be filed yet: the entry has no workaround.");
  const OPEN_4138 = { kind: "open", text: "Open ticket #4138", href: "https://github.com/o/r/issues/4138" };

  it.each<[string, Partial<LearningEntryView>, FilingState | null, unknown[], unknown]>([
    ["filing", {}, FILING, [], file("Filing…", true)],
    ["filed", {}, FILED, [note("Filed #431", "good")], { kind: "open", text: "Open ticket #431", href: "https://github.com/o/r/issues/431" }],
    ["filed with no number", {}, FILED_NO_NUMBER, [note("Filed", "good")], { kind: "open", text: "Open ticket", href: "https://tracker.example/x" }],
    ["queued after filing", {}, QUEUED, [note("GitHub did not take it. The next loop startup files it.")], null],
    ["a linked ticket", { fix: URL_FIX }, null, [], OPEN_4138],
    ["a ticket with no link", { fix: "#4138" }, null, [note("Ticket #4138")], null],
    ["a duplicate", { fix: "duplicate; see `y`." }, null, [note("A copy of another entry. No ticket needed.")], null],
    ["failed", {}, FAILED, [NOT_FILED], file("Retry")],
    ["failed, and no longer fileable", { workaround: null }, FAILED, [NOT_FILED, NO_WORKAROUND], null],
    ["not fileable", { workaround: null }, null, [NO_WORKAROUND], null],
    ["queued, but the filer would skip it", { ...QUEUED_FIX, workaround: null }, null, [NO_WORKAROUND], null],
    ["queued by the filer", QUEUED_FIX, null, [note("Queued. It becomes a ticket at the next publish.")], file("File now")],
    ["nothing filed", {}, null, [], file("File ticket")],
  ])("%s", (_state, extra, filing, notes, button) => {
    expect(sheetAction(evidence(extra), filing, OPEN)).toEqual({ notes, button });
  });

  it("does not offer Retry over a ticket that landed after all", () => {
    for (const stale of [QUEUED, FAILED]) expect(sheetAction(evidence({ fix: URL_FIX }), stale, OPEN)).toEqual({ notes: [], button: OPEN_4138 });
  });

  it.each<[string, Partial<LearningEntryView>]>([
    ["no id", { slug: null }],
    ["no Seen text", { seen: null }],
    ["no id and no workaround", { slug: null, workaround: null }],
    ["no Seen text and no workaround", { seen: null, workaround: null }],
    ["no id, no Seen text and no workaround", { slug: null, seen: null, workaround: null }],
  ])("names only what is missing: %s", (missing, extra) => {
    expect(sheetAction(evidence(extra), null, OPEN).notes).toEqual([note(`Cannot be filed yet: the entry has ${missing}.`)]);
  });

  it.each<[string, Partial<LearningEntryView>, FilingState | null, unknown[]]>([
    ["File ticket", {}, null, []],
    ["File now", QUEUED_FIX, null, [note("Queued. It becomes a ticket at the next publish.")]],
    ["Retry", {}, FAILED, [NOT_FILED]],
  ])("puts the lock's reason in place of %s", (_button, extra, filing, notes) => {
    expect(sheetAction(evidence(extra), filing, LOCKED)).toEqual({ notes: [...notes, note("Only on this machine")], button: null });
    expect(sheetAction(evidence(extra), filing, { disabled: true, why: null })).toEqual({ notes, button: null });
  });

  it("says nothing of the lock where there is nothing to file", () => {
    expect(sheetAction(evidence(), FILING, LOCKED)).toEqual({ notes: [], button: file("Filing…", true) });
    expect(sheetAction(evidence({ fix: URL_FIX }), null, LOCKED)).toEqual({ notes: [], button: OPEN_4138 });
    expect(sheetAction(evidence({ workaround: null }), null, LOCKED)).toEqual({ notes: [NO_WORKAROUND], button: null });
  });

  it("says first that the fix is a person's job, whatever its filing came to", () => {
    const person = evidence(OPERATOR_FIX);
    expect(sheetAction(person, null, OPEN)).toEqual({ notes: [PERSON], button: file("File ticket") });
    expect(sheetAction(person, FAILED, LOCKED).notes).toEqual([PERSON, NOT_FILED, note("Only on this machine")]);
    expect(sheetAction(evidence({ ...OPERATOR_FIX, workaround: null }), null, OPEN).notes).toEqual([PERSON, NO_WORKAROUND]);
    for (const filing of [FILING, FILED, QUEUED]) expect(sheetAction(person, filing, OPEN).notes[0]).toEqual(PERSON);
  });
});

describe("PHONE_FIRST", () => {
  it("shows 10 of 12 entries before Show all", () => {
    const items = itemsOf(Array.from({ length: 12 }, (_, index) => entry(`Entry ${index}`)));
    const shown = shownGroups([{ items }], PHONE_FIRST, false);
    expect(shown.groups[0]?.items).toHaveLength(10);
    expect(shown).toMatchObject({ total: 12, foldable: true });
  });
});

describe("the phone's summary strip", () => {
  const FULL = { seen: "s", workaround: "w" };
  const HOT = { seenAgain: ["a", "b", "c"] };
  const panelOf = (own: LearningEntryView[], shared: LearningEntryView[], fixed = project.fixed) =>
    learningsPanel(dashboard(read([{ ...project, entries: own, fixed }, { ...harness, entries: shared, fixed: fixed.length === 0 ? [] : [{ problem: "Shared", fixedBy: "#3" }] }])))!;
  /** Every state a row can be in, across both files. */
  const every = panelOf(
    [
      entry("Ticket", { ...FULL, ...HOT, fix: URL_FIX }),
      entry("Bare", FULL),
      entry("Person", { ...FULL, ...OPERATOR_FIX }),
      entry("Copy", { ...FULL, fix: "duplicate; see `y`." }),
    ],
    [entry("Waiting", { ...FULL, ...QUEUED_FIX }), entry("Skipped", { ...QUEUED_FIX, seenAgain: ["a"] })],
  );
  const FILTERS: PhoneFilter[] = ["recurring", "no-ticket", "operator", "queued", "open", "project", "harness"];
  const titles = (filter: PhoneFilter) => phoneItems(every, filter).map((one) => one.title);
  const ids = (panel: typeof every) => phoneCounters(panel).map((one) => one.id);

  it("counts the whole page in order, and only the recurring ones are bad", () => {
    expect(phoneCounters(every)).toEqual([
      { id: "recurring", count: 1, label: "recurring", bad: true },
      { id: "no-ticket", count: 2, label: "no ticket", bad: false },
      { id: "operator", count: 1, label: "operator", bad: false },
      { id: "queued", count: 1, label: "queued", bad: false },
      { id: "open", count: 6, label: "open", bad: false },
      { id: "project", count: 4, label: "project", bad: false },
      { id: "harness", count: 2, label: "harness", bad: false },
      { id: "fixed", count: 3, label: "fixed", bad: false },
    ]);
  });

  it("leaves the zeros out", () => {
    expect(ids(panelOf([entry("Bare")], [], []))).toEqual(["no-ticket", "open"]);
    expect(ids(panelOf([], []))).toEqual(["fixed"]);
    expect(ids(panelOf([], [], []))).toEqual([]);
  });

  it("lists as many entries as each counter says", () => {
    const counters = phoneCounters(every).filter((one) => one.id !== "fixed");
    expect(counters.map((one) => one.id)).toEqual(FILTERS);
    for (const { id, count } of counters) expect(phoneItems(every, id as PhoneFilter), id).toHaveLength(count);
  });

  it("keeps the list's order under a filter", () => {
    expect(phoneItems(every, "open")).toEqual(listedItems(every, "all"));
    // Seen twice, so the harness's entry comes before the project's.
    expect(titles("no-ticket")).toEqual(["Skipped", "Bare"]);
  });

  it("tells the files apart only when both have open entries", () => {
    for (const panel of [panelOf([entry("Bare")], []), panelOf([], [entry("Bare")])]) expect(ids(panel)).toEqual(["no-ticket", "open", "fixed"]);
  });

  it("counts a queued entry the filer would skip as no ticket, as its row says", () => {
    expect(titles("queued")).toEqual(["Waiting"]);
    expect(titles("no-ticket")).toContain("Skipped");
  });

  it("counts a ticket and a duplicate only as open", () => {
    const panel = panelOf([entry("Ticket", { fix: URL_FIX }), entry("Copy", { fix: "duplicate; see `y`." })], [], []);
    expect(phoneCounters(panel).map((one) => [one.id, one.count])).toEqual([["open", 2]]);
  });

  it("keeps the chosen filter while its counter stands", () => {
    for (const filter of FILTERS) expect(standingFilter(every, filter)).toBe(filter);
  });

  it("goes back to open when a refresh empties the chosen counter", () => {
    const ticketOnly = panelOf([entry("Ticket", { fix: URL_FIX })], []);
    // `project` still has its entry: it is the other file that emptied, and took both counters away.
    for (const filter of FILTERS) expect(standingFilter(ticketOnly, filter), filter).toBe("open");
    expect(standingFilter(panelOf([], [], []), "open")).toBe("open");
  });

  it("keeps the chosen filter when nothing was read", () => {
    for (const filter of FILTERS) expect(standingFilter(null, filter)).toBe(filter);
  });

  it("narrows the Fixed rows by file alone, newest first", () => {
    const problems = (filter: PhoneFilter) => phoneFixed(every, filter).map((one) => one.problem);
    expect(problems("project")).toEqual(["Newer", "Older"]);
    expect(problems("harness")).toEqual(["Shared"]);
    for (const filter of FILTERS.slice(0, 5)) expect(problems(filter), filter).toEqual(["Newer", "Older", "Shared"]);
  });
});

describe("plainText", () => {
  it("drops the code and bold marks, and keeps what is not a mark", () => {
    expect(plainText("run `a **b**` then **stop** `x")).toBe("run a **b** then stop `x");
    expect(plainText("")).toBe("");
  });
});
