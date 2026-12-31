import { Activity, Bot, Check, CircleCheck, GitPullRequest, HeartPulse, Inbox, MessagesSquare, Radar, ScanSearch, Stethoscope, Tag } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SpecRow, SplitHead, type Spec } from "./specs";

/**
 * Four agents mid-run, each window typing out what it did. The tickets are the
 * demo's fictional ones (the same the crew cards show); what each role does
 * and never does comes from roles/roles.ts.
 */

const DEMO_URL = "https://fresnel-demo.vercel.app";

/** Milliseconds since the element first scrolled into view, looping every `period`. */
function useClock(period: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(Number.POSITIVE_INFINITY);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof IntersectionObserver === "undefined") return;
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      setT((now - start) % period);
      frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !frame) {
          setT(0);
          frame = requestAnimationFrame(tick);
        }
      },
      { threshold: 0.3 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [period]);
  return [ref, t] as const;
}

type Agent = {
  loop: string;
  runner: string;
  icon: typeof Bot;
  prompt: string;
  context: string;
  worked: string;
  text: string;
  result: ReactNode;
};

const Chip = ({ children, tone }: { children: ReactNode; tone?: "ok" | "warn" }) => (
  <span
    className={
      "rounded border px-1.5 py-px font-mono text-[10.5px] " +
      (tone === "ok"
        ? "border-[oklch(0.7_0.12_162/0.5)] text-[oklch(0.7_0.12_162)]"
        : tone === "warn"
          ? "border-[oklch(0.75_0.12_75/0.5)] text-[oklch(0.75_0.12_75)]"
          : "border-border text-muted-foreground")
    }
  >
    {children}
  </span>
);

const AGENTS: Agent[] = [
  {
    loop: "tria",
    runner: "Codex",
    icon: Inbox,
    prompt: "Triage the new issue: checkout fails on Safari",
    context: "#409",
    worked: "Worked for 2 min",
    text: "No steps, no criteria. Reproduced it on Safari 18: the pay button stays disabled after the address autofills. Added the steps and three acceptance criteria.",
    result: (
      <div className="flex items-center gap-2 text-[11.5px]">
        <Tag className="size-3.5 text-muted-foreground" />
        <span className="text-muted-foreground line-through">needs-triage</span>
        <Chip tone="ok">ready-for-agent</Chip>
      </div>
    ),
  },
  {
    loop: "rafa",
    runner: "Claude Code",
    icon: Bot,
    prompt: "Build #412: export orders as CSV",
    context: "#412",
    worked: "Worked for 14 min",
    text: "Claimed #412. Streams rows instead of building one string, quotes cells with commas, and adds tests for an empty export and 10,000 rows. Self-reviews and the full suite pass.",
    result: (
      <div className="space-y-1.5 text-[11.5px]">
        <div className="flex items-center gap-2">
          <span className="font-medium">Changed</span>
          <span className="text-muted-foreground">4 files</span>
          <span className="text-[oklch(0.7_0.12_162)]">+186</span>
          <span className="text-[oklch(0.65_0.2_25)]">-12</span>
        </div>
        <div className="flex items-center gap-1.5">
          <GitPullRequest className="size-3.5 text-[oklch(0.7_0.12_162)]" />
          <span>PR #420 Export orders as CSV</span>
        </div>
        <div className="font-mono text-[10.5px] text-muted-foreground">main ← rafa/412-csv-export</div>
      </div>
    ),
  },
  {
    loop: "medi",
    runner: "Claude Code",
    icon: Stethoscope,
    prompt: "PR #418 is red: 2 checks failing",
    context: "#418",
    worked: "Worked for 6 min",
    text: "lint: an unused import in the address form. tests: the fixture had no postcode field. Fixed both and pushed. Leaving the merge to the author.",
    result: (
      <div className="flex flex-wrap items-center gap-1.5">
        {["typecheck", "lint", "tests"].map((check) => (
          <span key={check} className="flex items-center gap-1 text-[11.5px]">
            <Check className="size-3.5 text-[oklch(0.7_0.12_162)]" />
            {check}
          </span>
        ))}
      </div>
    ),
  },
  {
    loop: "senti",
    runner: "Codex",
    icon: Radar,
    prompt: "New in production: TypeError: cart is null",
    context: "37 events",
    worked: "Worked for 3 min",
    text: "Regressed in a3f9c1e: the cart loads before the session on a cold start. 37 events from 12 users in the last hour. Filed it with the stack and a suggested fix.",
    result: (
      <div className="flex items-center gap-2 text-[11.5px]">
        <CircleCheck className="size-3.5 text-[oklch(0.7_0.12_162)]" />
        <span>Filed #431</span>
        <Chip tone="warn">ready-for-human</Chip>
      </div>
    ),
  },
];

