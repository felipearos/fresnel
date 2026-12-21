import { ArrowRight, GitMerge, Hourglass, ListChecks, Lock, ShieldCheck, SquareCheckBig } from "lucide-react";
import { SpecRow, type Spec } from "./specs";

/**
 * One real run, drawn as a timeline: ticket #143, filed by the factory itself,
 * built and merged by the rafa loop as PR #149 on 2 December 2026 (times UTC,
 * from the PR's timeline and the loop's journal).
 */

const RUN_URL = "https://github.com/felipearos/fresnel/pull/149";

// Minutes after 11:30 UTC.
const START = 0;
const END = 60;
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return (h - 11) * 60 + m - 30;
};
const pct = (minutes: number) => `${((minutes - START) / (END - START)) * 100}%`;

type Mark = { time: string; label: string; tone?: "warn" | "ok" };
type Lane = { name: string; from: string; to: string; idle?: boolean; marks: Mark[] };

const LANES: Lane[] = [
  {
    name: "Claim, code and test",
    from: "11:34",
    to: "11:49",
    marks: [
      { time: "11:34", label: "Claimed" },
      { time: "11:49", label: "PR opened" },
    ],
  },
  {
    name: "CI and review",
    from: "11:49",
    to: "12:10",
    idle: true,
    marks: [
      { time: "11:53", label: "1 P2", tone: "warn" },
      { time: "12:10", label: "Clean", tone: "ok" },
    ],
  },
  {
    name: "Fix the finding",
    from: "11:53",
    to: "12:09",
    marks: [{ time: "12:09", label: "Pushed with a test" }],
  },
  {
    name: "Merge queue",
    from: "12:10",
    to: "12:21",
    idle: true,
    marks: [{ time: "12:21", label: "Merged", tone: "ok" }],
  },
];


