/**
 * The Project page (`/p/<project>/project`): where a phone finds every page of
 * the project that the bottom bar has no place for, with what each has to say
 * in a few words, and the two things the header of a wide screen holds, Agent
 * rules and Sleep project. The words and the groups are
 * `project-page-model.ts`'s; what only this page needs is read here, so it
 * costs nothing anywhere else.
 */
import { useState, type ReactNode } from "react";
import { ChartColumn, FlaskConical, HeartPulse, Lightbulb, type LucideIcon, Moon, Settings, SlidersHorizontal, Tag, UserRound, Wrench } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { DashboardOverview } from "../contracts";
import { firstUsageAsk } from "../usage-tasks";
import { type AgentRules, useAgentRules } from "./agents-menu";
import { RULE_LINE, ruleWords } from "./agents-menu-model";
import { isRemote } from "./api";
import { useCommandAvailability } from "./command";
import { DetailSheet } from "./detail-sheet";
import { InAppLink } from "./in-app-link";
import { PageProse, useOldData } from "./page-frame";
import { oldDataOf, oldest } from "./page-frame-model";
import {
  ciStatus,
  evalsStatus,
  labelsStatus,
  learningsStatus,
  leftoversStatus,
  localOnly,
  ownershipStatus,
  projectGroups,
  type RowId,
  type RowSaid,
  rulesStatus,
  saidOf,
  usageStatus,
} from "./project-page-model";
import { pagePath } from "./project-model";
import { ProjectSleepDialog, useProjectSleeps } from "./project-sleep";
import { sleepState } from "./project-sleep-model";
import type { Read } from "./query-reads";
import { reportLimitRows } from "./usage";
import { type DetailSheetControl, useDetailSheet } from "./use-detail-sheet";
import { useEvalProposals, useLabels, useProjectSleep, useTimeFormat, useUsage } from "./use-reads";

const ICONS: Record<RowId, LucideIcon> = {
  ci: HeartPulse,
  usage: ChartColumn,
  ownership: UserRound,
  reconciliation: Wrench,
  rules: SlidersHorizontal,
  learnings: Lightbulb,
  evals: FlaskConical,
  labels: Tag,
  settings: Settings,
  sleep: Moon,
};

/** The page behind a row; the two without one open something here. */
const PATHS: Record<Exclude<RowId, "rules" | "sleep">, string> = {
  ci: "/ci",
  usage: "/usage",
  ownership: "/ownership",
  reconciliation: "/reconciliation",
  learnings: "/learnings",
  evals: "/evals",
  labels: "/labels",
  settings: "/settings/general",
};

const ROW =
  "flex min-h-13 w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted disabled:cursor-not-allowed disabled:opacity-60";

const TONES = { quiet: "text-muted-foreground", warn: "font-medium text-status-warn", bad: "font-medium text-status-bad" } as const;

function Said({ said }: { said: RowSaid }) {
  if (said === null) return null;
  if (said === "loading") {
    return (
      <span className="shrink-0">
        <span className="sr-only">Loading…</span>
        <Skeleton aria-hidden className="h-3.5 w-16" />
      </span>
    );
  }
  return (
    <span data-row-status className={cn("max-w-[45%] shrink-0 text-right text-xs", TONES[said.tone])}>
      {said.text}
    </span>
  );
}

function RowWords({ icon: Icon, title, line, said }: { icon?: LucideIcon; title: string; line: string; said: RowSaid }) {
  return (
    <>
      {Icon !== undefined && <Icon aria-hidden className="mx-0.5 size-5 shrink-0" />}
      <span className="min-w-0 flex-1">
        <span className="block">{title}</span>
        <span className="block text-xs text-muted-foreground">{line}</span>
      </span>
      <Said said={said} />
    </>
  );
}

/** The rules of the project's agents, one row each; a row opens the same form the menu of a wide header does. */
function RulesSheet({ sheet, rules, known }: { sheet: DetailSheetControl; rules: AgentRules; known: boolean }) {
  return (
    <DetailSheet sheet={sheet} find={() => (known ? rules.entries : undefined)}>
      {(entries) => ({
        title: "Agent rules",
        body: (
          <div className="-mx-2">
            <ul>
              {entries.map((entry) => {
                const words = ruleWords(entry);
                const tone = entry.state === "off" || !entry.available ? "quiet" : entry.tone === "warn" || entry.tone === "bad" ? entry.tone : "quiet";
                return (
                  <li key={entry.sheet}>
                    <button type="button" className={ROW} disabled={!entry.available} onClick={() => sheet.leave(() => rules.open(entry.sheet))}>
                      <RowWords title={entry.label} line={RULE_LINE[entry.sheet]} said={words === null ? "loading" : { text: words, tone, look: false }} />
                    </button>
                  </li>
                );
              })}
            </ul>
            {rules.note !== null && <p className="px-2 pt-2 text-xs text-muted-foreground">{rules.note}</p>}
          </div>
        ),
      })}
    </DetailSheet>
  );
}

