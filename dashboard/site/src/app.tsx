import {
  ArrowRight,
  Bug,
  CircleCheck,
  CircleDot,
  GitMerge,
  GitPullRequest,
  Inbox,
  ListChecks,
  Menu,
  ShieldCheck,
  Tag,
  Workflow,
} from "lucide-react";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Agents } from "./agents";
import { FeaturesGrid } from "./features";
import { Flow } from "./flow";
import { HEADLINES, NumbersGrid } from "./numbers";
import { Review } from "./review";
import { JUDGMENT_VIGNETTES, LineupVignette, STEP_VIGNETTES, VIGNETTES } from "./vignettes";

/** The playable demo: a separate deployment, so the landing page can stay static. */
const DEMO_URL = "https://fresnel-demo.vercel.app";
const REPO_URL = "https://github.com/felipearos/fresnel";

/** GitHub's mark (Octicons `mark-github`, MIT); lucide ships no brand icons. */
function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function App() {
  return (
    <div className="min-h-dvh overflow-x-clip">
      <Nav />
      <main>
        <Hero />
        <Stats />
        <Crew />
        <Agents />
        <Flow />
        <Pipeline />
        <Review />
        <Features />
        <Judgment />
        <Numbers />
        <Runners />
        <Cta />
      </main>
      <Footer />
    </div>
  );
}

function Logo() {
  return (
    <a href="/" className="flex items-center text-[15px] font-medium tracking-tight text-foreground">
      Fresnel
    </a>
  );
}

const NAV_LINKS = [
  { label: "Crew", href: "#crew" },
  { label: "How it ships", href: "#pipeline" },
  { label: "Features", href: "#features" },
  { label: "Numbers", href: "#numbers" },
  { label: "Runners", href: "#runners" },
  { label: "GitHub", href: REPO_URL },
];

function MobileMenu() {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Open menu">
          <Menu className="size-4" />
        </Button>
      </SheetTrigger>
      <SheetContent side="top" className="px-4 pt-3 pb-5">
        <SheetTitle className="flex h-8 items-center gap-2 text-[15px] font-medium tracking-tight">
          Fresnel
        </SheetTitle>
        <SheetDescription className="sr-only">Sections of this page, the demo and the source.</SheetDescription>
        <nav className="mt-4 flex flex-col">
          {NAV_LINKS.map(({ label, href }) => (
            <SheetClose asChild key={label}>
              <a
                href={href}
                className="flex h-12 items-center justify-between border-b border-border/60 text-[17px] tracking-tight text-foreground"
              >
                {label}
                <ArrowRight className="size-4 text-muted-foreground" />
              </a>
            </SheetClose>
          ))}
        </nav>
        <Button asChild size="lg" className="mt-5 w-full">
          <a href={DEMO_URL}>
            Try the demo <ArrowRight className="size-4" />
          </a>
        </Button>
      </SheetContent>
    </Sheet>
  );
}

