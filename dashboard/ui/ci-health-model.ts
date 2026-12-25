/**
 * The CI health panel's derivations (felipearos/ralph#160).
 *
 * The panel answers what an operator asks about CI itself rather than about a
 * loop: is the base branch green and since when, is anything broken outside
 * the repository, which tests are flaking and what they have cost, which
 * tickets are parked behind them, and what the doctor has spent today.
 *
 * All of it comes from one read of the ci-doctor's store, which the
 * aggregation has already put on the `Dashboard` — no fetch, no network, as
 * the ticket requires. What is left is picking the honest shape, which is what
 * lives here: `.tsx` has no tests, so every decision this panel makes is made
 * in this file.
 */
import {
  CI_CASE_KINDS,
  doctors,
  type CiCaseView,
  type CiHealthView,
  type CiMainState,
  type CiMetricsView,
  type CiParkedView,
  type CiRetriesView,
  type CiRevertView,
  type CiWaitsView,
  type Dashboard,
  type DashboardLoop,
} from "../contracts";
import { matchesQuery } from "./pager-model";

/**
 * How many case rows a page of the flake table draws.
 *
 * Only `cases` is paged. The incidents, the parked tickets and the reverts
 * are each bounded by their nature — a project with twelve open infra
 * incidents has one problem, not twelve — and a hidden incident would be the
 * one row worth seeing. Every case stays reachable: the table pages and
 * filters them rather than cutting the list.
 */
export const CASE_ROW_LIMIT = 12;

/** One roster doctor and the case it holds. */
export interface CiHealthDoctorRow {
  loop: string;
  /** Null when it holds nothing, and null when the store was not read. */
  case: CiCaseView | null;
}

export interface CiHealthPanelView {
  /**
   * The store's picture. Null when the store could not be READ at all —
   * unknown, never an empty CI. A MISSING store is not this case: it folds to
   * an empty view, because a project whose doctor has never run has nothing to
   * report and that is a complete answer (#160's fourth acceptance criterion).
   */
  health: CiHealthView | null;
  /** Why `health` is null, when it is. */
  problem: string | null;
  /** When the read was taken; null when none was. */
  readAt: string | null;
  /** One row per ci-doctor on the roster, in roster order. */
  doctors: CiHealthDoctorRow[];
}

/**
 * The panel, or null when this project staffs no ci-doctor.
 *
 * Null rather than an empty panel, for the reason `triagePanel` is: a project
 * with no doctor has nobody measuring CI, and a panel of zeroes beside a green
 * main would read as healthy CI rather than as a question nobody is asking.
 *
 * `repo` asks for another repository of the project, by its key (`awayPanel`).
 *
 * A project that DOES staff one and has no store on disk gets the empty panel.
 * That is the acceptance criterion, and `dashboard/ci-health-fold.ts` already folds
 * a missing, truncated or wrong-version store to an empty view, so the whole
 * of the work here is not second-guessing it.
 */
export function ciHealthPanel(data: Dashboard, repo?: string): CiHealthPanelView | null {
  if (repo !== undefined) return awayPanel(data, repo);
  const rows = doctors(data.loops);
  if (rows.length === 0) return null;
  const read = data.ciHealth ?? null;
  const health = read?.view ?? null;
  return {
    health,
    problem: read === null ? "the adapter supplied no CI health read" : read.problem,
    readAt: read?.readAt ?? null,
    doctors: rows.map((entry) => ({ loop: entry.loop, case: entry.case })),
  };
}

/**
 * Another repository of the project (#925), by its key. The loops on this page
 * are the home repository's, so who its doctors are is not known here; whether
 * it has one shows in its store, which only a doctor writes. A store with no
 * verdict on its base branch and no case is one no doctor has scanned for.
 */
function awayPanel(data: Dashboard, repo: string): CiHealthPanelView | null {
  const read = data.ciHealthOf?.find((entry) => entry.repo === repo)?.read;
  if (read === undefined) return null;
  const { view, problem, readAt } = read;
  if (view !== null && view.main.state === "unknown" && view.cases.length + view.incidents.length + view.parked.length === 0) return null;
  return { health: view, problem, readAt, doctors: [] };
}

/* ----------------------------------------------- the 14-day trend (#163) */

/** One day of the trend, with the bar heights the panel draws it at. */
export interface CiTrendBar {
  /** `2026-10-05`. */
  day: string;
  /** `Mon 5 Oct` — the axis label, short enough for fourteen of them. */
  label: string;
  knownFlakeReds: number;
  parkedOnFlake: number;
  /**
   * 0–100, as a percentage of the window's peak, and exactly what the panel
   * draws — floor included, so the tested number is the drawn number.
   */
  redHeight: number;
  parkedHeight: number;
  /** The last day, which is the day of the read. */
  today: boolean;
  /**
   * What the x-axis prints under this day: `Today` under the last, a short
   * `Mon 26` every third day counted back from it, and "" otherwise —
   * fourteen labels side by side would not fit and would collide.
   */
  axisLabel: string;
  /** The popover's three lines, and `aria` the same words in one string. */
  detail: { label: string; reds: string; parked: string; aria: string };
  /**
   * Whether the popover opens to the LEFT of the column: true for the right
   * half of the window, so a popover near the right edge never overflows the
   * card.
   */
  flip: boolean;
}