const FLOW_SPECS: Spec[] = [
  {
    name: "Claims",
    icon: Lock,
    description:
      "A coder takes a ticket by claiming it: a label on the issue that everyone can see, plus a lease the factory keeps. Two coders never build the same ticket, and a claim survives a restart.",
    preview: { title: "#143 CI waits on a check that never reports", meta: ["ready-for-agent", "rafa-wip", "lease held"], body: "Claimed by rafa from its gate at 11:34." },
    previewLabel: "A claimed ticket",
    properties: [
      ["ready-for-agent", "Marks a ticket a loop may take"],
      ["<loop>-wip", "Shows which loop holds the ticket"],
      ["Lease", "The factory's own record of the claim; it survives restarts"],
      ["## Blocked by", "The ticket waits until the issues listed there close"],
      [".ralph/plan.md", "Tickets fenced there are never picked"],
    ],
  },
  {
    name: "Self-reviews",
    icon: SquareCheckBig,
    description:
      "Before a pull request exists, the coder's diff gets three separate reviews. Each axis can run on its own runner and model.",
    preview: { title: "Three reviews of one diff", meta: ["standards", "spec", "correctness"], body: "Findings go back to the coder before anything is pushed." },
    previewLabel: "The review axes",
    properties: [
      ["review.standards", "Checks the diff against the house rules in AGENTS.md"],
      ["review.spec", "Checks each of the ticket's acceptance criteria"],
      ["review.correctness", "Looks for bugs, edge cases and missing tests"],
      ["models/models.json", "Picks the runner, model and effort for each axis"],
    ],
  },
  {
    name: "Local gates",
    icon: ListChecks,
    description:
      "Typecheck, lint and the full test suite run before the push. The pull request carries the ticket's link and acceptance criteria, so the reviewer reads what was asked.",
    preview: { title: "PR #149", meta: ["typecheck", "lint", "472 test files"], body: "Closes #143. Ticket link and its three acceptance criteria in the body." },
    previewLabel: "A pull request at open",
    properties: [
      ["typecheck", "Must pass before the push"],
      ["lint", "Must pass before the push"],
      ["tests", "The full suite, not only the touched files"],
      ["pr-ref --criteria", "Writes the ticket link and its criteria into the PR body"],
    ],
  },
  {
    name: "CI waits",
    icon: Hourglass,
    description:
      "Waiting for CI goes back to the supervisor, so no model is running while checks run. A fresh session picks the pull request up with the result.",
    preview: { title: "AWAIT_PR 149 ci", meta: ["no tokens", "supervisor"], body: "The session ends; the supervisor polls the checks and wakes the next one." },
    previewLabel: "A wait handed back",
    properties: [
      ["AWAIT_PR", "Ends the session and hands the wait to the supervisor"],
      ["passed", "The next session moves on to review and merge"],
      ["failed", "The next session diagnoses the red check"],
      ["cancelled", "The build was stopped before anything failed; the next session starts a new one"],
      ["conflicting", "Ends the wait early: GitHub runs no checks on a conflict"],
      ["missing-check", "Ends the wait early when a required check will never report"],
    ],
  },
  {
    name: "Review gate",
    icon: ShieldCheck,
    description:
      "A merge needs no open review thread on the exact final commit. The coder reads each finding against the code, fixes the real ones and replies on every thread.",
    preview: { title: "Review threads on 615d24ba", meta: ["0 open", "1 fixed"], body: "The P2 finding was fixed with a test that fails on the old head." },
    previewLabel: "A clean review",
    properties: [
      ["P1 and P2", "Every real finding is fixed, with a test where it has behaviour"],
      ["P3", "Fixed at the coder's judgment"],
      ["review-threads.ts", "Lists every thread still waiting on a reply"],
      ["Reply on every thread", "Fixed or not, never resolved without a reply"],
    ],
  },
  {
    name: "Merge",
    icon: GitMerge,
    description:
      "Once CI is green and the review is clean, the coder merges, closes the ticket and writes a journal entry the next run reads.",
    preview: { title: "Merged #149", meta: ["mergify", "batch build green"], body: "Closed #143 and retired the learning that filed it." },
    previewLabel: "After the merge",
    properties: [
      ["mergify", "Merges through a Mergify queue"],
      ["github-queue", "Merges through GitHub's merge queue"],
      ["direct", "Merges the pull request itself"],
      ["journal/", "One entry per run: outcome, decisions, notes for the next run"],
    ],
  },
];

const TICKS = ["11:30", "11:40", "11:50", "12:00", "12:10", "12:20", "12:30"];

const LOG = [
  { time: "11:34", text: "rafa claimed #143" },
  { time: "11:49", text: "PR #149 opened, 472 test files green" },
  { time: "11:53", text: "review: 1 P2 thread", tone: "warn" },
  { time: "12:09", text: "fixed, and replied on the thread" },
  { time: "12:10", text: "review threads: 0 open", tone: "ok" },
  { time: "12:21", text: "merged, learning retired", tone: "ok" },
] as const;

const toneText = { warn: "text-[oklch(0.75_0.12_75)]", ok: "text-[oklch(0.7_0.12_162)]" } as const;
const toneMark = {
  warn: "border-[oklch(0.75_0.12_75)] bg-[oklch(0.75_0.12_75/0.25)]",
  ok: "border-[oklch(0.7_0.12_162)] bg-[oklch(0.7_0.12_162/0.25)]",
} as const;

