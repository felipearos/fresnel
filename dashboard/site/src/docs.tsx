import { ArrowRight, ArrowUpRight, Bot, Check, Copy, FileText, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DEMO_URL, Footer, Nav, REPO_URL } from "./chrome";
import { pageMarkdown } from "./docs-markdown";
import { AGENT_PROMPTS } from "./docs-prompts";

/** Every fact here comes from `README.md` and `docs/operations.md`; change them together. */
const MANUAL_URL = `${REPO_URL}/blob/main/docs/operations.md`;

const LEDE =
  "From a clone to an agent working your backlog. The first three steps touch nothing of yours, so you can look at the dashboard over canned projects before any agent gets a token.";

const SECTIONS = [
  { id: "requirements", title: "Requirements" },
  { id: "install", title: "Install" },
  { id: "look-around", title: "Look around first" },
  { id: "project", title: "Set up your project" },
  { id: "preflight", title: "Labels and preflight" },
  { id: "first-ticket", title: "Your first ticket" },
  { id: "run", title: "Start the loop" },
  { id: "operate", title: "Stop, sleep, update" },
  { id: "crew", title: "Grow the crew" },
  { id: "services", title: "Optional services" },
  { id: "next", title: "Go deeper" },
];

export function Docs() {
  const active = useActiveSection();
  const article = useRef<HTMLElement>(null);
  return (
    <div className="min-h-dvh overflow-x-clip">
      <Nav current="Docs" />
      <main className="mx-auto max-w-6xl px-4 sm:px-6">
        <header className="max-w-3xl pt-16 sm:pt-24">
          <div className="flex items-center gap-2 text-[13px] font-medium text-accent-ink">
            <span className="size-1.5 rounded-full bg-primary" />
            Docs
          </div>
          <h1 className="text-gradient mt-4 text-[38px] leading-[1.08] font-semibold tracking-[-0.03em] sm:text-[56px]">
            Install Fresnel and run your first loop
          </h1>
          <p className="mt-5 text-[17px] leading-relaxed text-muted-foreground sm:text-lg">
            {LEDE}
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-4 gap-y-3">
            <CopyButton icon={FileText} label="Copy page" done="Page copied" text={() => (article.current ? pageMarkdown(article.current, LEDE) : "")} />
            <p className="text-[13px] text-muted-foreground">
              As Markdown. Each step also has a <span className="text-foreground">Copy for agent</span> prompt that
              has a coding agent do that step with you.
            </p>
          </div>
        </header>

        <div className="mt-12 grid gap-10 pb-24 sm:mt-16 sm:pb-32 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-16">
          <Toc active={active} />
          <article ref={article} className="min-w-0 max-w-3xl">
            <Section id="requirements" step={1}>
              <P>
                The harness is a Bun and bash program that runs on the machine where your agents run. Looking
                around needs very little. Running real loops needs the tools an agent works through.
              </P>
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <Checklist
                  title="To look around"
                  items={[
                    <>Linux</>,
                    <>
                      <A href="https://bun.sh">Bun</A> 1.4 or newer
                    </>,
                    <>git</>,
                  ]}
                />
                <Checklist
                  title="To run real loops, also"
                  items={[
                    <>
                      The <C>gh</C> CLI, signed in to the project's repository
                    </>,
                    <>The Claude Code CLI (or Codex), signed in</>,
                    <>A git checkout of the project for each loop to work in</>,
                  ]}
                />
              </div>
            </Section>

            <Section id="install" step={2}>
              <Code>{`git clone https://github.com/felipearos/fresnel.git ~/ralph
cd ~/ralph
bun install --frozen-lockfile`}</Code>
              <P>
                The harness is called Ralph, and it is one shared checkout, conventionally <C>~/ralph</C>. It
                runs against any project and carries no project-specific knowledge: each project opts in with a
                committed <C>.ralph/</C> directory. Every command below names the harness by path, so a different
                location only changes the path you type.
              </P>
            </Section>

            <Section id="look-around" step={3}>
              <P>Two servers show you the operator's side without a token or a running agent.</P>
              <Code>{`bun run dashboard:preview   # http://127.0.0.1:8792, fake loops, touches nothing
bun run dashboard:demo      # http://127.0.0.1:8795, a simulated factory in the browser`}</Code>
              <P>
                The preview serves the real operator dashboard over canned projects: click through loops, the
                backlog, CI health and the lineup editor. The demo is the same one hosted at{" "}
                <A href={DEMO_URL}>fresnel-demo.vercel.app</A>.
              </P>
              <P>To check the harness itself on your machine:</P>
              <Code>{`bun run typecheck
bun run lint
bun run test                # the full suite takes several minutes`}</Code>
            </Section>

            <Section id="project" step={4}>
              <P>
                A project opts in by committing a <C>.ralph/</C> directory. Start from the example, from the
                root of your project:
              </P>
              <Code>{`cp -r ~/ralph/examples/.ralph .ralph
cat .ralph/gitignore >> .gitignore && rm .ralph/gitignore
cp ~/ralph/examples/plan.md .ralph/plan.md`}</Code>
              <Fields
                rows={[
                  [".ralph/config.json", "What the harness needs to know. Validated strictly."],
                  [".ralph/prompt.md", "Project guidance spliced into the orchestrator's prompt."],
                  [".ralph/coder.md", "Project conventions for the agent that writes the code."],
                  [".ralph/plan.md", "Scope fences: the issues a loop must never pick."],
                ]}
              />
              <P>
                Then edit <C>config.json</C>. The example is the smallest config that starts a loop:
              </P>
              <Code label=".ralph/config.json">{`{
  "repo": "your-org/your-repo",
  "owner": "your-github-login",
  "baseBranch": "main",
  "displayName": "Your Project",
  "secrets": { "runner": "none", "withhold": [] },
  "refuseFiles": [".env.local"],
  "envCheck": [],
  "requiredChecks": [],
  "gates": { "test": "npm test", "typecheck": "npx tsc --noEmit" },
  "promptFragment": ".ralph/prompt.md",
  "coderFragment": ".ralph/coder.md",
  "plan": ".ralph/plan.md",
  "journal": { "dir": "journal/your-project" },
  "loops": ["ralph"]
}`}</Code>
              <Fields
                rows={[
                  ["repo, owner", "The GitHub repository, and the login that claims are assigned to."],
                  ["baseBranch", "Every freshness check and base read is against origin/<baseBranch>."],
                  ["gates", "Your local gate commands: test and typecheck, and optionally build."],
                  ["requiredChecks", "The CI checks a pull request must pass before it merges."],
                  [
                    "secrets.runner",
                    "Where a loop's environment comes from: doppler, dotenv (a file on the host), 1password or none.",
                  ],
                  ["secrets.withhold", "Names stripped from every agent's environment. A deny list."],
                  ["refuseFiles", "Files whose presence refuses startup, because they would shadow the environment."],
                  ["loops", "The roster. A plain name is a coder; other roles are written as objects."],
                ]}
              />
              <P>
                Unknown keys are refused, not ignored. Check the file, then commit the directory to your base
                branch:
              </P>
              <Code>{`bun ~/ralph/loop/project-config.ts --json`}</Code>
              <P>
                The manual's <A href={`${MANUAL_URL}#per-project-setup`}>per-project setup</A> lists every
                field, including the merge method, a human-merge mode and the config each extra role needs.
              </P>
            </Section>

            <Section id="preflight" step={5}>
              <P>
                A loop tracks its work with labels on the ticket. From the project checkout, create the log
                directory preflight requires and the labels the loop needs, then run preflight. The loop here
                is named <C>ralph</C>, as in the example roster.
              </P>
              <Code>{`mkdir -p .ralph/logs
gh label list --limit 1000 --json name -q '.[].name' > /tmp/have
RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts --labels |
  while read -r label; do grep -qix "$label" /tmp/have || gh label create "$label"; done
RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts`}</Code>
              <P>
                <C>preflight.ts --labels</C> only prints the labels, which is why the loop above creates the
                missing ones.
              </P>
              <Fields
                rows={[
                  ["ready-for-agent", "Makes an unassigned ticket eligible. You apply it."],
                  ["<loop>-wip", "An active claim. No other loop takes the ticket."],
                  ["<loop>-blocked", "The loop needs a person."],
                  ["<loop>-done", "Records completion."],
                ]}
              />
              <Note>
                Preflight checks that <C>claude</C> (or <C>codex</C>) is on your <C>PATH</C>, not that it is
                signed in. Sign it in before you start the loop, or the first iteration fails.
              </Note>
            </Section>

            <Section id="first-ticket" step={6}>
              <P>
                File an issue with acceptance criteria and label it <C>ready-for-agent</C>. Then ask whether a
                loop would take it. This claims nothing:
              </P>
              <Code>{`bun ~/ralph/frontier/frontier-gate.ts --once`}</Code>
              <P>
                Tickets without the label stay with you, and so does anything <C>.ralph/plan.md</C> lists as
                never to be picked.
              </P>
            </Section>

            <Section id="run" step={7}>
              <P>Run every one of these from the project checkout. A watched single iteration is a good first run.</P>
              <Code>{`~/ralph/ralph-once.sh    # one watched iteration
~/ralph/start.sh         # background, waits for eligible work
~/ralph/ralph.sh 5       # a bounded foreground run of five iterations`}</Code>
              <P>
                <C>start.sh</C> is idempotent within a checkout and survives closing the terminal. One iteration
                works one ticket: claim, plan, code and tests, three self-reviews, your gates, a pull request,
                CI, code review, merge.
              </P>
              <P>Watch it from the terminal or from the operator dashboard:</P>
              <Code>{`~/ralph/status.sh -w
bun ~/ralph/loop/timeline.ts
bun ~/ralph/dashboard/server.ts   # http://127.0.0.1:8791`}</Code>
              <P>
                Logs and durable state live under the project's <C>.ralph/logs/</C>, which the example{" "}
                <C>gitignore</C> keeps out of your repository.
              </P>
            </Section>

            <Section id="operate" step={8}>
              <P>
                Pause, resume and stop are commands a loop reads from its inbox. They take effect between
                iterations and never interrupt a model turn. The loop's page in the dashboard sends them, and
                has <strong className="font-medium text-foreground">Stop now</strong> for an emergency.
              </P>
              <Code>{`bun ~/ralph/loop/controls.ts status --json`}</Code>
              <Note>
                Don't reach for <C>pkill</C>. Every loop on the machine runs the same <C>ralph.sh</C>, so a
                pattern match hits all of them.
              </Note>
              <P>To hold a whole project, put it to sleep and wake it later:</P>
              <Code>{`bun ~/ralph/loop/project-sleep.ts sleep --why "CI is being migrated"
bun ~/ralph/loop/project-sleep.ts status
bun ~/ralph/loop/project-sleep.ts wake`}</Code>
              <P>
                Sleep is a soft hold: each loop finishes the iteration it is in, the pull request it is shipping
                included, then waits. When work has to cease at once, use Stop now.
              </P>
              <P>Update the harness when no loop is mid-iteration:</P>
              <Code>{`git -C ~/ralph pull --ff-only`}</Code>
              <P>
                A stopped iteration can leave commits and a claim behind. The manual covers{" "}
                <A href={`${MANUAL_URL}#stop-it-and-recover-work`}>stopping and recovering work</A>.
              </P>
            </Section>

            <Section id="crew" step={9}>
              <P>
                The roster is <C>loops</C> in <C>config.json</C>. Several coders can share one backlog: each
                claims its ticket under a lease and its own <C>-wip</C> label. Other roles join the same
                list, written as objects.
              </P>
              <Code label=".ralph/config.json">{`"loops": ["ralph", "rafa", { "name": "tria", "role": "triager" }]`}</Code>
              <Fields
                rows={[
                  ["coder", "Claims a ready ticket and shepherds its pull request to merge."],
                  ["triager", "Turns untriaged issues into buildable tickets, or says why it can't."],
                  ["ci-doctor", "Watches the base branch's CI and diagnoses, retries or fixes what breaks it."],
                  ["pr-medic", "Takes a red pull request and gets it back to green."],
                  ["sentinel", "Turns new or regressed production errors into diagnosed tickets."],
                  ["verifier", "Follows merged pull requests into production and checks each against its ticket."],
                  [
                    "reviewer",
                    "Reviews each open pull request with a panel of models and posts their merged findings as one summary comment, filing the serious, credible ones as tickets. It only advises.",
                  ],
                  ["clerk", "Files reports from a Slack channel as tracker issues for a person to confirm."],
                ]}
              />
              <P>
                Each loop needs its own git worktree and its own labels, and a second coder needs an independent
                group of ready tickets, not just one more ticket under the same spec.{" "}
                <A href={`${REPO_URL}/blob/main/docs/adding-an-agent.md`}>Adding an agent</A> walks through a
                loop in any role.
              </P>
              <Note>
                A roster entry is not enough for every role. A <C>pr-medic</C>, <C>verifier</C>,{" "}
                <C>sentinel</C> or <C>clerk</C> also needs its own block in <C>config.json</C>, and the config
                is refused without it, which stops every loop of the project from starting.
              </Note>
              <P>
                Which runner and model each stage uses is set in <C>models/models.json</C>: Claude Code or Codex
                for any stage, OpenCode for the executor. Edit it by hand or with the lineup editor:
              </P>
              <Code>{`bun ~/ralph/lineup/server.ts <project>   # http://127.0.0.1:8796`}</Code>
              <P>
                <C>{"<project>"}</C> is your project's id, as the dashboard shows it in the address of the
                project's page (<C>{"/p/<project>"}</C>). Unless you set <C>RALPH_PROJECT_ID</C>, it is usually
                the directory name of the main checkout, in lowercase. Leave it out and the editor doesn't start; it prints the ids it knows.
              </P>
            </Section>

            <Section id="services" step={10}>
              <P>None of these is needed for a first loop. Each needs its own account.</P>
              <Fields
                rows={[
                  ["Buildkite, GitHub Actions", "CI logs, so a loop can read why a check went red."],
                  ["Sentry, PostHog", "Error reports for the sentinel; Sentry also for the verifier."],
                  ["Linear, Jira", "The tracker, when your issues don't live in GitHub."],
                  ["Slack", "The clerk's intake channel, and notifications."],
                  ["Doppler, 1Password", "Secrets. A dotenv file on the host works without either."],
                ]}
              />
            </Section>

            <Section id="next" step={11}>
              <div className="grid gap-3 sm:grid-cols-2">
                <DocLink href={MANUAL_URL} title="Operations manual">
                  Setup, roles, every command, and recovery.
                </DocLink>
                <DocLink href={`${REPO_URL}/blob/main/docs/adding-an-agent.md`} title="Adding an agent">
                  A loop in any role, start to finish.
                </DocLink>
                <DocLink href={`${REPO_URL}/blob/main/dashboard/README.md`} title="The operator dashboard">
                  What each page shows and how to reach it remotely.
                </DocLink>
                <DocLink href={`${REPO_URL}/blob/main/AGENTS.md`} title="Changing the harness">
                  Where things live and the five house rules.
                </DocLink>
              </div>
              <div data-md="skip" className="mt-10 flex flex-wrap gap-3">
                <Button asChild size="lg">
                  <a href={DEMO_URL}>
                    Try the demo <ArrowRight className="size-4" />
                  </a>
                </Button>
                <Button asChild size="lg" variant="secondary">
                  <a href={`${REPO_URL}/issues`}>Report a problem</a>
                </Button>
              </div>
            </Section>
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}

/** The section nearest the top of the viewport, for the table of contents. */
function useActiveSection() {
  const [active, setActive] = useState(SECTIONS[0]!.id);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id);
      },
      // A band under the sticky header, starting below where an anchor jump lands a section's top
      // (scroll-mt-24), so the section before it is already out of the band.
      { rootMargin: "-104px 0px -60% 0px" },
    );
    // The page renders after load, so the browser's own jump to a `#section` finds nothing: do it here.
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: "instant" });
    for (const { id } of SECTIONS) {
      const element = document.getElementById(id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);
  return active;
}