function Nav() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/70 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-8">
          <Logo />
          <nav className="hidden items-center gap-6 text-[13px] text-muted-foreground md:flex">
            {NAV_LINKS.filter(({ href }) => href !== REPO_URL).map(({ label, href }) => (
              <a key={label} className="transition-colors hover:text-foreground" href={href}>
                {label}
              </a>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
            <a href={REPO_URL}>
              <GitHubIcon className="size-4" /> GitHub
            </a>
          </Button>
          <Button asChild size="sm">
            <a href={DEMO_URL}>Open demo</a>
          </Button>
          <MobileMenu />
        </div>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="relative mx-auto max-w-6xl px-4 pt-20 sm:px-6 sm:pt-28">
      <a
        href={DEMO_URL}
        className="rise inline-flex items-center gap-2 rounded-full border border-border bg-card/60 py-1 pr-3 pl-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <Badge variant="info" className="rounded-full px-2 py-0.5 text-[11px] normal-case">New</Badge>
        A playable demo, right in your browser
        <ArrowRight className="size-3.5" />
      </a>
      <h1 className="rise rise-2 text-gradient mt-6 max-w-4xl text-[44px] leading-[1.05] font-semibold tracking-[-0.035em] sm:text-[72px]">
        The software factory that ships your backlog
      </h1>
      <p className="rise rise-3 mt-6 max-w-xl text-[17px] leading-relaxed text-muted-foreground sm:text-lg">
        Fresnel is a crew of AI coding agents that works a GitHub backlog on its own. It takes a ticket,
        builds it, reviews it, gets it through CI and code review, and merges it. You decide what is worth
        building.
      </p>
      <div className="rise rise-4 mt-9 flex flex-wrap items-center gap-3">
        <Button asChild size="lg">
          <a href={DEMO_URL}>
            Try the demo <ArrowRight className="size-4" />
          </a>
        </Button>
        <Button asChild size="lg" variant="secondary">
          <a href={REPO_URL}>
            <GitHubIcon className="size-4" /> GitHub
          </a>
        </Button>
      </div>

      <TicketFlow />

      <div className="tilt relative mt-14 sm:mt-16">
        <div>
          <div className="pointer-events-none absolute -inset-x-20 -top-24 h-72 bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.28),transparent_65%)] blur-2xl" />
          <div className="shot-frame relative">
            <div className="relative overflow-hidden rounded-xl border border-border bg-card p-1.5">
              <Shot
                name="factory"
                eager
                alt="The Fresnel dashboard: seven projects and 27 agents at work, with the tickets that need a person on top"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A 2x demo screenshot, with a 1x variant for narrow screens. */
function Shot({ name, alt, eager }: { name: string; alt: string; eager?: boolean }) {
  return (
    <div className="overflow-hidden rounded-lg">
      <img
        src={`/shots/${name}.webp`}
        srcSet={`/shots/${name}-1440.webp 1440w, /shots/${name}.webp 2880w`}
        sizes="(min-width: 1152px) 1092px, (min-width: 640px) calc(100vw - 60px), 175vw"
        alt={alt}
        className="w-[175%] max-w-none sm:w-full"
        width={2880}
        height={1800}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : undefined}
        decoding="async"
      />
    </div>
  );
}

const FLOW = [
  { label: "issue", icon: CircleDot },
  { label: "triaged", icon: Tag },
  { label: "PR", icon: GitPullRequest },
  { label: "CI", icon: CircleCheck },
  { label: "merged", icon: GitMerge },
];

/** The path every ticket takes, as a strip under the hero's buttons. */
function TicketFlow() {
  return (
    <div className="rise rise-4 mt-10 max-w-xl">
      <ol aria-label="A ticket's path: issue, triaged, pull request, CI, merged" className="flex items-center">
        {FLOW.map(({ label, icon: Icon }, index) => (
          <Fragment key={label}>
            <li
              className="flow-node flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border px-2 font-mono text-[11px] sm:px-2.5 sm:text-[12px]"
              style={{ "--flow-i": index } as CSSProperties}
            >
              <Icon className="hidden size-3.5 min-[420px]:block" />
              {label}
            </li>
            {index < FLOW.length - 1 && (
              <li
                aria-hidden="true"
                className="flow-link h-px min-w-2 flex-1 bg-border"
                style={{ "--flow-i": index } as CSSProperties}
              />
            )}
          </Fragment>
        ))}
      </ol>
    </div>
  );
}

function Stats() {
  const stats = [
    [HEADLINES.total, "tickets merged by agents"],
    [HEADLINES.codebases, "codebases, this one among them"],
    [HEADLINES.outsideHours, "merged outside working hours"],
    [HEADLINES.findingsFixed, `of review findings fixed, last ${HEADLINES.qodoPrs} PRs here`],
  ];
  return (
    <section className="mx-auto mt-14 max-w-6xl px-4 sm:px-6">
      <p className="text-center text-[13px] text-muted-foreground">
        Running since {HEADLINES.since}. A snapshot from {HEADLINES.asOf}.
      </p>
      <div className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4">
        {stats.map(([value, label]) => (
          <div key={label} className="bg-background px-4 py-6 sm:px-6 sm:py-7">
            <div className="text-3xl font-semibold tracking-tight">{value}</div>
            <div className="mt-1 text-[13px] text-muted-foreground">{label}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function SectionHead({ eyebrow, title, children }: { eyebrow: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="max-w-2xl">
      <div className="flex items-center gap-2 text-[13px] font-medium text-accent-ink">
        <span className="size-1.5 rounded-full bg-primary" />
        {eyebrow}
      </div>
      <h2 className="text-gradient mt-4 text-[34px] leading-[1.1] font-semibold tracking-[-0.03em] sm:text-[48px]">
        {title}
      </h2>
      {children && <p className="mt-5 text-[17px] leading-relaxed text-muted-foreground">{children}</p>}
    </div>
  );
}

const ROLES = [
  { name: "coder", does: "Claims a ready ticket, plans, writes the code and tests, and shepherds the PR to merge.", never: "Triage" },
  { name: "triager", does: "Turns untriaged issues into buildable tickets, or says why it can't.", never: "Write code" },
  { name: "ci-doctor", does: "Watches the base branch's CI and diagnoses, retries or fixes what breaks it.", never: "Take backlog tickets" },
  { name: "pr-medic", does: "Takes a red pull request and gets it back to green.", never: "Merge" },
  { name: "sentinel", does: "Turns new or regressed production errors into diagnosed tickets.", never: "Write code" },
  { name: "verifier", does: "Follows merged PRs into production and checks each against its ticket.", never: "Write code" },
];

function Crew() {
  return (
    <section id="crew" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SectionHead eyebrow="The crew" title={<>Not one agent in a loop.<br />A crew with one job each.</>}>
        Each loop on a project's roster holds one role, declared in one place. Several coders can share a
        backlog: each claims its ticket under a lease, so no two ever build the same one.
      </SectionHead>
      <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {ROLES.map(({ name, does, never }) => {
          const Vignette = VIGNETTES[name]!;
          return (
            <Card key={name} className="overflow-hidden">
              <Vignette />
              <div className="p-5 sm:p-6">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="font-mono text-[14px] text-accent-ink">{name}</h3>
                  <span className="font-mono text-[12px] text-muted-foreground">never: {never.toLowerCase()}</span>
                </div>
                <p className="mt-2.5 text-[15px] leading-relaxed text-card-foreground/90">{does}</p>
              </div>
            </Card>
          );
        })}
      </div>
      <p className="mt-6 text-[15px] text-muted-foreground">
        Plus <span className="font-mono text-accent-ink">clerk</span>, which files reports from a Slack channel as
        tracker issues for a person to confirm.
      </p>
    </section>
  );
}

const STEPS = [
  { who: "you", icon: Bug, title: "File an issue", body: "Decide what is worth building, and which tickets stay with a person." },
  { who: "triager", icon: Inbox, title: "Make it buildable", body: "The issue becomes a ticket a coder can pick up, or gets an answer on why not." },
  { who: "coder", icon: Workflow, title: "Claim, plan, code and test", body: "A difficulty label routes it to the loop that should take it." },
  { who: "gates", icon: ListChecks, title: "Three self-reviews, then the checks", body: "Standards, spec and correctness, then typecheck, lint, tests and CI." },
  { who: "review", icon: ShieldCheck, title: "Review the exact final commit", body: "Valid findings go back to the coder. Disputed twice, it hands off to you." },
  { who: "merge", icon: GitMerge, title: "Merge when clean", body: "A missing signal falls back to the existing behaviour, so a loop never waits forever." },
];

function Pipeline() {
  return (
    <section id="pipeline" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <div className="grid gap-14 lg:grid-cols-[1fr_1.2fr]">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <SectionHead eyebrow="How a ticket ships" title="From issue to merged, on its own">
            Every pull request passes the same gates, and only a clean review of the commit that will land
            lets it merge.
          </SectionHead>
          <Button asChild variant="outline" className="mt-8">
            <a href={`${DEMO_URL}/p/acme-shop/backlog`}>
              Watch a backlog move <ArrowRight className="size-4" />
            </a>
          </Button>
        </div>
        <div className="relative">
          <div aria-hidden className="absolute top-4 bottom-4 left-[19px] w-px bg-border" />
          <ol className="relative">
            {STEPS.map(({ who, icon: Icon, title, body }) => {
              const StepVignette = STEP_VIGNETTES[who]!;
              return (
                <li key={who} className="relative flex gap-4 pb-9 last:pb-0 sm:gap-5">
                  <div
                    className={
                      "relative z-10 flex size-10 shrink-0 items-center justify-center rounded-full border bg-background " +
                      (who === "you" ? "border-[oklch(0.75_0.12_75/0.6)]" : who === "gates" || who === "review" ? "border-[oklch(0.7_0.12_162/0.5)]" : "border-border")
                    }
                  >
                    <Icon className="size-4 text-muted-foreground" />
                  </div>
                  <div className="min-w-0 flex-1 pt-1.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] text-accent-ink">{who}</span>
                    </div>
                    <div className="mt-1 text-[17px] font-medium tracking-tight">{title}</div>
                    <p className="mt-1 text-[15px] leading-relaxed text-muted-foreground">{body}</p>
                    <StepVignette />
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <div className="relative mt-20">
        <div className="pointer-events-none absolute -inset-x-10 top-10 h-60 bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.18),transparent_65%)] blur-2xl" />
        <div className="shot-frame relative overflow-hidden rounded-xl border border-border bg-card p-1.5">
          <Shot name="backlog" alt="A project's backlog in the demo: ready tickets, one in flight, and three waiting on a person" />
        </div>
      </div>
    </section>
  );
}

function Features() {
  return (
    <section id="features" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SectionHead eyebrow="Features" title="Built to run unattended">
        The parts that let you leave it working overnight: schedules, limits, sandboxes, and runs that pick up
        where they stopped.
      </SectionHead>
      <FeaturesGrid />
    </section>
  );
}

const JUDGMENT = [
  {
    title: "What is ready to build",
    body: "You decide which tickets a loop may take and which stay with a person. A label on the ticket says which.",
  },
  {
    title: "What an agent cannot settle",
    body: "A finding it disputes twice with the reviewer, or a CI failure it cannot explain. The pull request is handed to you under a blocked label.",
  },
  {
    title: "What is off limits",
    body: "Anything a project's .ralph/plan.md lists as never to be picked stays unpicked.",
  },
];

function Judgment() {
  return (
    <section id="judgment" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SectionHead eyebrow="Where human judgment stays" title="The factory builds. The calls stay yours.">
        Three things never move to an agent, and each is marked by a label or a file you control.
      </SectionHead>
      <div className="mt-14 grid gap-4 md:grid-cols-3">
        {JUDGMENT.map(({ title, body }, index) => {
          const Vignette = JUDGMENT_VIGNETTES[index]!;
          return (
            <Card key={title} className="flex flex-col overflow-hidden">
              <div className="flex h-[132px] flex-col justify-center border-b border-border bg-background/60 px-5">
                <Vignette />
              </div>
              <div className="p-5 sm:p-6">
                <h3 className="text-[17px] font-medium tracking-tight">{title}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{body}</p>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

function Numbers() {
  return (
    <section id="numbers" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SectionHead eyebrow="In production" title="It builds itself, among other things">
        More than {HEADLINES.totalRounded} tickets merged across {HEADLINES.codebases} codebases since {HEADLINES.since}, this
        repository among them.
        Every figure here is drawn from the factory's own records.
      </SectionHead>
      <NumbersGrid />
    </section>
  );
}

function Runners() {
  const items = [
    { title: "Pick a runner per stage", body: "Orchestrator, executor, mapper and the three review axes each choose a runner and a model: Claude Code or Codex for any stage, OpenCode for the executor." },
    { title: "Route by difficulty", body: "A difficulty label sends a ticket to the loop that should take it." },
    { title: "Any tracker", body: "Issues can live in GitHub, Linear or Jira, behind one tracker interface." },
  ];
  return (
    <section id="runners" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SectionHead eyebrow="Runners and trackers" title="Not tied to one model or tool">
        Each stage of a loop picks its own runner and model, and the backlog can live where yours already does.
      </SectionHead>
      <div className="mt-12 grid items-start gap-10 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
        <div>
          <dl className="flex flex-col divide-y divide-border/70">
            {items.map(({ title, body }) => (
              <div key={title} className="py-6 first:pt-0">
                <dt className="text-[17px] font-medium tracking-tight">{title}</dt>
                <dd className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{body}</dd>
              </div>
            ))}
          </dl>
          <ul className="mt-2 flex flex-wrap gap-2">
            {["Claude Code", "Codex", "OpenCode", "GitHub", "Linear", "Jira"].map((name) => (
              <li key={name} className="rounded-full border border-border bg-card px-3 py-1 font-mono text-[12px] text-muted-foreground">
                {name}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative">
          <div className="pointer-events-none absolute -inset-10 bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.16),transparent_65%)] blur-2xl" />
          <div className="relative">
            <LineupVignette />
          </div>
        </div>
      </div>
    </section>
  );
}

function Cta() {
  return (
    <section className="mx-auto max-w-6xl px-4 pt-28 pb-24 sm:px-6 sm:pt-40 sm:pb-32">
      <div className="relative overflow-hidden rounded-2xl border border-border bg-card px-6 py-16 text-center sm:py-24">
        <div className="pointer-events-none absolute inset-x-0 -top-40 mx-auto h-80 max-w-xl bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.35),transparent_70%)] blur-2xl" />
        <h2 className="text-gradient relative text-[34px] leading-[1.1] font-semibold tracking-[-0.03em] sm:text-[52px]">
          Watch a factory work
        </h2>
        <p className="relative mx-auto mt-5 max-w-md text-[17px] text-muted-foreground">
          Seven simulated projects, sped up, in your browser. Nothing to install, and your changes stay in your tab.
        </p>
        <div className="relative mt-9 flex flex-wrap justify-center gap-3">
          <Button asChild size="lg">
            <a href={DEMO_URL}>
              Open the demo <ArrowRight className="size-4" />
            </a>
          </Button>
          <Button asChild size="lg" variant="secondary">
            <a href={REPO_URL}>
              <GitHubIcon className="size-4" /> GitHub
            </a>
          </Button>
        </div>
      </div>
    </section>
  );
}

const FOOTER = [
  {
    title: "Product",
    links: [
      { label: "Playable demo", href: DEMO_URL },
      { label: "The factory view", href: `${DEMO_URL}/factory` },
      { label: "A backlog in motion", href: `${DEMO_URL}/p/acme-shop/backlog` },
    ],
  },
  {
    title: "On this page",
    links: [
      { label: "The crew", href: "#crew" },
      { label: "How a ticket ships", href: "#pipeline" },
      { label: "Where judgment stays", href: "#judgment" },
      { label: "In production", href: "#numbers" },
      { label: "Runners and trackers", href: "#runners" },
    ],
  },
  {
    title: "Source",
    links: [
      { label: "GitHub", href: REPO_URL },
      { label: "Operations manual", href: `${REPO_URL}/blob/main/docs/operations.md` },
      { label: "Adding an agent", href: `${REPO_URL}/blob/main/docs/adding-an-agent.md` },
      { label: "MIT license", href: `${REPO_URL}/blob/main/LICENSE` },
    ],
  },
];

function Footer() {
  return (
    <footer className="border-t border-border/60">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-[13px] leading-relaxed text-muted-foreground">
            A software factory. Named after the lens that lets a lighthouse be seen for miles.
          </p>
        </div>
        <div className="col-span-1 grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 md:col-span-3">
          {FOOTER.map(({ title, links }) => (
            <nav key={title} aria-label={title}>
              <h3 className="text-[13px] font-medium text-foreground">{title}</h3>
              <ul className="mt-4 flex flex-col gap-2.5 text-[13px] text-muted-foreground">
                {links.map(({ label, href }) => (
                  <li key={label}>
                    <a className="transition-colors hover:text-foreground" href={href}>
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
      <div className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-6 text-[12px] text-muted-foreground sm:flex-row sm:justify-between sm:px-6">
          <span>Figures are a snapshot taken on {HEADLINES.asOf}.</span>
          <span>Open source under the MIT license.</span>
        </div>
      </div>
    </footer>
  );
}
