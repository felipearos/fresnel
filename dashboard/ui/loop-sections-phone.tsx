/**
 * The bodies of a loop's sections on a phone (#1011): rows that fit the
 * screen, each with a sheet for what the desktop's columns and cards say.
 * Runs, Control history, Notifications and Plugins sit beside the desktop form
 * of the same read; `loop-sections-model.ts` decides what the rows say.
 */
import { type ReactNode, useId } from "react";

import type { ActorView, ClaimView, DashboardLoop, IssueHistoryView, JournalEntryView, PresenceView } from "../contracts";
import { ROLE_PANELS } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { supervisorLines } from "./crew-model";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold } from "./fold";
import { issueHref, issueRef } from "./issue-link";
import { LabelText } from "./label";
import { SkeletonLines, SkeletonRows } from "./loading";
import type { LoopFoldId } from "./loop-folds-model";
import { CopyRaw, issueWord, StageText, Toned } from "./loop-parts";
import { type LiveDifference, liveDifferences, runningFirst } from "./loop-sections-model";
import { PanelLink } from "./panel-link";
import { RecordList, RecordRow, type RecordStatus } from "./record-row";
import { evidence, expiry } from "./records";
import { Absent, ageOf, TONE_TEXT, type Tone, toneOf } from "./shell-parts";
import { compactTokens } from "./usage-format";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** What a list shows before "Show all". */
export const FIRST = 5;

export const recordStatus = (label: string, tone: Tone): RecordStatus => ({ label, tone: tone === "neutral" ? "quiet" : tone });

/** Text of a section, on the line its rows' text starts from. */
export const SectionText = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn("px-3 text-sm text-muted-foreground [overflow-wrap:anywhere]", className)}>{children}</p>
);

export function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-1">
      <h3 id={id} className="px-3 text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** An instant in a sheet: the time itself, since a phone has no hover to show it, and its age. */
export function useMoment(nowMs: number): (iso: string) => string {
  const tf = useTimeFormat();
  return (iso) => `${tf.stamp(iso)}, ${ageOf(iso, nowMs)}`;
}