const THINK = 900;
const PER_CHAR = 22;
const STAGGER = 1400;
const PERIOD = 16000;

function AgentWindow({ agent, index, t }: { agent: Agent; index: number; t: number }) {
  const Icon = agent.icon;
  const local = t - index * STAGGER;
  const typed = Math.max(0, Math.floor((local - THINK) / PER_CHAR));
  const done = typed >= agent.text.length;
  const started = local >= 0;
  const thinking = started && local < THINK;
  return (
    <div className="flex min-h-[400px] w-[300px] shrink-0 flex-col rounded-xl border border-border bg-card/80 p-1.5 sm:w-[310px]">
      <div className="flex items-center justify-between px-3 py-2.5">
        <div className="flex items-center gap-2 text-[12.5px]">
          <Icon className="size-3.5 text-accent-ink" />
          <span className="font-medium">{agent.loop}</span>
          <span className="rounded border border-border px-1.5 py-px text-[10.5px] text-muted-foreground">{agent.runner}</span>
        </div>
        <div className="flex gap-1.5">
          {[0, 1, 2].map((dot) => (
            <span key={dot} className="size-1.5 rounded-full bg-border" />
          ))}
        </div>
      </div>
      <div className="flex-1 rounded-lg bg-background/50 p-3">
        <div className="ml-6 rounded-md border border-border bg-card px-3 py-2 text-[12px] leading-relaxed">{agent.prompt}</div>
        <div className="mt-1.5 flex justify-end gap-1.5 text-[10.5px] text-muted-foreground">
          <span className="font-mono text-card-foreground/80">{agent.context}</span> added to context
        </div>
        <div className="mt-4 text-[11px] text-muted-foreground">
          {!started ? "Queued" : thinking ? "Thinking..." : done ? agent.worked : "Working..."}
        </div>
        <p className="mt-1.5 min-h-[86px] text-[12px] leading-relaxed text-card-foreground/90">
          {agent.text.slice(0, started ? typed : 0)}
          {started && !thinking && !done && <span className="ml-px inline-block h-3 w-1.5 translate-y-0.5 bg-accent-ink/80" />}
        </p>
        <div className={"mt-3 rounded-md border border-border bg-card p-3 transition-opacity duration-500 " + (done ? "opacity-100" : "opacity-0")}>
          {agent.result}
        </div>
      </div>
    </div>
  );
}