export interface CiTrendView {
  bars: CiTrendBar[];
  /**
   * The top of the shared scale: the largest of either counter across the
   * window, or 0 when nothing happened.
   *
   * ONE scale for both series, not one each. The two are counts of different
   * things, but the panel draws them side by side and a reader compares their
   * heights whatever a caption says — so scaling them independently would make
   * one parked ticket look like eleven flake reds.
   */
  peak: number;
  reds: number;
  parkedPeak: number;
  /** Known-flake reds on the last day, for the header's "today" figure. */
  todayReds: number;
  /**
   * The y-axis tick values, highest first: the peak, its rounded half and 0,
   * with duplicates dropped (a peak of 1 halves to 1, so it is `[1, 0]`).
   */
  ticks: number[];
  /** Whether the doctor has recorded any day at all. */
  recorded: boolean;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * A UTC day key as a short label. Built from the key's own three numbers
 * through `Date.UTC`, never `new Date("2026-10-05").toLocaleDateString()`:
 * that parses as midnight UTC and then prints in the READER's zone, so an
 * operator west of Greenwich would see every bar labelled a day early.
 */
const dayLabel = (day: string): string => {
  const [year, month, date] = day.split("-").map(Number);
  if (year === undefined || month === undefined || date === undefined) return day;
  const at = new Date(Date.UTC(year, month - 1, date));
  if (Number.isNaN(at.getTime())) return day;
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
};

/**
 * How tall a bar is drawn, as a percentage of the window's peak.
 *
 * A non-zero count gets a floor of 2% — a day with one red against a peak of
 * fifty rounds to 2% anyway, but one against a peak of a hundred rounds to 1
 * and then to nothing visible, and "one red" must not draw the same as "none".
 * The floor lives here rather than in the panel because the panel has no
 * tests, and a `.tsx` that adjusted these numbers would make the figures this
 * module is tested on not the figures a reader sees.
 */
const barHeight = (value: number, peak: number): number => {
  if (peak === 0 || value <= 0) return 0;
  return Math.max(Math.round((value / peak) * 100), 2);
};

/** Every third day carries an x-axis label, counted back from today. */
const AXIS_EVERY = 3;

/**
 * The y-axis ticks for a peak. A Set because the half rounds onto an end for
 * small peaks — 1 halves to 1 — and two labels at one height would print on
 * top of each other.
 */
export const trendTicks = (peak: number): number[] =>
  peak <= 0 ? [0] : [...new Set([peak, Math.round(peak / 2), 0])];

/** `Mon 5 Oct` → `Mon 5`: the month is redundant inside one fortnight. */
const shortLabel = (label: string): string => label.split(" ").slice(0, 2).join(" ");

/**
 * One day's popover wording. "parked" takes no plural, so only the reds need
 * agreeing.
 */
export const trendDetail = (label: string, reds: number, parked: number): CiTrendBar["detail"] => {
  const redsText = `${reds} known-flake red${reds === 1 ? "" : "s"}`;
  const parkedText = `${parked} parked`;
  return { label, reds: redsText, parked: parkedText, aria: `${label}: ${redsText}, ${parkedText}` };
};

/** The trend the panel draws, from the view the store was folded into. */
export function ciTrend(metrics: CiMetricsView): CiTrendView {
  const peak = metrics.days.reduce((most, day) => Math.max(most, day.knownFlakeReds, day.parkedOnFlake), 0);
  const height = (value: number): number => barHeight(value, peak);
  const last = metrics.days.length - 1;
  return {
    bars: metrics.days.map((day, index) => {
      const label = dayLabel(day.day);
      // Counted back from today rather than forward from the first day, so the
      // last labelled day never sits beside "Today" and collides with it.
      const axisLabel = index === last ? "Today" : (last - index) % AXIS_EVERY === 0 ? shortLabel(label) : "";
      return {
        day: day.day,
        label,
        knownFlakeReds: day.knownFlakeReds,
        parkedOnFlake: day.parkedOnFlake,
        redHeight: height(day.knownFlakeReds),
        parkedHeight: height(day.parkedOnFlake),
        today: index === last,
        axisLabel,
        detail: trendDetail(label, day.knownFlakeReds, day.parkedOnFlake),
        flip: index >= metrics.days.length / 2,
      };
    }),
    peak,
    reds: metrics.reds,
    parkedPeak: metrics.parkedPeak,
    todayReds: metrics.days[last]?.knownFlakeReds ?? 0,
    ticks: trendTicks(peak),
    recorded: metrics.recorded,
  };
}

/**
 * Which of the trend's three shapes to draw: the chart, or one of two
 * sentences that are NOT the same answer. "Nothing recorded" means the doctor
 * has not run here; "quiet" means it has, for a fortnight, and found nothing —
 * which is the good news the zeros alone cannot tell from the other.
 *
 * Here rather than as two predicates in the panel, for the reason `anyWaits`
 * below is here: choosing between two sentences is a decision, and the panel
 * has no tests.
 */
export const trendState = (trend: CiTrendView): "unrecorded" | "quiet" | "drawn" =>
  !trend.recorded ? "unrecorded" : trend.peak === 0 ? "quiet" : "drawn";

/* ------------------------------------------------- the wait times (#163) */

/** `1 iteration`, `3 iterations`: a count and its noun, agreeing. */
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * One wait cell: the 24-hour median the panel sets in large type, the words
 * after it, and the 7-day median as the line under it — so the panel styles
 * them differently without respelling any. `figure` is null when there is no
 * 24-hour median, and `unit` then says why.
 *
 * "no iteration waited" rather than "0 min": a median of nothing is not zero,
 * and a panel that printed zero would say the loops never wait on CI, which is
 * the opposite of the truth it is there to measure. The same holds for the
 * week line.
 *
 * The day leads because it is the one an operator can still act on; the week
 * under it is the shape that day belongs to. How many iterations the day's
 * median is OF goes in `title`: a median of one is not a typical wait, and
 * the hover is where a reader checking the figure looks.
 *
 * One function returning every part rather than a string the panel takes
 * apart: `mainWord`'s header below gives the reason — a second copy of a
 * panel's own vocabulary, in a file no test compiles, is how the two come to
 * disagree. The first version of this returned one sentence, the panel rebuilt
 * all but the null branch itself, and the word "median" never reached a screen.
 */
export interface CiWaitCell {
  figure: string | null;
  unit: string;
  week: string;
  title: string;
}

export const waitCell = (
  day: { minutes: number | null; iterations: number },
  week: { minutes: number | null; iterations: number },
): CiWaitCell => ({
  figure: day.minutes === null ? null : String(day.minutes),
  unit: day.minutes === null ? "no iteration waited in 24 h" : "min · 24h",
  week:
    week.minutes === null
      ? "no iteration waited over 7 d"
      : `${week.minutes} min over 7 d · ${plural(week.iterations, "iteration")}`,
  title:
    day.minutes === null
      ? "median over 24 h: no iteration waited"
      : `median of ${plural(day.iterations, "iteration")} over 24 h`,
});

/**
 * Whether the panel has any wait figure to draw at all. A project whose loops
 * have opened no PR in a week has none, and that is not a fault.
 */
export const anyWaits = (waits: CiWaitsView): boolean =>
  waits.week.ciIterations > 0 || waits.week.queueIterations > 0;

/**
 * A median CI wait as a tone. The threshold is the supervisor's own CI wait
 * cap (`ci/pr-wait.ts`'s 1500 s, 25 minutes): an iteration whose typical wait is
 * at the cap is an iteration that typically times out, which is the operator's
 * problem rather than CI's.
 */
export const waitTone = (minutes: number | null): "neutral" | "warn" =>
  minutes !== null && minutes >= 25 ? "warn" : "neutral";

/**
 * A case state as prose rather than as an enum. `handed-off` is the only one
 * whose stored spelling is not already a phrase.
 */
const STATE_WORD: Record<CiCaseView["state"], string> = {
  candidate: "candidate",
  confirmed: "confirmed",
  filed: "filed",
  fixing: "fixing",
  fixed: "fixed",
  retired: "retired",
  "handed-off": "handed off",
};

/** A case state as the table and the card say it. */
export const stateWord = (state: CiCaseView["state"]): string => STATE_WORD[state];

/**
 * A case key past its `<kind>:` prefix — `flake:a.test.ts > flaps` reads as
 * `a.test.ts > flaps`.
 *
 * `CiCaseView.subject` is already this, computed by the reader. This is for the
 * places the panel is handed a raw KEY instead: a parked case's `rule` and an
 * unpark's `diagnosis` are both case keys, and showing them with the prefix on
 * would spell the same test two ways on one screen.
 */
export const subjectOf = (key: string): string => key.slice(key.indexOf(":") + 1);

/**
 * A case said in one line, as a card's description: what it is, and what it is
 * about.
 *
 * `confirmed flake · src/a.test.ts > flaps`. The kind keeps its stored
 * spelling, `pr-specific` included: it is the doctor's own word for the case
 * and inventing a friendlier one would stop the card and the store agreeing.
 */
export const caseLine = (kase: CiCaseView): string => `${stateWord(kase.state)} ${kase.kind} · ${kase.subject}`;

/**
 * What a loop card's description leads with: a doctor's case, else its ticket.
 *
 * The decision is here rather than in `app.tsx` because that is a `.tsx` no
 * test compiles, and because it is the ticket's second acceptance criterion in
 * one line. A loop with no case falls through to exactly the string the card
 * built before, so a coder's card is unchanged.
 */
export function cardLead(entry: Pick<DashboardLoop, "case" | "issue" | "issueTitle">): string | null {
  if (entry.case !== null) return caseLine(entry.case);
  if (entry.issue === null) return null;
  return `#${entry.issue}${entry.issueTitle ? ` ${entry.issueTitle}` : ""}`;
}

/**
 * How main's colour reads.
 *
 * `unknown` is neutral, not bad: nothing has been measured — the doctor has
 * not scanned, or the window holds no main build — which is not news about
 * CI. Tinting it would make every project without a doctor look broken.
 */
export const mainTone = (state: CiMainState): "good" | "bad" | "neutral" =>
  state === "green" ? "good" : state === "red" ? "bad" : "neutral";

/**
 * A main colour as prose. `unknown` is a sentence rather than the word
 * "unknown", which beside a green and a red reads like a third colour.
 *
 * Here and not in the `.tsx` for the reason `triage-model.ts`'s `bucketTone`
 * gives: a second copy of a panel's own vocabulary, in a file no test
 * compiles, is how the two come to disagree.
 */
export const mainWord = (state: CiMainState): string => (state === "unknown" ? "not measured yet" : state);

/**
 * How a case's row reads: a case that has taken main down is the one an
 * operator must act on, whatever else it has cost.
 *
 * `bad` on `mainReds > 0` rather than on the weight, because the weight mixes
 * three costs and a single main red is already the worst of them.
 */
export const caseTone = (kase: CiCaseView): "bad" | "neutral" => (kase.mainReds > 0 ? "bad" : "neutral");

/**
 * How an open infra incident reads.
 *
 * `warn` and not `bad`: an incident is something outside the repository, so
 * there is nothing in the diff to fix and the doctor's whole response is a
 * notification. One that has taken main down is a different matter.
 */
export const incidentTone = (kase: CiCaseView): "bad" | "warn" => (kase.mainReds > 0 ? "bad" : "warn");

/**
 * What a doctor's row says about the case it holds.
 *
 * `healthKnown` is the whole point. `DashboardLoop.case` is null three ways —
 * not a doctor, a doctor holding nothing, or a store that was never read — and
 * `contracts.ts` says of the third: *"A card that said 'no case' on the
 * strength of a read that did not happen would be the one wrong answer."* The
 * panel cannot honour that rule without being told which null it has.
 */
export const caseWord = (kase: CiCaseView | null, healthKnown: boolean): string =>
  kase !== null ? caseLine(kase) : healthKnown ? "holding no case" : "case unknown — the store was not read";

/**
 * Whether the doctor has spent TODAY's retries.
 *
 * `warn` at the cap, never `bad`: a spent allowance is a fact about what the
 * doctor can still do today, not a failure. A cap of zero is a project that
 * has turned retries off, and a count of zero against it is not pressure, so
 * the cap must be positive for this to warn at all.
 *
 * `today` is part of the question, not a caveat beside it. The store carries
 * one day's count, so a figure read the morning after is yesterday's, and an
 * amber number next to the words "not today's count" would have the colour
 * contradicting the sentence.
 */
export const retryTone = (retries: CiRetriesView): "neutral" | "warn" =>
  retries.today && retries.cap > 0 && retries.count >= retries.cap ? "warn" : "neutral";

/* ------------------------------------------------------ the status strip */

/**
 * One tile of the strip across the top of the panel: the four answers an
 * operator wants before reading any section — is main green, is anything
 * broken outside the repository, what have flakes cost today, and how much
 * of the doctor's retry allowance is left.
 */
export interface CiStripTile {
  key: "main" | "incidents" | "lost" | "retries";
  label: string;
  /** The large figure. */
  value: string;
  /** The small words beside the figure; null when the figure stands alone. */
  unit: string | null;
  /** The line under the figure. */
  detail: string;
  tone: "good" | "bad" | "warn" | "neutral";
  /** The raw instant behind the figure, for a hover; null when there is none. */
  title: string | null;
}

/**
 * How long ago an instant was, compact enough to sit beside a large figure:
 * `45m`, `1h 20m`, `3d 4h`. Two units at most, and a zero second unit is
 * dropped, because `2h 0m` says nothing `2h` does not.
 *
 * Null for an instant that does not parse, rather than `NaNm`. A `since` in
 * the future (the reader's clock behind the doctor's) clamps to `0m`: the
 * colour is current, which is the true part of the answer.
 */
export const spanSince = (at: string, nowMs: number): string | null => {
  const atMs = Date.parse(at);
  if (Number.isNaN(atMs)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - atMs) / 60_000));
  const pair = (big: number, bigUnit: string, small: number, smallUnit: string): string =>
    small === 0 ? `${big}${bigUnit}` : `${big}${bigUnit} ${small}${smallUnit}`;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return pair(hours, "h", minutes % 60, "m");
  return pair(Math.floor(hours / 24), "d", hours % 24, "h");
};

