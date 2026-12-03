import { Images, LayoutList, MessageSquareText, NotebookPen, ScrollText } from "lucide-react";
import { SpecRow, SplitHead, type Spec } from "./specs";

/**
 * A project's backlog beside the side panel's pull requests: real screens, the
 * backlog from the demo and the panel from the factory's own project (the demo
 * does not serve the panel yet).
 */

const DEMO_BACKLOG = "https://fresnel-demo.vercel.app/p/acme-shop/backlog";

/**
 * Real screens, taken by dashboard/site/scripts/shots.ts
 * (`review-backlog`, `review-pulls`). Retake them with that script, not by hand,
 * so the crop stays the same; the README's "Screenshots" says when.
 */
function DemoShot({ name, alt, width, height }: { name: string; alt: string; width: number; height: number }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card p-1.5">
      <img src={`/shots/${name}.webp`} alt={alt} width={width} height={height} loading="lazy" decoding="async" className="w-full rounded-lg" />
    </div>
  );
}

const REVIEW_SPECS: Spec[] = [
  {
    name: "Backlog",
    icon: LayoutList,
    description:
      "The backlog as the loops read it: what starts now, what waits behind what, what is claimed and what is blocked. The dashboard only looks; every change goes through the factory's own commands.",
    preview: { title: "acme-shop backlog", meta: ["By spec", "By state"], body: "5 ready, 1 in flight, 3 waiting on you." },
    previewLabel: "The backlog view",
    properties: [
      ["By spec", "Groups tickets under the spec they belong to"],
      ["By state", "Groups them as for you, ready now, in flight, occupied and blocked"],
      ["Waiting on you", "Counts what is ready-for-human, needs-info, held or untriaged"],
      ["Read-only", "The page never writes; the operator commands do"],
    ],
  },
  {
    name: "Pull request body",
    icon: ScrollText,
    description: "Every pull request a loop opens carries its ticket and the ticket's acceptance criteria, so a reviewer, human or Qodo, checks it against what was asked.",
    preview: { title: "PR #420 Export orders as CSV", meta: ["Closes #412", "3 criteria"], body: "Each criterion with how it was checked." },
    previewLabel: "What a reviewer opens",
    properties: [
      ["Closes #<n>", "Links and closes the ticket on merge"],
      ["Ticket: <url>", "The ticket's own link, for any tracker"],
      ["### Acceptance criteria", "Copied from the ticket, unticked and in order"],
      ["pr-ref --criteria", "The command that writes all three"],
    ],
  },
  {
    name: "Screenshots",
    icon: Images,
    description: "When a pull request changes a screen, it carries before and after shots of each one, side by side in its body.",
    preview: { title: "Checkout, before and after", meta: ["before", "after"], body: "The pay button is enabled once the address autofills." },
    previewLabel: "A UI change",
    properties: [
      ["Before", "The screen on the base branch"],
      ["After", "The same screen on the pull request"],
      ["Side by side", "In the PR body, one pair per changed screen"],
    ],
  },
  {
    name: "Merge comment",
    icon: MessageSquareText,
    description: "When a loop merges, it says what it left for you: every Low finding it chose not to fix, with a link and a one-line reason.",
    preview: { title: "Merged #420", meta: ["CI green", "Qodo clean", "1 Low left"], body: "Low findings for the operator: a naming nit in csv-cell.ts." },
    previewLabel: "After the merge",
    properties: [
      ["### Low findings for the operator", "Each Low finding left, with its link and why"],
      ["Fixed findings", "Answered in the one @qodo comment before the merge"],
    ],
  },
  {
    name: "Journal",
    icon: NotebookPen,
    description: "Every run writes one journal entry, pushed with the code: what happened, what was decided, which files changed, and what the next run should know.",
    preview: { title: "rafa · #412", meta: ["merged", "4 files"], body: "Next run: the CSV writer streams; don't buffer the export again." },
    previewLabel: "A journal entry",
    properties: [
      ["Outcome", "How the run ended"],
      ["Files touched", "What the run changed"],
      ["Key decisions", "The calls made during the run, and why"],
      ["For the next iteration", "Dead ends, so nobody repeats them"],
      ["journal/", "Read by the next run of any loop before it picks work"],
    ],
  },
];

export function Review() {
  return (
    <section id="review" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SplitHead
        title={
          <>
            Review what
            <br />
            it shipped
          </>
        }
        lead="Every pull request arrives with its ticket, its criteria and the review that cleared it. The backlog shows what is ready, what is in flight and what waits on you, and the side panel lists every open pull request with its diff size and checks."
        link={{ href: DEMO_BACKLOG, label: "Open a backlog in the demo" }}
      />
      <div className="edge-fade relative mt-14 lg:mt-20">
        <div className="pointer-events-none absolute -inset-x-10 top-0 h-72 bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.12),transparent_65%)] blur-2xl" />
        <div className="relative lg:mr-[30%]">
          <DemoShot
            name="review-backlog"
            alt="The demo's acme-shop backlog by state: three tickets waiting on you, five ready now, and one in flight, held by the ralph loop"
            width={2184}
            height={1380}
          />
        </div>
        <div className="relative mt-4 shadow-[0_24px_60px_oklch(0_0_0/0.55)] lg:absolute lg:top-[10%] lg:right-0 lg:mt-0 lg:w-[38%]">
          <DemoShot
            name="review-pulls"
            alt="The dashboard's side panel on the factory's own project: open pull requests grouped as ready to merge and testing, each with its additions and deletions, branch and checks"
            width={960}
            height={1200}
          />
        </div>
      </div>
      <SpecRow specs={REVIEW_SPECS} />
    </section>
  );
}