function Toc({ active }: { active: string }) {
  return (
    <>
      <details className="rounded-lg border border-border bg-card/60 lg:hidden">
        <summary className="cursor-pointer px-4 py-3 text-[14px] font-medium">On this page</summary>
        <ol className="flex flex-col border-t border-border/60 px-4 py-2">
          {SECTIONS.map(({ id, title }, index) => (
            <li key={id}>
              <a href={`#${id}`} className="flex gap-3 py-2 text-[14px] text-muted-foreground">
                <span className="w-5 font-mono text-[12px] leading-[21px] text-accent-ink">{index + 1}</span>
                {title}
              </a>
            </li>
          ))}
        </ol>
      </details>
      <nav aria-label="On this page" className="hidden lg:block">
        <div className="sticky top-24">
          <div className="text-[13px] font-medium text-foreground">On this page</div>
          <ol className="mt-4 flex flex-col border-l border-border/70">
            {SECTIONS.map(({ id, title }) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  aria-current={id === active ? "location" : undefined}
                  className={
                    "-ml-px block border-l py-1.5 pl-4 text-[13px] transition-colors hover:text-foreground " +
                    (id === active ? "border-primary text-foreground" : "border-transparent text-muted-foreground")
                  }
                >
                  {title}
                </a>
              </li>
            ))}
          </ol>
        </div>
      </nav>
    </>
  );
}