/**
 * The strip, always four tiles in the same order, so the operator's eye finds
 * the same answer in the same place on every project.
 *
 * Each tile repeats a section's decision rather than making its own: the tones
 * are `mainTone`, `incidentTone` and `retryTone`, so a tile and the section
 * below it cannot disagree about the colour of the same fact.
 */
export function ciStrip(health: CiHealthView, nowMs: number): CiStripTile[] {
  const { main, incidents, lostTime, retries } = health;

  const [first] = incidents;
  const incidentDetail =
    first === undefined
      ? "none open"
      : incidents.length > 1
        ? `${first.subject} +${incidents.length - 1} more`
        : first.subject;
  // Worst of the open incidents: one that has taken main down outranks any
  // number that have not.
  const incidentsTone: CiStripTile["tone"] =
    incidents.length === 0 ? "neutral" : incidents.some((entry) => incidentTone(entry) === "bad") ? "bad" : "warn";

  // Neutral whatever the figure: it is reds × median BUILD time, an estimate,
  // and a red tile would present it as a measured cost.
  const lost: CiStripTile =
    lostTime.reds === 0
      ? { key: "lost", label: "CI time lost · 24h", value: "0", unit: "min", detail: "no known-flake reds", tone: "neutral", title: null }
      : lostTime.minutes === null
        ? {
            key: "lost",
            label: "CI time lost · 24h",
            value: "—",
            unit: null,
            detail: `${plural(lostTime.reds, "known-flake red")} · no build could be timed`,
            tone: "neutral",
            title: null,
          }
        : {
            key: "lost",
            label: "CI time lost · 24h",
            value: String(lostTime.minutes),
            unit: "min",
            detail: `${plural(lostTime.reds, "known-flake red")} · estimate`,
            tone: "neutral",
            title: null,
          };

  // A count from another day is said to be one, for the reason `retryTone`
  // gives: the store holds one day's figure and rolls it over lazily.
  const retriesTone = retryTone(retries);
  const retriesDetail =
    retries.day === null && retries.count === 0
      ? "none recorded yet"
      : retries.today
        ? retriesTone === "warn"
          ? "allowance spent"
          : `${Math.max(0, retries.cap - retries.count)} left today`
        : `on ${retries.day ?? "an unrecorded day"}, not today's count`;

  return [
    {
      key: "main",
      label: "Main",
      value: mainWord(main.state),
      unit: main.since === null ? null : spanSince(main.since, nowMs),
      detail: main.build === null ? "no build recorded" : `build #${main.build}`,
      tone: mainTone(main.state),
      title: main.since,
    },
    {
      key: "incidents",
      label: "Infra incidents",
      value: String(incidents.length),
      unit: "open",
      detail: incidentDetail,
      tone: incidentsTone,
      title: null,
    },
    lost,
    {
      key: "retries",
      label: "Retries today",
      value: String(retries.count),
      unit: `/ ${retries.cap}`,
      detail: retriesDetail,
      tone: retriesTone,
      title: null,
    },
  ];
}