/** The ways out of a record: its ticket, and its pull request. Null with neither. */
function linksOf(repoUrl: string | null, issue: number | null, pr: number | null = null): ReactNode {
  const ticket = issue === null ? null : issueHref(repoUrl, issue);
  const pull = pr === null || repoUrl === null ? null : `${repoUrl}/pull/${pr}`;
  if (ticket === null && pull === null) return null;
  return (
    <>
      {issue !== null && ticket !== null && (
        <Button asChild className="flex-1">
          <PanelLink href={ticket} tab={{ kind: "ticket", number: issue }}>
            Open {issueRef(issue)}
          </PanelLink>
        </Button>
      )}
      {pr !== null && pull !== null && (
        <Button asChild variant={ticket === null ? "default" : "outline"} className="flex-1">
          <PanelLink href={pull} tab={{ kind: "pull", number: pr }}>
            Open PR #{pr}
          </PanelLink>
        </Button>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- issues */

const issueKey = ({ issue }: IssueHistoryView): string => String(issue);

/** The issues the loop has worked on, the active one first. */
export function PhoneIssues({ entry, presence, nowMs }: { entry: Pick<DashboardLoop, "role" | "repoUrl">; presence: PresenceView; nowMs: number }) {
  const panels = ROLE_PANELS[entry.role];
  const sheet = useDetailSheet("loop-issues");
  const moment = useMoment(nowMs);
  const titleOf = (issue: IssueHistoryView): string => {
    if (issue.title !== null) return issue.title;
    if (issue.state !== "active") return "recorded outcome";
    return panels.phases ? `phase ${presence.phase.index}: ${presence.phase.label}` : "active";
  };
  const pullOf = (issue: IssueHistoryView): string | null => (!panels.pr || issue.pr === null ? null : `PR #${issue.pr}${issue.draft ? ", draft" : ""}`);
  return (
    <>
      {presence.issues.length === 0 ? (
        <SectionText>No issue history yet.</SectionText>
      ) : (
        <RecordList
          groups={[{ items: presence.issues }]}
          first={FIRST}
          itemKey={issueKey}
          render={(issue) => (
            <RecordRow
              title={`${issueRef(issue.issue)} ${titleOf(issue)}`}
              strong={issue.state === "active"}
              status={recordStatus(...issueWord(issue))}
              facts={[pullOf(issue), ageOf(issue.at, nowMs)]}
              {...sheet.row(issueKey(issue))}
            />
          )}
        />
      )}
      <DetailSheet sheet={sheet} find={(key) => presence.issues.find((issue) => issueKey(issue) === key) ?? null}>
        {(issue) => ({
          title: `${issueRef(issue.issue)} ${titleOf(issue)}`,
          body: (
            <DetailFields
              fields={[
                { label: "State", value: issueWord(issue)[0] },
                ...(panels.pr ? [{ label: "Pull request", value: pullOf(issue) ?? "none" }] : []),
                ...(issue.detail === null ? [] : [{ label: "Detail", value: <LabelText text={issue.detail} /> }]),
                { label: "When", value: moment(issue.at) },
              ]}
            />
          ),
          foot: linksOf(entry.repoUrl, issue.issue, panels.pr ? issue.pr : null),
        })}
      </DetailSheet>
    </>
  );
}

/* -------------------------------------------------------------- activity */

const actorKey = (actor: ActorView): string => actor.stage + (actor.invocation ?? "");
const actorState = ({ state }: ActorView): string => (state === "unknown" ? "untracked" : state);
const actorAt = ({ activityAt, startedAt }: ActorView): string | null => activityAt ?? startedAt;

/** The loop's agents, who works now first, over its recent stages (`feed`). */
export function PhoneActivity({ actors, nowMs, feed }: { actors: readonly ActorView[]; nowMs: number; feed: ReactNode }) {
  const sheet = useDetailSheet("loop-agents");
  const moment = useMoment(nowMs);
  return (
    <>
      <Part title="Agents">
        {actors.length === 0 ? (
          <SectionText>No stage activity yet.</SectionText>
        ) : (
          <RecordList
            groups={[{ items: runningFirst(actors) }]}
            first={FIRST}
            itemKey={actorKey}
            render={(actor) => {
              const at = actorAt(actor);
              return (
                <RecordRow
                  title={actor.stage}
                  status={recordStatus(actorState(actor), toneOf(actor.state))}
                  facts={[actor.lastAction ?? "waiting for activity"]}
                  value={at === null ? undefined : ageOf(at, nowMs)}
                  {...sheet.row(actorKey(actor))}
                />
              );
            }}
          />
        )}
      </Part>
      <Part title="Recent activity">
        <div className="px-3">{feed}</div>
      </Part>
      <DetailSheet sheet={sheet} find={(key) => actors.find((actor) => actorKey(actor) === key) ?? null}>
        {(actor) => {
          const at = actorAt(actor);
          return {
            title: actor.stage,
            body: (
              <DetailFields
                fields={[
                  { label: "State", value: actorState(actor) },
                  { label: "Last action", value: <LabelText text={actor.lastAction ?? "waiting for activity"} /> },
                  ...(actor.runner === null && actor.model === null ? [] : [{ label: "Runs on", value: [actor.runner, actor.model].filter(Boolean).join(" · ") }]),
                  ...(at === null ? [] : [{ label: "When", value: moment(at) }]),
                ]}
              />
            ),
          };
        }}
      </DetailSheet>
    </>
  );
}

/* ---------------------------------------------------------- repositories */

/** How the loop stands in each repository; what can be done about one stays in the section, under these. */
export function PhoneRepositories({ entry }: { entry: DashboardLoop }) {
  const sheet = useDetailSheet("loop-repositories");
  const lines = supervisorLines(entry);
  return (
    <>
      <RecordList
        groups={[{ items: lines }]}
        first={FIRST}
        itemKey={({ repo }) => repo}
        render={({ repo, state, tone }) => <RecordRow title={repo} status={recordStatus(state, tone)} {...sheet.row(repo)} />}
      />
      <DetailSheet sheet={sheet} find={(key) => lines.find(({ repo }) => repo === key) ?? null}>
        {({ repo, state, tone, worktree }) => ({
          title: repo,
          body: (
            <DetailFields
              fields={[
                { label: "State", value: <span className={TONE_TEXT[tone]}>{state}</span> },
                { label: "Folder", value: worktree === null ? "none" : <span className="font-mono text-xs">{worktree}</span> },
              ]}
            />
          ),
        })}
      </DetailSheet>
    </>
  );
}

/* ------------------------------------------------------------------- run */

/** Label left, value right; a long value wraps under itself. */
function Facts({ rows }: { rows: readonly (readonly [label: string, value: ReactNode])[] }) {
  return (
    <dl className="px-3">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-4 text-sm leading-5">
          <dt className="max-w-[45%] shrink-0 text-muted-foreground">{label}</dt>
          <dd className="min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">{value ?? <Absent>unknown</Absent>}</dd>
        </div>
      ))}
    </dl>
  );
}

function failureWord({ state, reason, current }: DashboardLoop["runnerFailure"]): ReactNode {
  if (state === "none") return "none recorded";
  if (state !== "failed") return null;
  const kind = reason?.kind ?? "failed";
  return current ? <span className={TONE_TEXT.bad}>{kind}</span> : `${kind}, recovered`;
}

function tokenRows(usage: DashboardLoop["usage"]): [string, ReactNode][] {
  if (usage === null) return [["Tokens", null]];
  const { context, run, iteration, session } = usage;
  const inOut = (tokens: { inputTotal: number; output: number }): string => `${compactTokens(tokens.inputTotal)} in, ${compactTokens(tokens.output)} out`;
  return [
    ["Context", `${compactTokens(context.tokens)}${context.window === null ? "" : ` of ${compactTokens(context.window)}`}${context.percent === null ? "" : `, ${context.percent}%`}`],
    ["This run", run && `${inOut(run.usage)}, ${run.steps} steps`],
    ["This iteration", `${inOut(iteration.usage)}, ${iteration.turns} turns`],
    ["Model", context.model],
    ["Session", session],
  ];
}

function LiveReading({ entry, nowMs }: { entry: DashboardLoop; nowMs: number }) {
  const differences = liveDifferences(entry);
  if (differences === null || entry.presence === null) return <SectionText>The observer returned nothing for this worktree, so only the durable record is shown.</SectionText>;
  const observed = `observed ${ageOf(entry.presence.observedAt, nowMs)}`;
  if (differences.length === 0) return <SectionText>The live reading agrees, {observed}.</SectionText>;
  const said = (value: LiveDifference["live"]): string => value ?? "unknown";
  return (
    <>
      <SectionText className="text-status-warn">The live reading differs from the record, {observed}.</SectionText>
      <Facts
        rows={differences.map(({ label, live, record }) => [
          label,
          <>
            {said(live)} <span className="block text-xs text-muted-foreground">record: {said(record)}</span>
          </>,
        ])}
      />
    </>
  );
}

const claimKey = ({ issue, loop }: ClaimView): string => `claim:${issue}:${loop}`;
const journalKey = ({ name }: JournalEntryView): string => `journal:${name}`;

function RawFold({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <div className="space-y-2 px-3">
      <CopyRaw text={text} />
      <pre className="rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{text}</pre>
    </div>
  );
}

/** Everything the record says of the run, down to the record itself. `actions` are the worktree's. */
export function PhoneRun({ entry, nowMs, actions }: { entry: DashboardLoop; nowMs: number; actions: ReactNode }) {
  const tf = useTimeFormat();
  const sheet = useDetailSheet("loop-run");
  const moment = useMoment(nowMs);
  const { iteration, lastEvent, claims, journal } = entry;
  return (
    <div className="space-y-3">
      <Part title="Progress">
        <Facts
          rows={[
            ["Iteration", iteration && (iteration.max === null ? iteration.index : `${iteration.index} of ${iteration.max}`)],
            ["Stage", entry.stage && <StageText stage={entry.stage} phase={entry.phase} resumedAt={entry.resumedAt} />],
            ["Heartbeat", entry.heartbeat && ageOf(entry.heartbeat, nowMs)],
            [
              "Last event",
              lastEvent && (
                <>
                  {lastEvent.name}, {ageOf(lastEvent.at, nowMs)}
                  {lastEvent.detail && <span className="block text-xs text-muted-foreground">{lastEvent.detail}</span>}
                </>
              ),
            ],
            ["Runner failure", failureWord(entry.runnerFailure)],
          ]}
        />
      </Part>
      <Part title="Tokens">
        <Facts rows={tokenRows(entry.usage)} />
      </Part>
      <Part title="Identity">
        <Facts
          rows={[
            ["Run", entry.run],
            ["Issue", entry.issue === null ? "none" : issueRef(entry.issue)],
            ["Branch", entry.branch],
            ["Supervisor", <Toned word={entry.supervisor} />],
            ["Worktree", <Toned word={entry.worktreeStatus} />],
            ["State record", <Toned word={entry.stateProblem ?? "live"} />],
            ["Path", entry.worktree],
          ]}
        />
      </Part>
      <Part title="Live presence">
        <LiveReading entry={entry} nowMs={nowMs} />
      </Part>
      <Part title="Claims">
        {claims.length === 0 ? (
          <SectionText>No claimed tickets.</SectionText>
        ) : (
          <RecordList
            groups={[{ items: claims }]}
            first={FIRST}
            itemKey={claimKey}
            render={(claim) => (
              <RecordRow
                title={[issueRef(claim.issue), claim.title].filter(Boolean).join(" ")}
                status={recordStatus(claim.status, toneOf(claim.status))}
                facts={[expiry(claim, tf)]}
                {...sheet.row(claimKey(claim))}
              />
            )}
          />
        )}
      </Part>
      <Part title="Journal">
        {journal === null ? (
          <SectionText>Unknown: the journal could not be read.</SectionText>
        ) : journal.length === 0 ? (
          <SectionText>No entries signed by this loop.</SectionText>
        ) : (
          <RecordList
            groups={[{ items: journal }]}
            // Fewer than the other lists: it is the last of six parts of one section.
            first={2}
            itemKey={journalKey}
            render={(item) => (
              <RecordRow
                title={item.title ?? item.name}
                facts={[item.issue === null ? "no ticket" : issueRef(item.issue), item.outcome ?? "no outcome recorded"]}
                value={item.at === null ? undefined : tf.date(item.at)}
                {...sheet.row(journalKey(item))}
              />
            )}
          />
        )}
      </Part>
      {actions !== null && (
        <Part title="Worktree">
          <div className="px-3">{actions}</div>
        </Part>
      )}
      {/* Nothing remembers it, so it starts closed. */}
      <Fold memory={null} title="Raw record" level={4} className="border-t">
        <RawFold value={entry} />
      </Fold>
      <DetailSheet
        sheet={sheet}
        find={(key) => {
          const claim = claims.find((item) => claimKey(item) === key);
          if (claim !== undefined) {
            return {
              title: [issueRef(claim.issue), claim.title].filter(Boolean).join(" "),
              body: (
                <DetailFields
                  fields={[
                    { label: "Claim", value: claim.status },
                    { label: "Lease", value: claim.expiresAt === null ? expiry(claim, tf) : `${expiry(claim, tf)} (${tf.stamp(claim.expiresAt)})` },
                    { label: "Evidence", value: evidence(claim) },
                  ]}
                />
              ),
              foot: linksOf(entry.repoUrl, claim.issue),
            };
          }
          const item = journal?.find((one) => journalKey(one) === key);
          if (item === undefined) return null;
          return {
            title: item.title ?? item.name,
            body: (
              <DetailFields
                fields={[
                  { label: "Outcome", value: item.outcome ?? "no outcome recorded" },
                  { label: "Ticket", value: item.issue === null ? "no ticket" : issueRef(item.issue) },
                  ...(item.at === null ? [] : [{ label: "Written", value: moment(item.at) }]),
                  { label: "File", value: item.name },
                ]}
              />
            ),
            foot: linksOf(entry.repoUrl, item.issue),
          };
        }}
      >
        {(record) => record}
      </DetailSheet>
    </div>
  );
}

/* --------------------------------------------------------------- loading */

const rowsLoading = (count: number): ReactNode => <SkeletonRows count={count} className="px-3" />;

/** Each section's body before the loop's row is read. */
export const PHONE_BODIES_LOADING: Record<LoopFoldId, ReactNode> = {
  activity: rowsLoading(3),
  issues: rowsLoading(3),
  repositories: rowsLoading(2),
  plugins: rowsLoading(2),
  notifications: rowsLoading(3),
  "raw-log": <SkeletonLines count={3} className="px-3" />,
  cost: rowsLoading(3),
  runs: rowsLoading(3),
  control: rowsLoading(3),
  run: <SkeletonLines count={8} className="px-3" />,
};