function Section({ id, step, children }: { id: string; step: number; children: ReactNode }) {
  const title = SECTIONS.find((section) => section.id === id)!.title;
  const agentPrompt = AGENT_PROMPTS[id];
  return (
    <section id={id} className="scroll-mt-24 border-t border-border/60 py-12 first:border-t-0 first:pt-0 sm:py-14">
      <div data-md="skip" className="font-mono text-[12px] text-accent-ink">{String(step).padStart(2, "0")}</div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] sm:text-[30px]">
          <a href={`#${id}`} className="hover:text-accent-ink">
            {title}
          </a>
        </h2>
        {agentPrompt && <CopyButton icon={Bot} label="Copy for agent" done="Prompt copied" text={() => agentPrompt} />}
      </div>
      <div className="mt-5 flex flex-col gap-5">{children}</div>
    </section>
  );
}

function P({ children }: { children: ReactNode }) {
  return <p className="text-[16px] leading-[1.7] text-muted-foreground">{children}</p>;
}

/** Inline code. */
function C({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-[5px] border border-border/70 bg-card px-1.5 py-0.5 font-mono text-[0.85em] break-words text-card-foreground">
      {children}
    </code>
  );
}

function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="text-accent-ink underline decoration-accent-ink/40 underline-offset-4 transition-colors hover:decoration-accent-ink">
      {children}
    </a>
  );
}