/* ---------------------------------------------------- what needs attention */

/**
 * The muted count beside the "Needs attention" card's title:
 * `1 incident · 3 tests · 2 parked`. Null when all three are empty, which is
 * the panel's signal to draw no card at all — an empty "Needs attention" card
 * would ask for attention it has nothing to show.
 *
 * A zero part is dropped rather than printed: `0 incidents` beside a list of
 * flakes is a figure to read past, and the card only lists what is there.
 * `cases` is the whole count, every page of the table included, so the
 * summary agrees with the pager rather than with what one page shows.
 */
export function attentionSummary(counts: { incidents: number; cases: number; parked: number }): string | null {
  const parts = [
    counts.incidents > 0 ? plural(counts.incidents, "incident") : null,
    counts.cases > 0 ? plural(counts.cases, "test") : null,
    counts.parked > 0 ? `${counts.parked} parked` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/**
 * A case subject as the flake table draws it: the test's NAME on top, the file
 * it lives in under it. Split on the LAST ` > ` because a vitest id nests its
 * describe blocks with the same separator — `a.test.ts > suite > flaps` names
 * the test `flaps`, and splitting on the first would print `suite > flaps`
 * as its name. A subject with no ` > ` (an infra signature, a bare
 * file) is all name and has no path line.
 *
 * The describe blocks stay on the path side: they are where the test sits,
 * which is what that line is for, and the full subject is the row's `title`.
 */
export function testName(subject: string): { name: string; path: string | null } {
  const at = subject.lastIndexOf(" > ");
  if (at === -1) return { name: subject, path: null };
  return { name: subject.slice(at + 3), path: subject.slice(0, at) };
}

/**
 * A case's three costs as the table's one Cost cell:
 * `3 reds/72h · 1 on main · 2 dequeues`. Split into parts so the panel can set
 * the red count bold and the main reds in `caseTone`'s colour without
 * respelling either. `reds/72h` keeps the incident row's spelling, so the two
 * lists say the same window the same way.
 */
export interface CiCostParts {
  reds: string;
  redsWords: string;
  main: string;
  mainTone: "bad" | "neutral";
  dequeues: string;
}

export const costParts = (kase: CiCaseView): CiCostParts => ({
  reds: String(kase.redBuilds),
  redsWords: "reds/72h",
  main: `${kase.mainReds} on main`,
  mainTone: caseTone(kase),
  dequeues: plural(kase.dequeues, "dequeue"),
});

/* ------------------------------------------- the top of the phone page (#1030) */

/** The regression to name while main is red: the list is worst first, and a finished one no longer explains anything. */
export const worstRegression = (health: CiHealthView): CiCaseView | null =>
  health.cases.find((entry) => entry.kind === "regression" && entry.state !== "fixed" && entry.state !== "retired") ?? null;

/** One row of "Needs you": what only a person can move. */
export type NeedRow =
  | { type: "incident"; key: string; entry: CiCaseView }
  | { type: "case"; key: string; entry: CiCaseView }
  | { type: "parked"; key: string; entry: CiParkedView };

/** The record key of a parked ticket, which is the store's own. */
export const parkedKey = (entry: CiParkedView): string => `parked:${entry.issue}`;

/**
 * What waits for a person: the open incidents, those nobody was told about
 * first, then what the doctor handed over. A ticket parked on a case that was
 * handed over too is one thing to do, so only the case shows.
 */
export function needsYou(health: CiHealthView): NeedRow[] {
  const incident = (entry: CiCaseView): NeedRow => ({ type: "incident", key: entry.key, entry });
  const cases = health.cases.filter((entry) => entry.state === "handed-off");
  const ticketsOfCases = new Set(cases.map((entry) => entry.issue));
  return [
    ...health.incidents.filter((entry) => !entry.notified).map(incident),
    ...health.incidents.filter((entry) => entry.notified).map(incident),
    ...cases.map((entry): NeedRow => ({ type: "case", key: entry.key, entry })),
    ...health.parked
      .filter((entry) => entry.state === "handed-off" && !ticketsOfCases.has(entry.issue))
      .map((entry): NeedRow => ({ type: "parked", key: parkedKey(entry), entry })),
  ];
}

/**
 * A parked ticket's reason. It is a case key or a sentence, and a sentence may
 * hold a colon of its own, which `subjectOf` would cut at.
 */
export const ruleText = (rule: string): string =>
  CI_CASE_KINDS.some((kind) => rule.startsWith(`${kind}:`)) ? subjectOf(rule) : rule;

/** `5 reds in 72 h`. */
export const redsText = (entry: CiCaseView): string => `${plural(entry.redBuilds, "red")} in 72 h`;

/** Whether anybody was told of an incident, which is the whole of the doctor's response to one. */
export const reportedText = (entry: CiCaseView): { text: string; tone?: "warn" } =>
  entry.notified ? { text: "reported" } : { text: "not reported yet", tone: "warn" };

export interface NeedText {
  title: string;
  /** Without the ticket's number, which the tracker spells. */
  facts: { text: string; tone?: "warn" }[];
  tone: "bad" | "warn";
}

/** A "Needs you" row in words. */
export function needText(row: NeedRow): NeedText {
  switch (row.type) {
    case "incident":
      return {
        title: row.entry.subject,
        facts: [{ text: row.entry.kind }, reportedText(row.entry), { text: redsText(row.entry) }],
        tone: incidentTone(row.entry),
      };
    case "case":
      return {
        title: testName(row.entry.subject).name,
        facts: [{ text: row.entry.kind }, { text: stateWord(row.entry.state) }],
        tone: caseTone(row.entry) === "bad" ? "bad" : "warn",
      };
    case "parked":
      return {
        title: row.entry.rule === null ? "Parked ticket" : ruleText(row.entry.rule),
        facts: [{ text: "parked" }, { text: stateWord(row.entry.state) }],
        tone: "warn",
      };
  }
}

/** The cases of a kind that a search finds, for the desktop's table and the phone's fold alike. */
export const matchingCases = (cases: readonly CiCaseView[], kind: string, query: string): CiCaseView[] =>
  cases.filter(
    (entry) => (kind === "all" || entry.kind === kind) && matchesQuery(query, entry.subject, entry.issue, entry.pr, entry.heldBy, stateWord(entry.state)),
  );

/** The "Tests" fold closed. The kind is the doctor's own word, so it takes no plural; empty when there is no case. */
export const testsSummary = (cases: readonly CiCaseView[]): string =>
  CI_CASE_KINDS.map((kind) => ({ kind, count: cases.filter((entry) => entry.kind === kind).length }))
    .filter(({ count }) => count > 0)
    // The sort is stable, so a tie stays in the order of `CI_CASE_KINDS`.
    .sort((a, b) => b.count - a.count)
    .map(({ kind, count }) => `${count} ${kind}`)
    .join(", ");

/** The "Parked tickets" fold closed. Only the states in which somebody has the fix: the rest are all waiting for one. */
export const parkedSummary = (parked: readonly CiParkedView[]): string =>
  (["fixing", "handed-off"] as const)
    .map((state) => ({ state, count: parked.filter((entry) => entry.state === state).length }))
    .filter(({ count }) => count > 0)
    .map(({ state, count }) => `${count} ${stateWord(state)}`)
    .join(", ") || "waiting for a fix";

/** A test row's second line. The holder wins over the ticket: who is on it now says more than where it was filed. */
export function caseFacts(entry: CiCaseView, ref: (issue: number) => string): string[] {
  const facts = [entry.kind, stateWord(entry.state)];
  if (entry.heldBy !== null) return [...facts, entry.heldBy];
  return entry.issue === null ? facts : [...facts, ref(entry.issue)];
}

/** A parked ticket and what it waits for. `ref` is passed in because the tracker spells the number. */
export const parkedTitle = (entry: CiParkedView, ref: (issue: number) => string): string =>
  `${ref(entry.issue)} ${entry.rule === null ? "no reason recorded" : ruleText(entry.rule)}`;

/** A parked row's second line. */
export const parkedFacts = (entry: CiParkedView): string[] => [
  stateWord(entry.state),
  ...(entry.heldBy === null ? [] : [entry.heldBy]),
  entry.unparks.length === 0 ? "never unparked" : `unparked ${plural(entry.unparks.length, "time")}`,
];

/** The "Cost" fold closed: the day's time lost to flakes, and the median CI wait. */
export function costSummary({ lostTime, waits }: CiHealthView): string {
  const { reds, minutes } = lostTime;
  // As in `ciCounters`: reds that could not be timed still cost something.
  const lost = reds === 0 ? "no flake reds in 24 h" : minutes === null || minutes === 0 ? plural(reds, "flake red") : `${minutes} min lost`;
  const { ciMinutes } = waits.day;
  // A worktree nobody could read may hold the wait, so only a full read may say there was none.
  const wait = ciMinutes !== null ? `${ciMinutes} min CI wait` : waits.unreadable.length > 0 ? "CI wait unknown" : "no CI wait";
  return `${lost}, ${wait}`;
}

/** The "History" fold closed. An abandoned revert is the only one named: nobody is working on it any more. */
export function historySummary({ metrics, reverts }: CiHealthView): string {
  const reds = metrics.reds === 0 ? "no flake reds" : plural(metrics.reds, "flake red");
  const days = trendState(ciTrend(metrics)) === "unrecorded" ? "no days recorded yet" : `${reds} in ${plural(metrics.days.length, "day")}`;
  const abandoned = reverts.filter((entry) => entry.state === "abandoned").length;
  return abandoned === 0 ? days : `${days}, ${plural(abandoned, "revert")} abandoned`;
}

/** "The doctors" fold closed. `ref` is passed in because the tracker spells the number. */
export function doctorsSummary(rows: readonly CiHealthDoctorRow[], healthKnown: boolean, ref: (issue: number) => string): string {
  const held = (entry: CiCaseView | null): string => {
    if (entry === null) return healthKnown ? "no case" : "case unknown";
    if (entry.kind !== "parked") return testName(entry.subject).name;
    // A parked case's subject is only the ticket's number, which says nothing alone.
    return `parked ticket ${/^\d+$/.test(entry.subject) ? ref(Number(entry.subject)) : entry.subject}`;
  };
  return rows.map((row) => `${row.loop}: ${held(row.case)}`).join(", ");
}

const clampDay = (index: number, count: number): number => Math.max(0, Math.min(index, count - 1));

/** The day column under a touch `x` px from the plot's left edge. A plot with no width yet gives today, the last one. */
export function nearestDay(x: number, width: number, count: number): number {
  const index = width > 0 ? Math.floor((x / width) * count) : count - 1;
  return clampDay(Number.isNaN(index) ? count - 1 : index, count);
}

/** The day a key moves the chart to from the day `at`; null for a key that is not the chart's, so the page keeps it. */
export function dayAfterKey(key: string, at: number, count: number): number | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampDay(at - 1, count);
    case "ArrowRight":
    case "ArrowUp":
      return clampDay(at + 1, count);
    case "Home":
      return 0;
    case "End":
      return clampDay(count - 1, count);
    default:
      return null;
  }
}

