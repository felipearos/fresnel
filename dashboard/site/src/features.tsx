import {
  CalendarClock,
  Camera,
  FlaskConical,
  Gauge,
  History,
  LockKeyhole,
  MessagesSquare,
  Moon,
  Recycle,
  Route,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

/**
 * What the factory does beyond the core pipeline, each claim checked against
 * README.md and docs/operations.md. Two large cards with a small scene, then a
 * grid of the rest, each with the setting or command that backs it.
 */

function Detail({ children }: { children: ReactNode }) {
  return (
    <code className="mt-4 inline-block max-w-full truncate rounded-md border border-border bg-background/60 px-2 py-1 font-mono text-[11.5px] text-muted-foreground">
      {children}
    </code>
  );
}

function FeatureHead({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background/60">
        <Icon className="size-3.5 text-accent-ink" />
      </span>
      <h3 className="text-[16px] font-medium tracking-tight">{title}</h3>
    </div>
  );
}

const SCHEDULE = [
  { cron: "0 23 * * 1-5", action: "sleep", target: "storefront" },
  { cron: "0 7 * * 1-5", action: "wake", target: "storefront" },
  { cron: "0 9 * * 1", action: "prompt", target: "Summarise last week's merges" },
  { cron: "*/30 * * * *", action: "resume", target: "all projects" },
];

function AutomationsScene() {
  return (
    <div aria-hidden className="rounded-lg border border-border bg-background/60 p-1.5">
      <div className="flex items-center justify-between px-3 py-2 font-mono text-[11px] text-muted-foreground">
        <span>automations</span>
        <span>UTC · checked every minute</span>
      </div>
      <ul className="divide-y divide-border/70 rounded-md border border-border/70">
        {SCHEDULE.map(({ cron, action, target }) => (
          <li key={cron + action} className="flex items-center gap-3 px-3 py-2.5 font-mono text-[12px]">
            <span className="w-[92px] shrink-0 text-muted-foreground">{cron}</span>
            <span className="w-[56px] shrink-0 text-accent-ink">{action}</span>
            <span className="min-w-0 truncate text-card-foreground/90">{target}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const STOPS = [
  { at: 70, who: "rafa", note: "parked until the window resets" },
  { at: 80, who: "ralph", note: "still working" },
  { at: 95, who: "every loop", note: "hard stop" },
];

function UsageScene() {
  const used = 74;
  return (
    <div aria-hidden className="rounded-lg border border-border bg-background/60 p-4">
      <div className="flex items-center justify-between font-mono text-[11px] text-muted-foreground">
        <span>seven-day window</span>
        <span className="text-card-foreground/90">{used}% used</span>
      </div>
      <div className="relative mt-3 h-2 rounded-full bg-border/60">
        <div className="h-full rounded-full bg-primary" style={{ width: `${used}%` }} />
        {STOPS.map(({ at, who }) => (
          <div
            key={who}
            className={"absolute top-[-3px] h-[14px] w-px " + (at <= used ? "bg-[oklch(0.75_0.12_75)]" : "bg-muted-foreground/70")}
            style={{ left: `${at}%` }}
          />
        ))}
      </div>
      <ul className="mt-4 space-y-1.5 font-mono text-[11.5px]">
        {STOPS.map(({ at, who, note }) => (
          <li key={who} className="flex items-center gap-3">
            <span className={"w-9 shrink-0 " + (at <= used ? "text-[oklch(0.75_0.12_75)]" : "text-muted-foreground")}>{at}%</span>
            <span className="w-[72px] shrink-0 text-card-foreground/90">{who}</span>
            <span className="min-w-0 truncate text-muted-foreground">{note}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FEATURES: { icon: LucideIcon; title: string; body: string; detail: string }[] = [
  {
    icon: Users,
    title: "Many agents, one backlog",
    body: "Several coders share a backlog and never build the same ticket: each claim is a label plus a lease that survives restarts. Loops can spread over several Claude accounts and move on when one runs out.",
    detail: '"claudeAccounts": { "onLimit": "next" }',
  },
  {
    icon: Moon,
    title: "Sleeps when there is nothing to do",
    body: "An idle loop waits at its gate without spending a model turn. Put a whole project to sleep for a few hours, or until a set time, and it wakes on its own.",
    detail: "project-sleep.ts sleep --for 4h",
  },
  {
    icon: History,
    title: "Runs that survive a crash",
    body: "Each run moves through select, implement, verify, review and finish. After a crash or a restart it picks up at the next phase, and CI waits go back to the supervisor so they cost no tokens.",
    detail: "resuming at verify",
  },
  {
    icon: Route,
    title: "Routing",
    body: "A difficulty label sends each ticket to the coder that should take it. Every stage picks its own runner, model and effort: Claude Code, Codex or OpenCode.",
    detail: '"default": ["difficulty:easy"]',
  },
  {
    icon: FlaskConical,
    title: "Compare setups before you switch",
    body: "Replay merged pull requests against up to six arms, each a different model lineup or prompt set. A blind panel of judges scores every result, and trials pause before live loops run short.",
    detail: "evals/experiments.ts eval plan.json",
  },
  {
    icon: LockKeyhole,
    title: "Sandboxed by default",
    body: "Model-written commands run in a bubblewrap sandbox with no network. Secrets come from Doppler or a dotenv file, the ones you list never reach an agent, and a push guard keeps private names out of public commits.",
    detail: '"secrets": { "withhold": [...] }',
  },
  {
    icon: Recycle,
    title: "It builds itself",
    body: "Fresnel is a project of its own crew. When a run fails for a reason that will hit other tickets, the loop writes it down, and that note becomes a ticket the loops fix.",
    detail: "learning-fix · ready-for-agent",
  },
  {
    icon: MessagesSquare,
    title: "Ask a stuck agent why",
    body: "Open a blocked agent's session from the dashboard and ask what went wrong, or let it try a fix. The chat runs in a sandbox and won't start without one.",
    detail: "Ask · Fix",
  },
  {
    icon: Camera,
    title: "Screenshots in every UI change",
    body: "When a pull request changes a screen, it carries before and after shots side by side, so the review starts from what a user will see.",
    detail: "before | after",
  },
];

const MORE = [
  "GitHub, Linear or Jira",
  "Mergify, GitHub merge queue or direct",
  "Sentry and PostHog errors to tickets",
  "Production checks after merge",
  "Slack and Discord notifications",
  "Settings that open a config PR",
  "New-model prompts",
  "A journal of every run",
];

export function FeaturesGrid() {
  return (
    <div className="mt-14">
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="p-5 sm:p-6 lg:col-span-3">
          <FeatureHead icon={CalendarClock} title="Automations" />
          <p className="mt-2.5 max-w-xl text-[15px] leading-relaxed text-muted-foreground">
            Schedule loops to start, stop, pause, sleep or wake, or run a one-off prompt in a fresh worktree. Jobs
            fire from a system timer, so they run with the dashboard closed.
          </p>
          <div className="mt-5">
            <AutomationsScene />
          </div>
        </Card>
        <Card className="flex flex-col p-5 sm:p-6 lg:col-span-2">
          <FeatureHead icon={Gauge} title="Usage limits" />
          <p className="mt-2.5 text-[15px] leading-relaxed text-muted-foreground">
            Each loop stops at its own share of an account's plan, so the important ones run longest. It finishes the
            work it holds, parks without spending a token, and resumes when the window resets.
          </p>
          <div className="mt-auto pt-5">
            <UsageScene />
          </div>
        </Card>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ icon, title, body, detail }) => (
          <Card key={title} className="flex flex-col p-5 sm:p-6">
            <FeatureHead icon={icon} title={title} />
            <p className="mt-2.5 text-[15px] leading-relaxed text-muted-foreground">{body}</p>
            <div className="mt-auto">
              <Detail>{detail}</Detail>
            </div>
          </Card>
        ))}
      </div>
      <ul className="mt-8 flex flex-wrap gap-2">
        {MORE.map((name) => (
          <li key={name} className="rounded-full border border-border bg-card px-3 py-1 text-[13px] text-muted-foreground">
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}