type CopyState = "idle" | "copied" | "failed";

/** Copies `text()` when called; the state says how it went for a moment afterwards. */
function useCopy(text: () => string): [CopyState, () => void] {
  const [state, setState] = useState<CopyState>("idle");
  const settle = (next: CopyState) => {
    setState(next);
    setTimeout(() => setState("idle"), next === "copied" ? 1600 : 3000);
  };
  const copy = () => {
    // No clipboard on an insecure origin, and a browser may refuse the write: say so, since a prompt
    // is shown nowhere on the page to select by hand.
    if (!navigator.clipboard) return settle("failed");
    navigator.clipboard.writeText(text()).then(
      () => settle("copied"),
      () => settle("failed"),
    );
  };
  return [state, copy];
}

/** A labelled copy button: the page as Markdown, or a step's prompt for an agent. */
function CopyButton({ icon: Icon, label, done, text }: { icon: LucideIcon; label: string; done: string; text: () => string }) {
  const [state, copy] = useCopy(text);
  return (
    <button
      type="button"
      data-md="skip"
      onClick={copy}
      className="inline-flex h-8 shrink-0 items-center gap-2 rounded-md border border-border bg-card/60 px-3 text-[13px] text-muted-foreground transition-colors hover:border-primary/60 hover:text-foreground"
    >
      {state === "copied" ? (
        <Check className="size-3.5 text-ok" />
      ) : state === "failed" ? (
        <TriangleAlert className="size-3.5 text-warn" />
      ) : (
        <Icon className="size-3.5" />
      )}
      <span aria-live="polite">{state === "copied" ? done : state === "failed" ? "Copy failed" : label}</span>
    </button>
  );
}