/** The record key of a revert, which the store keys by its commit. */
export const revertKey = (entry: CiRevertView): string => `revert:${entry.culprit}`;

export const shortCommit = (entry: CiRevertView): string => entry.culprit.slice(0, 7);

/** An abandoned revert left its commit on main, with nobody to take it off. */
export const revertTone = (entry: CiRevertView): "warn" | "neutral" => (entry.state === "abandoned" ? "warn" : "neutral");

/** A revert row's second line. */
export const revertFacts = (entry: CiRevertView, ref: (issue: number) => string): string[] => [
  ref(entry.issue),
  ...(entry.forwardIssue === null ? [] : [`forward fix ${ref(entry.forwardIssue)}`]),
];

/** The first thing on the phone page: main's colour, and who is on it. */
export interface MainBlockView {
  title: string;
  tone: "good" | "bad" | "warn" | "neutral";
  /** `5h`, beside the title; null when nobody recorded since when. */
  age: string | null;
  build: string | null;
  line: { text: string; tone: "warn" | "neutral" } | null;
  /** The case a tap opens; null when the block is no control. */
  opens: string | null;
}

/** "is on it" and not "caused by": the store knows the open regressions, not which one turned this build red. */
function redLine(regression: CiCaseView | null): NonNullable<MainBlockView["line"]> {
  if (regression === null) return { text: "No regression found yet", tone: "neutral" };
  const { name } = testName(regression.subject);
  // First: the doctor's lease outlives the hand-off, for as long as its run renews it.
  if (regression.state === "handed-off") return { text: `Handed to a person: ${name}`, tone: "neutral" };
  if (regression.heldBy !== null) return { text: `${regression.heldBy} is on it: ${name}`, tone: "neutral" };
  return { text: `No doctor is on it: ${name}`, tone: "warn" };
}

