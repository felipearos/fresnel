import { Check, CircleDot, GitBranch, GitMerge, GitPullRequest, LoaderCircle, Rocket, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The small product vignettes on the crew cards: one moment of each role's
 * work, drawn in HTML. Each swaps between a "before" (`vg-a`) and an "after"
 * (`vg-b`) state on a slow loop; with reduced motion only the "after" shows.
 * They are decoration, hidden from assistive tech: the card's text says the same.
 */

type Tone = "ok" | "bad" | "warn" | "accent" | "idle";

const TONES: Record<Tone, string> = {
  ok: "border-ok/30 bg-ok/10 text-ok",
  bad: "border-bad/35 bg-bad/10 text-bad",
  warn: "border-warn/30 bg-warn/10 text-warn",
  accent: "border-primary/40 bg-primary/15 text-accent-ink",
  idle: "border-border bg-secondary text-muted-foreground",
};

function Chip({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-full border px-2 font-mono text-[11px] leading-none whitespace-nowrap",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Two states in one cell: `a` shows first, `b` replaces it. */
function Swap({ a, b, align = "end" }: { a: ReactNode; b: ReactNode; align?: "start" | "center" | "end" }) {
  const cell = cn(
    "col-start-1 row-start-1 inline-flex items-center",
    align === "start" ? "justify-self-start" : align === "center" ? "justify-self-center" : "justify-self-end",
  );
  return (
    <span className={cn("inline-grid items-center", align === "center" && "w-full")}>
      <span className={cn("vg-a", cell)}>{a}</span>
      <span className={cn("vg-b", cell)}>{b}</span>
    </span>
  );
}

function Stage({ delay, children }: { delay: number; children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className="vg relative flex h-[148px] flex-col justify-center gap-2 overflow-hidden border-b border-border bg-background/60 px-5 text-[13px]"
      style={{ "--vg-delay": `${delay}s` } as CSSProperties}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,oklch(1_0_0/0.08),transparent)]" />
      {children}
    </div>
  );
}

function Row({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return (
    <div
      className={cn(
        "flex h-8 items-center gap-2.5 rounded-md border border-border bg-card px-2.5",
        dim && "opacity-55",
      )}
    >
      {children}
    </div>
  );
}

const num = "font-mono text-[12px] text-muted-foreground";
const title = "min-w-0 flex-1 truncate text-card-foreground";

function CoderVignette() {
  return (
    <Stage delay={0}>
      <Row dim>
        <span className={num}>#411</span>
        <span className={title}>Paginate orders</span>
        <Chip tone="accent">ralph-wip</Chip>
      </Row>
      <Row>
        <span className={num}>#412</span>
        <span className={title}>CSV export</span>
        <Swap a={<Chip tone="ok">ready-for-agent</Chip>} b={<Chip tone="accent">rafa-wip</Chip>} />
      </Row>
      <Row dim>
        <span className={num}>#413</span>
        <span className={title}>Rate-limit login</span>
        <Chip tone="ok">ready-for-agent</Chip>
      </Row>
    </Stage>
  );
}

function TriagerVignette() {
  return (
    <Stage delay={-1.3}>
      <div className="rounded-md border border-border bg-card p-3">
        <div className="flex items-center gap-2">
          <CircleDot className="size-3.5 shrink-0 text-ok" />
          <span className={num}>#409</span>
          <span className={title}>Checkout fails on Safari</span>
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <Swap
            align="start"
            a={<span className="text-[12px] text-muted-foreground">No steps, no criteria</span>}
            b={<span className="text-[12px] text-muted-foreground">Repro and criteria added</span>}
          />
          <Swap a={<Chip tone="warn">untriaged</Chip>} b={<Chip tone="ok">ready-for-agent</Chip>} />
        </div>
      </div>
    </Stage>
  );
}

function CheckLine({ name, state }: { name: string; state: "ok" | "flip" }) {
  const ok = <Check className="size-3.5 text-ok" strokeWidth={2.5} />;
  return (
    <div className="flex items-center gap-2 font-mono text-[12px] text-muted-foreground">
      {state === "ok" ? ok : <Swap a={<X className="size-3.5 text-bad" strokeWidth={2.5} />} b={ok} />}
      {name}
    </div>
  );
}

function CiDoctorVignette() {
  return (
    <Stage delay={-2.6}>
      <div className="flex items-center justify-between">
        <span className="font-mono text-[12px] text-card-foreground">main</span>
        <Swap a={<Chip tone="bad">CI red</Chip>} b={<Chip tone="ok">CI green</Chip>} />
      </div>
      <div className="flex items-center gap-1.5">
        {Array.from({ length: 11 }, (_, index) => (
          <span key={index} className="h-5 flex-1 rounded-[3px] bg-ok/55" />
        ))}
        <span className="relative h-5 flex-1">
          <span className="vg-a absolute inset-0 rounded-[3px] bg-bad" />
          <span className="vg-b absolute inset-0 rounded-[3px] bg-ok" />
        </span>
      </div>
      <Swap
        align="start"
        a={<span className="font-mono text-[12px] text-bad">tests: 1 failed on a3f9c1e</span>}
        b={<span className="font-mono text-[12px] text-muted-foreground">diagnosed a flake, retried, passed</span>}
      />
    </Stage>
  );
}

function PrMedicVignette() {
  return (
    <Stage delay={-3.9}>
      <div className="flex items-center gap-2">
        <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
        <span className={num}>#418</span>
        <span className={title}>Save delivery address</span>
        <Swap a={<Chip tone="bad">2 failing</Chip>} b={<Chip tone="ok">all green</Chip>} />
      </div>
      <div className="grid grid-cols-3 gap-2 rounded-md border border-border bg-card px-3 py-2.5">
        <CheckLine name="typecheck" state="ok" />
        <CheckLine name="lint" state="flip" />
        <CheckLine name="tests" state="flip" />
      </div>
    </Stage>
  );
}

const SPARK = [2, 1, 3, 2, 1, 2, 2, 3, 2, 6, 11, 17, 24, 31];

function SentinelVignette() {
  return (
    <Stage delay={-5.2}>
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="truncate font-mono text-[12px] text-card-foreground">TypeError: cart is null</div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-[26px] leading-none font-semibold tracking-tight text-bad">37</span>
            <span className="text-[12px] text-muted-foreground">events, last hour</span>
          </div>
        </div>
        <div className="flex h-11 shrink-0 items-end gap-[3px]">
          {SPARK.map((value, index) => (
            <span
              key={index}
              className={cn("w-[3px] rounded-full", index > 8 ? "bg-bad" : "bg-muted-foreground/40")}
              style={{ height: `${Math.max(8, (value / 31) * 100)}%` }}
            />
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <Swap
          align="start"
          a={<span className="text-[12px] text-muted-foreground">New in production</span>}
          b={<span className="text-[12px] text-muted-foreground">Filed as #431, with a diagnosis</span>}
        />
        <Swap a={<Chip tone="bad">regressed</Chip>} b={<Chip tone="warn">ticketed</Chip>} />
      </div>
    </Stage>
  );
}

function Step({ icon, label, last }: { icon: ReactNode; label: string; last?: boolean }) {
  return (
    <>
      <div className="flex flex-col items-center gap-1.5">
        <span className="flex size-7 items-center justify-center rounded-full border border-border bg-card">{icon}</span>
        <span className="font-mono text-[11px] text-muted-foreground">{label}</span>
      </div>
      {!last && <span className="mt-3.5 h-px flex-1 bg-border" />}
    </>
  );
}

function VerifierVignette() {
  return (
    <Stage delay={-6.5}>
      <div className="flex items-start gap-2 px-1">
        <Step icon={<GitMerge className="size-3.5 text-accent-ink" />} label="merged" />
        <Step icon={<Rocket className="size-3.5 text-ok" />} label="deployed" />
        <Step
          last
          icon={
            <Swap
              a={<LoaderCircle className="vg-spin size-3.5 text-muted-foreground" />}
              b={<Check className="size-3.5 text-ok" strokeWidth={2.5} />}
            />
          }
          label="verified"
        />
      </div>
      <Swap
        align="center"
        a={<span className="text-[12px] text-muted-foreground">Checking #418 against ticket #412</span>}
        b={<span className="text-[12px] text-muted-foreground">#418 does what #412 asked</span>}
      />
    </Stage>
  );
}

function ReviewerVignette() {
  return (
    <Stage delay={-7.8}>
      <div className="flex items-center gap-2">
        <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
        <span className={num}>#420</span>
        <span className={title}>Export orders as CSV</span>
        <Swap a={<Chip tone="idle">reviewing</Chip>} b={<Chip tone="accent">1 comment</Chip>} />
      </div>
      <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2.5">
        <Chip tone="bad">P1</Chip>
        <span className={title}>No permission check</span>
        <Swap
          a={<span className="text-[12px] text-muted-foreground">found twice</span>}
          b={<span className="text-[12px] text-muted-foreground">by 2 models</span>}
        />
      </div>
    </Stage>
  );
}

export const VIGNETTES: Record<string, () => ReactNode> = {
  coder: CoderVignette,
  triager: TriagerVignette,
  "ci-doctor": CiDoctorVignette,
  "pr-medic": PrMedicVignette,
  sentinel: SentinelVignette,
  verifier: VerifierVignette,
  reviewer: ReviewerVignette,
};

const LINEUP = [
  { stage: "orchestrator", runner: "Claude Code" },
  { stage: "executor", runner: "OpenCode" },
  { stage: "mapper", runner: "Codex" },
  { stage: "review.standards", runner: "Claude Code" },
  { stage: "review.spec", runner: "Codex" },
  { stage: "review.correctness", runner: "Claude Code" },
];

/** One possible lineup: every stage of a loop names its own runner. */
export function LineupVignette() {
  return (
    <div aria-hidden="true" className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-5 py-3 font-mono text-[12px] text-muted-foreground">
        <span>models.json</span>
        <span>an example lineup</span>
      </div>
      <ul className="divide-y divide-border/70">
        {LINEUP.map(({ stage, runner }) => (
          <li key={stage} className="flex h-12 items-center justify-between gap-3 px-5">
            <span className="font-mono text-[13px] text-card-foreground">{stage}</span>
            <Chip tone={runner === "Claude Code" ? "accent" : runner === "Codex" ? "ok" : "warn"}>{runner}</Chip>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The strip under a "How a ticket ships" step: the same ticket, #412, one stage further on. */
function Strip({ delay, children }: { delay: number; children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className="vg mt-3.5 flex min-h-10 max-w-md flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-md border border-border bg-card px-3 py-2 text-[13px]"
      style={{ "--vg-delay": `${delay}s` } as CSSProperties}
    >
      {children}
    </div>
  );
}

const mono = "font-mono text-[12px] text-muted-foreground";
const push = "ml-auto inline-flex";

function Gate({ name, pending }: { name: string; pending?: boolean }) {
  const ok = <Check className="size-3.5 text-ok" strokeWidth={2.5} />;
  return (
    <span className={cn("inline-flex items-center gap-1", mono)}>
      {pending ? <Swap a={<LoaderCircle className="vg-spin size-3.5" />} b={ok} /> : ok}
      {name}
    </span>
  );
}

export const STEP_VIGNETTES: Record<string, () => ReactNode> = {
  you: () => (
    <Strip delay={0}>
      <CircleDot className="size-3.5 shrink-0 text-ok" />
      <span className={num}>#412</span>
      <span className="text-card-foreground">CSV export</span>
      <span className={push}>
        <Chip tone="idle">opened by you</Chip>
      </span>
    </Strip>
  ),
  triager: () => (
    <Strip delay={-1.5}>
      <Swap
        align="start"
        a={<span className="text-muted-foreground">Reading the issue</span>}
        b={<span className="text-muted-foreground">Criteria written</span>}
      />
      <span className={push}>
        <Swap a={<Chip tone="warn">untriaged</Chip>} b={<Chip tone="ok">ready-for-agent</Chip>} />
      </span>
    </Strip>
  ),
  coder: () => (
    <Strip delay={-3}>
      <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="font-mono text-[12px] text-card-foreground">rafa/412-csv-export</span>
      <span className={push}>
        <Swap
          a={<Chip tone="accent">planning</Chip>}
          b={
            <span className="font-mono text-[12px]">
              <span className="text-ok">+184</span> <span className="text-bad">-12</span>
            </span>
          }
        />
      </span>
    </Strip>
  ),
  gates: () => (
    <Strip delay={-4.5}>
      {["standards", "spec", "correctness", "typecheck", "lint", "tests"].map((name) => (
        <Gate key={name} name={name} />
      ))}
      <Gate name="CI" pending />
    </Strip>
  ),
  review: () => (
    <Strip delay={-6}>
      <span className={mono}>
        review of <span className="text-card-foreground">a3f9c1e</span>
      </span>
      <span className={push}>
        <Swap a={<Chip tone="warn">1 finding</Chip>} b={<Chip tone="ok">clean</Chip>} />
      </span>
    </Strip>
  ),
  merge: () => (
    <Strip delay={-7.5}>
      <GitMerge className="size-3.5 shrink-0 text-accent-ink" />
      <span className={num}>#418</span>
      <span className={mono}>into main</span>
      <span className={push}>
        <Swap a={<Chip tone="idle">waiting on review</Chip>} b={<Chip tone="accent">merged</Chip>} />
      </span>
    </Strip>
  ),
};

/** The three cases the README leaves with a person, each as the label or file that marks it. */
export const JUDGMENT_VIGNETTES: Array<() => ReactNode> = [
  () => (
    <div aria-hidden="true" className="flex flex-col gap-2">
      <div className="flex h-9 items-center justify-between gap-2 rounded-md border border-border bg-card px-3 text-[13px]">
        <span className="text-card-foreground">Build it</span>
        <Chip tone="ok">ready-for-agent</Chip>
      </div>
      <div className="flex h-9 items-center justify-between gap-2 rounded-md border border-border bg-card px-3 text-[13px]">
        <span className="text-card-foreground">Keep it</span>
        <Chip tone="warn">ready-for-human</Chip>
      </div>
    </div>
  ),
  () => (
    <div aria-hidden="true" className="flex flex-col gap-2">
      <div className="flex h-9 items-center gap-2.5 rounded-md border border-border bg-card px-3 text-[13px]">
        <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
        <span className={num}>#418</span>
        <span className="ml-auto inline-flex">
          <Chip tone="bad">rafa-blocked</Chip>
        </span>
      </div>
      <div className="flex h-9 items-center px-3 font-mono text-[12px] text-muted-foreground">
        disputed twice, handed to you
      </div>
    </div>
  ),
  () => (
    <div aria-hidden="true" className="overflow-hidden rounded-md border border-border bg-card">
      <div className="flex h-9 items-center border-b border-border px-3 font-mono text-[12px] text-muted-foreground">
        .ralph/plan.md
      </div>
      <div className="flex h-9 items-center justify-between gap-2 px-3 text-[13px]">
        <span className="text-card-foreground">Never to be picked</span>
        <Chip tone="idle">off limits</Chip>
      </div>
    </div>
  ),
];