function Timeline() {
  return (
    <div aria-hidden className="relative min-w-[640px] px-6 pt-5 pb-8">
      <div className="relative h-12 border-b border-border/70">
        {TICKS.map((tick) => (
          <div key={tick} className="absolute top-0 bottom-0" style={{ left: pct(at(tick)) }}>
            <div className="-translate-x-1/2 font-mono text-[11px] text-muted-foreground">{tick}</div>
          </div>
        ))}
      </div>
      <div className="relative">
        {TICKS.map((tick) => (
          <div
            key={tick}
            className="absolute top-0 bottom-0 border-l border-dashed border-border/50"
            style={{ left: pct(at(tick)) }}
          />
        ))}
        {LANES.map(({ name, from, to, idle, marks }) => (
          <div key={name} className="relative h-[92px]">
            <div className="absolute top-5 font-mono text-[12px] text-card-foreground/90" style={{ left: pct(at(from)) }}>
              {name}
            </div>
            <div
              className={
                "absolute top-11 h-6 rounded-md border " +
                (idle
                  ? "border-dashed border-border bg-[repeating-linear-gradient(135deg,transparent_0_6px,oklch(1_0_0/0.03)_6px_12px)]"
                  : "border-border bg-card")
              }
              style={{ left: pct(at(from)), width: `calc(${pct(at(to))} - ${pct(at(from))})` }}
            />
            {marks.map(({ time, label, tone }) => (
              <div key={label} className="absolute top-11" style={{ left: pct(at(time)) }}>
                <div
                  className={
                    "mt-[7px] size-2.5 -translate-x-1/2 rotate-45 border " +
                    (tone ? toneMark[tone] : "border-muted-foreground bg-background")
                  }
                />
                <div
                  className={
                    "mt-2.5 -translate-x-1/2 text-[11px] whitespace-nowrap " + (tone ? toneText[tone] : "text-muted-foreground")
                  }
                >
                  {label}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function RunLog() {
  return (
    <div className="rounded-xl border border-border bg-card/95 p-5 shadow-[0_24px_60px_oklch(0_0_0/0.5)] backdrop-blur sm:p-6">
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-[14px] font-medium">Run log</div>
        <div className="font-mono text-[11px] text-muted-foreground">PR #149 · UTC</div>
      </div>
      <ol className="mt-4 space-y-2.5">
        {LOG.map(({ time, text, ...rest }) => {
          const tone = "tone" in rest ? rest.tone : undefined;
          return (
            <li key={time + text} className="flex gap-3 font-mono text-[12px]">
              <span className="shrink-0 text-muted-foreground">{time}</span>
              <span className={tone ? toneText[tone] : "text-card-foreground/90"}>{text}</span>
            </li>
          );
        })}
      </ol>
      <div className="mt-5 border-t border-border/70 pt-4 text-[13px] text-muted-foreground">
        47 minutes, no person involved. The ticket was filed by the factory too.
      </div>
    </div>
  );
}

export function Flow() {
  return (
    <section id="flow" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <div className="grid gap-6 lg:grid-cols-2 lg:gap-16">
        <h2 className="text-gradient text-[34px] leading-[1.05] font-semibold tracking-[-0.03em] sm:text-[52px]">
          From claim
          <br />
          to merge
        </h2>
        <div>
          <p className="text-[19px] leading-relaxed text-card-foreground/90 sm:text-[21px]">
            One run takes a ticket the whole way: plan, code and tests, three self-reviews, the checks, a review of the
            exact final commit, then the merge. This one was real, on 2 December.
          </p>
          <a
            href={RUN_URL}
            className="mt-6 inline-flex items-center gap-1.5 text-[15px] text-muted-foreground transition-colors hover:text-foreground"
          >
            Read the pull request <ArrowRight className="size-4" />
          </a>
        </div>
      </div>
      <div className="edge-fade relative mt-14 lg:mt-20">
        <div className="pointer-events-none absolute -inset-x-10 top-0 h-72 bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.14),transparent_65%)] blur-2xl" />
        <div className="relative overflow-x-auto rounded-xl border border-border bg-background/60 lg:mr-[30%] lg:min-h-[600px] lg:overflow-hidden">
          <Timeline />
        </div>
        <div className="relative mt-4 lg:absolute lg:top-16 lg:right-0 lg:mt-0 lg:w-[40%]">
          <RunLog />
        </div>
      </div>
      <SpecRow specs={FLOW_SPECS} />
    </section>
  );
}