export function ProjectPage({
  project,
  feed,
  notSetUp,
}: {
  project: string;
  feed: Read<DashboardOverview>;
  /** The project's setup has not landed, so its reads fail by design. */
  notSetUp: boolean;
}): ReactNode {
  const remote = isRemote();
  const usage = useUsage(firstUsageAsk(null)).read;
  const evals = useEvalProposals().read;
  const data = feed.state === "loading" ? null : feed.data;
  const rules = useAgentRules(data);
  const rulesSheet = useDetailSheet("agent-rules");

  const tf = useTimeFormat();
  const sleepRead = useProjectSleep(project).read;
  const sleep = sleepState(sleepRead, tf.stamp, tf.zone);
  const sleeps = useProjectSleeps();
  const { disabled: sleepLocked } = useCommandAvailability("/api/sleep");
  const [confirming, setConfirming] = useState(false);

  useOldData(oldest([feed, usage, evals].map(oldDataOf)));

  const draw = (labels: RowSaid): ReactNode => {
    const groups = projectGroups(
      {
        ci: saidOf(feed, ({ mainCi }) => ciStatus(mainCi), notSetUp),
        usage: saidOf(usage, (report) => usageStatus(reportLimitRows(report, Date.parse(report.generatedAt))), notSetUp),
        ownership: saidOf(feed, ownershipStatus, notSetUp),
        reconciliation: saidOf(feed, leftoversStatus, notSetUp),
        rules: saidOf(feed, () => rulesStatus(rules.entries), notSetUp),
        learnings: saidOf(feed, ({ openLearnings }) => learningsStatus(openLearnings), notSetUp),
        evals: saidOf(evals, evalsStatus, notSetUp),
        labels,
      },
      {
        // Asleep, the strip under the header wakes it. A dashboard without the route has no sleep to offer.
        shown: remote || sleep.kind === "awake" || sleep.kind === "unknown" || sleepRead.state === "loading",
        said: remote ? localOnly : sleep.kind === "unknown" ? { text: "Not read", tone: "warn", look: false } : null,
      },
    );
    return groups.map(({ title, rows }) => (
      <section key={title} aria-label={title}>
        <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{title}</h2>
        <ul>
          {rows.map(({ id, ...words }) => {
            const inside = <RowWords icon={ICONS[id]} {...words} />;
            return (
              <li key={id}>
                {id === "rules" ? (
                  <button
                    type="button"
                    data-record={rulesSheet.row("all").record}
                    aria-haspopup="dialog"
                    className={ROW}
                    onClick={() => {
                      rules.reload();
                      rulesSheet.open("all");
                    }}
                  >
                    {inside}
                  </button>
                ) : id === "sleep" ? (
                  <button type="button" aria-haspopup="dialog" className={ROW} disabled={sleepLocked || sleep.kind !== "awake"} onClick={() => setConfirming(true)}>
                    {inside}
                  </button>
                ) : (
                  <InAppLink href={pagePath(project, PATHS[id])} className={ROW}>
                    {inside}
                  </InAppLink>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    ));
  };

  return (
    <div data-project-page className="-mx-2 space-y-4">
      <PageProse className="px-2 text-sm text-muted-foreground" text="The project's other pages. What needs a look is on top." />
      {remote ? draw(localOnly) : <WithLabels notSetUp={notSetUp}>{draw}</WithLabels>}
      {rules.parts}
      <RulesSheet sheet={rulesSheet} rules={rules} known={data !== null} />
      <ProjectSleepDialog project={project} open={confirming} onOpenChange={setConfirming} onSettled={sleeps.refresh} />
    </div>
  );
}

/** The labels are read on this machine alone, so on the hosted page nothing may ask for them. */
function WithLabels({ notSetUp, children }: { notSetUp: boolean; children: (said: RowSaid) => ReactNode }) {
  const { read } = useLabels();
  useOldData(oldDataOf(read));
  return children(saidOf(read, labelsStatus, notSetUp));
}