export function mainBlock({ health, problem }: Pick<CiHealthPanelView, "health" | "problem">, nowMs: number): MainBlockView {
  if (health === null) {
    const line = { text: problem ?? "The store could not be read.", tone: "warn" } as const;
    return { title: "CI health is unknown", tone: "warn", age: null, build: null, line, opens: null };
  }
  const { state, since, build } = health.main;
  const regression = state === "red" ? worstRegression(health) : null;
  const calm = state === "green" && needsYou(health).length === 0;
  return {
    title: `Main is ${mainWord(state)}`,
    tone: mainTone(state),
    age: since === null ? null : spanSince(since, nowMs),
    build: build === null ? "no build recorded" : `build #${build}`,
    line: state === "red" ? redLine(regression) : calm ? { text: "Nothing needs you.", tone: "neutral" } : null,
    opens: regression?.key ?? null,
  };
}

export interface CiCounter {
  id: "incidents" | "handed-off" | "retries" | "parked" | "tests" | "lost";
  count: number;
  label: string;
  /** What stands in for the number, after the word: `Retries 6/6`. */
  value?: string;
  tone: "bad" | "warn" | "neutral";
}

/** The phone's counters in their order, zeros left out. The colours are the ones of the desktop's tiles. */
export function ciCounters(health: CiHealthView): CiCounter[] {
  const { incidents, retries, parked, cases, lostTime } = health;
  const noun = (count: number, word: string): string => (count === 1 ? word : `${word}s`);
  const handedOff = needsYou(health).filter((row) => row.type !== "incident").length;
  // Reds that could not be timed, or took under a minute, still cost something: the count says so where the minutes cannot.
  const lost: Pick<CiCounter, "count" | "label"> =
    lostTime.minutes === null || lostTime.minutes === 0
      ? { count: lostTime.reds, label: noun(lostTime.reds, "flake red") }
      : { count: lostTime.minutes, label: "min lost" };
  const all: CiCounter[] = [
    { id: "incidents", count: incidents.length, label: noun(incidents.length, "incident"), tone: incidents.some((entry) => incidentTone(entry) === "bad") ? "bad" : "warn" },
    { id: "handed-off", count: handedOff, label: "handed off", tone: "warn" },
    // Another day's count says nothing of what the doctor can still do today.
    { id: "retries", count: retries.today ? retries.count : 0, label: "Retries", value: `${retries.count}/${retries.cap}`, tone: retryTone(retries) },
    { id: "parked", count: parked.length, label: "parked", tone: "neutral" },
    { id: "tests", count: cases.length, label: noun(cases.length, "test"), tone: "neutral" },
    { id: "lost", ...lost, tone: "neutral" },
  ];
  return all.filter((counter) => counter.count > 0);
}

/** The day's retries as a sentence: on a desktop they are a tile. */
export function retryLine(retries: CiRetriesView): { text: string; tone: "neutral" | "warn" } {
  const { count, cap, day, today } = retries;
  if (day === null && count === 0) return { text: "No retry recorded yet", tone: "neutral" };
  if (!today) return { text: `${count} of ${cap} retries spent on ${day ?? "an unrecorded day"}, not today`, tone: "neutral" };
  return { text: `${count} of ${cap} retries spent today`, tone: retryTone(retries) };
}

/** Each repository's main colour, for the picker; null when it was not measured or not read. */
export function repoMains(data: Dashboard, repos: readonly { key: string; home: boolean }[]): Record<string, "red" | "green" | null> {
  const colour = (repo: { key: string; home: boolean }): "red" | "green" | null => {
    const state = ciHealthPanel(data, repo.home ? undefined : repo.key)?.health?.main.state;
    return state === "red" || state === "green" ? state : null;
  };
  return Object.fromEntries(repos.map((repo) => [repo.key, colour(repo)]));
}