const AGENT_SPECS: Spec[] = [
  {
    name: "Coder",
    icon: Bot,
    description: "Takes a ready ticket off the backlog, builds it and shepherds its pull request to merge. Several coders share one backlog.",
    preview: { title: "rafa", meta: ["coder", "Claude Code", "rafa-wip"], body: "Holding #412: export orders as CSV." },
    previewLabel: "A coder at work",
    properties: [
      ["ready-for-agent", "The only tickets a coder takes"],
      ["<loop>-wip", "The label that shows it holds a ticket"],
      ["jav.json", "Routes tickets to coders by difficulty label"],
      ["RALPH_ITERATION_TOKEN_CAP", "Caps one run's tokens; 120M by default"],
      ["Never", "Triage"],
    ],
  },
  {
    name: "Triager",
    icon: Inbox,
    description: "Reads untriaged issues and makes them ready for a coder, or says why not, with the labels below.",
    preview: { title: "#409 Checkout fails on Safari", meta: ["needs-triage", "ready-for-agent"], body: "Steps to reproduce and three acceptance criteria added." },
    previewLabel: "A triaged issue",
    properties: [
      ["needs-triage", "Not read yet"],
      ["needs-info", "Waiting on the reporter"],
      ["ready-for-agent", "Buildable: a coder may take it"],
      ["ready-for-human", "Needs a person, not an agent"],
      ["wontfix", "Will not be built, with the reason"],
      ["Never", "Write code"],
    ],
  },
  {
    name: "CI doctor",
    icon: HeartPulse,
    description: "Watches the base branch's CI and diagnoses, retries or fixes what breaks it, ahead of the backlog.",
    preview: { title: "main is red", meta: ["ci-health", "priority:urgent"], body: "A flaky test: retried once, passed, noted for a fix." },
    previewLabel: "A broken main branch",
    properties: [
      ["ci-health", "Marks the tickets it files"],
      ["priority:urgent", "Puts them ahead of every route"],
      ["retry.perDay", "Re-runs a red check at most 6 times a day by default"],
      ["Never", "Take tickets off the backlog"],
    ],
  },
  {
    name: "PR medic",
    icon: Stethoscope,
    description: "Takes a red run on one of your own pull requests and gets it back to green, then stops.",
    preview: { title: "PR #418", meta: ["2 failing", "all green"], body: "Fixed a lint error and a test fixture." },
    previewLabel: "A pull request back to green",
    properties: [
      ["Your PRs", "Works on pull requests a person opened"],
      ["Red runs", "Diagnoses the failing checks and pushes a fix"],
      ["Never", "Merge"],
    ],
  },
  {
    name: "Sentinel",
    icon: ScanSearch,
    description: "Watches the error reporter and drafts diagnosed tickets for new or regressed production errors, for a person to decide on.",
    preview: { title: "TypeError: cart is null", meta: ["37 events", "12 users", "ready-for-human"], body: "Filed as #431 with the stack and a suggested fix." },
    previewLabel: "A production error, ticketed",
    properties: [
      ["reporter", "Sentry or PostHog, with a read-only token"],
      ["minEvents", "10 events before it files, by default"],
      ["minUsers", "2 users before it files, by default"],
      ["maxPerDay", "At most 5 tickets a day by default"],
      ["Never", "Write code, or mark anything ready for an agent"],
    ],
  },
  {
    name: "Verifier",
    icon: Activity,
    description: "Follows merged pull requests into production and checks each one against its ticket.",
    preview: { title: "#418 into production", meta: ["following", "verified"], body: "Checked at 1, 6 and 24 hours after the deploy." },
    previewLabel: "A merge, followed",
    properties: [
      ["checkIns", "Hours after the deploy to check: 1, 6 and 24 by default"],
      ["deploy.source", "Vercel, GitHub deployments or Netlify"],
      ["Labels", "following, verified, unexercised, inconclusive, needs-human"],
      ["Never", "Write code"],
    ],
  },
  {
    name: "Reviewer",
    icon: MessagesSquare,
    description: "Reviews each open pull request with a panel of models and posts their merged findings as one comment. It only advises.",
    preview: { title: "PR #420 Export orders as CSV", meta: ["1 P1", "2 P3"], body: "Two models found the same missing permission check: one finding, signed by both." },
    previewLabel: "A pull request, reviewed",
    properties: [
      ["reviewers", "The panel in models.json: up to six, each a runner and a model"],
      ["mode", "observe by default, which posts nothing; comment posts"],
      ["Tickets", "In comment mode, files a P1, or a P2 two reviewers agree on, for triage; not a P1 from OpenCode alone"],
      ["maxPerDay", "At most 80 reviews a day by default"],
      ["Never", "Fail a check or request changes"],
    ],
  },
];

export function Agents() {
  const [ref, t] = useClock(PERIOD);
  return (
    <section id="agents" className="mx-auto max-w-6xl scroll-mt-20 px-4 pt-28 sm:px-6 sm:pt-40">
      <SplitHead
        title={
          <>
            Agents
            <br />
            at work
          </>
        }
        lead="Each loop is a Claude Code, Codex or OpenCode session with one job. It reads what it was given, does the work, and leaves the result where you already look: a label, a pull request, a ticket."
        link={{ href: DEMO_URL, label: "Watch them in the demo" }}
      />
      <div ref={ref} className="relative mt-14 lg:mt-20">
        <div className="pointer-events-none absolute -inset-x-10 top-10 h-72 bg-[radial-gradient(ellipse_at_center,oklch(0.567_0.159_275.2/0.12),transparent_65%)] blur-2xl" />
        <div aria-hidden className="side-fade relative -mx-4 flex justify-center gap-3 overflow-hidden sm:-mx-6 lg:-mx-24">
          {AGENTS.map((agent, index) => (
            <AgentWindow key={agent.loop} agent={agent} index={index} t={t} />
          ))}
        </div>
      </div>
      <SpecRow specs={AGENT_SPECS} />
    </section>
  );
}