/** A block of commands or config, with a copy button. A trailing `# comment` is dimmed. */
function Code({ children, label }: { children: string; label?: string }) {
  const [state, copy] = useCopy(() => children);
  const copied = state === "copied";
  return (
    <div data-md="code" data-code={children} data-label={label} className="group relative overflow-hidden rounded-lg border border-border bg-card">
      {label && (
        <div className="border-b border-border/70 px-4 py-2 font-mono text-[12px] text-muted-foreground">{label}</div>
      )}
      <pre className="overflow-x-auto px-4 py-3.5 pr-12 font-mono text-[13px] leading-[1.75] text-card-foreground">
        <code>
          {children.split("\n").map((line, index) => {
            const comment = label ? -1 : line.search(/(^|\s)# /);
            return (
              <span key={index} className="block">
                {comment < 0 ? line || " " : (
                  <>
                    {line.slice(0, comment)}
                    <span className="text-muted-foreground/70">{line.slice(comment)}</span>
                  </>
                )}
              </span>
            );
          })}
        </code>
      </pre>
      <button
        type="button"
        data-md="skip"
        onClick={copy}
        aria-label={copied ? "Copied" : state === "failed" ? "Copy failed" : "Copy to clipboard"}
        className={
          "absolute right-2 flex size-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:text-foreground " +
          (label ? "top-[46px]" : "top-2")
        }
      >
        {copied ? (
          <Check className="size-3.5 text-ok" />
        ) : state === "failed" ? (
          <TriangleAlert className="size-3.5 text-warn" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </button>
    </div>
  );
}

/** Name and meaning pairs: a table on wide screens, stacked on narrow ones. */
function Fields({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="divide-y divide-border/70 rounded-lg border border-border">
      {rows.map(([name, meaning]) => (
        <div key={name} className="grid gap-1 px-4 py-3 sm:grid-cols-[190px_1fr] sm:gap-4">
          <dt className="font-mono text-[13px] leading-[1.7] break-words text-card-foreground">{name}</dt>
          <dd className="text-[14px] leading-[1.65] text-muted-foreground">{meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

function Checklist({ title, items }: { title: string; items: ReactNode[] }) {
  return (
    <div className="rounded-lg border border-border bg-card/60 p-5">
      <h3 className="text-[14px] font-medium text-foreground">{title}</h3>
      <ul className="mt-3 flex flex-col gap-2.5">
        {items.map((item, index) => (
          <li key={index} className="flex gap-2.5 text-[14px] leading-[1.6] text-muted-foreground">
            <Check className="mt-[5px] size-3.5 shrink-0 text-ok" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div data-md="note" className="flex gap-3 rounded-lg border border-[oklch(0.75_0.12_75/0.35)] bg-[oklch(0.75_0.12_75/0.06)] px-4 py-3.5">
      <TriangleAlert className="mt-[3px] size-4 shrink-0 text-warn" />
      <p className="text-[14px] leading-[1.65] text-card-foreground/90">{children}</p>
    </div>
  );
}

function DocLink({ href, title, children }: { href: string; title: string; children: ReactNode }) {
  return (
    <a data-md="link" href={href} className="group rounded-lg border border-border bg-card/60 p-5 transition-colors hover:border-primary/60">
      <div className="flex items-center justify-between gap-3 text-[15px] font-medium text-foreground">
        {title}
        <ArrowUpRight className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
      </div>
      <p className="mt-1.5 text-[14px] leading-[1.6] text-muted-foreground">{children}</p>
    </a>
  );
}
