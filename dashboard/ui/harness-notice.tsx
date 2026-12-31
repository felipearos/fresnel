/**
 * The strip that says there is new code for the agents, or that an update is
 * under way (#941): one line under the header of every page, and a sheet that
 * says what changes, who restarts, and holds the Update button. A press gets
 * the new code and asks every agent to go on with it; each finishes its work
 * first, so the strip then counts them until the last one has. It goes on
 * without this page. About the host, so it is the same on every page; the
 * words are `harness-notice-model.ts`'s.
 */
import { useEffect, useState, type ReactNode } from "react";
import { CircleArrowUp, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { HarnessUpdateResult, ProjectView } from "../contracts";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { dataOf } from "./full-lists-model";
import { followsUpdate, harnessNotice, type HarnessAgent, type HarnessNoticeView } from "./harness-notice-model";
import { InAppLink } from "./in-app-link";
import { pagePath, projectName } from "./project-model";
import { RELAY_QUEUED } from "./remote-model";
import { useSheetLeave, type SheetPick } from "./sheet-leave";
import { useDetailSheet } from "./use-detail-sheet";
import { useHarnessFollow, useHarnessVersion, useTimeFormat } from "./use-reads";

/** How long the page says an update runs before a reading does: a hosted page's comes through the store. */
const PRESSED_MS = 2 * 60_000;

/** What a project is called, by its id. */
type Called = (project: string) => string;

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5">
      <dt className="min-w-0">{label}</dt>
      <dd className="min-w-0 text-right text-muted-foreground">{children}</dd>
    </div>
  );
}

/** Agents by name, each a way to its own page. */
function Agents({ agents, pick, called }: { agents: readonly (HarnessAgent & { why?: string })[]; pick: SheetPick; called: Called }) {
  return (
    <ul className="divide-y">
      {agents.map(({ project, loop, why }) => {
        const href = pagePath(project, `/loops/${encodeURIComponent(loop)}`);
        return (
          <li key={`${project}\n${loop}`}>
            <InAppLink
              href={href}
              onClick={(event) => pick(event, href)}
              className="flex min-h-11 flex-wrap items-center gap-x-2 rounded-md py-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              <span className="font-medium">{loop}</span> <span className="text-muted-foreground">in {called(project)}</span>
              {why !== undefined && <span className="w-full text-muted-foreground">{why}</span>}
            </InAppLink>
          </li>
        );
      })}
    </ul>
  );
}

function Under({ progress: { done, total, rows }, called }: { progress: NonNullable<HarnessNoticeView["progress"]>; called: Called }) {
  return (
    <div>
      <Progress value={(done / total) * 100} aria-label={`${String(done)} of ${String(total)} agents updated`} className="mb-2" />
      <ul>
        {rows.map((row) => (
          <li key={row.project} className="py-1.5">
            <div className="flex justify-between gap-4">
              <span className="min-w-0">{called(row.project)}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{row.done === row.total ? "Up to date" : `${String(row.done)} of ${String(row.total)}`}</span>
            </div>
            {row.waiting.map((words) => (
              <p key={words} className="text-xs text-muted-foreground">
                {words}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Body({ notice, pick, called, checked }: { notice: HarnessNoticeView; pick: SheetPick; called: Called; checked: string | null }) {
  const { kind, problems, changes, restarts, progress, cannot, failed, unsure } = notice;
  const goesOn = kind === "starting" || kind === "updating";
  const said = problems.map((problem) => <p key={problem}>{problem}</p>);
  return (
    <div className="space-y-4 text-sm leading-5 [overflow-wrap:anywhere]" data-harness-sheet={kind}>
      {notice.warn && said}
      {kind === "starting" && <p>Getting the new code. Then every agent restarts on it, after the work it is on.</p>}
      {progress !== null && <Under progress={progress} called={called} />}
      {goesOn && <p className="text-muted-foreground">You can close the app. It goes on without you.</p>}
      {!goesOn && changes !== null && changes.subjects.length > 0 && (
        <Part title="What is new">
          <ul className="space-y-1.5">
            {/* By place: two changes can have the same subject. */}
            {changes.subjects.map((subject, index) => (
              <li key={index}>{subject === "" ? "(no title)" : subject}</li>
            ))}
            {changes.more > 0 && <li className="text-muted-foreground">and {changes.more} more</li>}
          </ul>
        </Part>
      )}
      {restarts !== null && (
        <dl className="divide-y border-y">
          <Fact label="Agents that restart">{restarts}</Fact>
          <Fact label="Work in progress">Finishes first</Fact>
        </dl>
      )}
      {failed.length > 0 && (
        <Part title="Did not update">
          <Agents agents={failed} pick={pick} called={called} />
        </Part>
      )}
      {cannot.length > 0 && (
        <Part title={cannot.length === 1 ? "Needs one restart from you" : "Need one restart each from you"}>
          <p>
            {cannot.length === 1 ? "This agent" : "These agents"} started on a version that cannot update itself while it runs. Open {cannot.length === 1 ? "its page" : "each one's page"} and restart it once. After that, Update takes care of it.
          </p>
          <Agents agents={cannot} pick={pick} called={called} />
        </Part>
      )}
      {unsure.length > 0 && (
        <Part title="Could not tell which version these run">
          <Agents agents={unsure} pick={pick} called={called} />
        </Part>
      )}
      {/* Beside an update that works, what is wrong with another copy comes last. */}
      {!notice.warn && said.length > 0 && <Part title="Not part of this update">{said}</Part>}
      {checked !== null && <p className="text-xs text-muted-foreground">Checked {checked}.</p>}
    </div>
  );
}

/** Whether an update this page was told has begun is still to show in a reading. */
function usePressed(): [string | null, (at: string) => void] {
  const [pressedAt, setPressedAt] = useState<string | null>(null);
  useEffect(() => {
    if (pressedAt === null) return;
    const timer = window.setTimeout(() => setPressedAt(null), PRESSED_MS);
    return () => window.clearTimeout(timer);
  }, [pressedAt]);
  return [pressedAt, setPressedAt];
}

export function HarnessNotice({ projects }: { projects: readonly ProjectView[] | null }) {
  const called: Called = (id) => projectName(projects, id);
  const { read, refresh } = useHarnessVersion();
  // A failed poll keeps the last reading, and so the notice.
  const view = dataOf(read);
  const [pressedAt, press] = usePressed();
  const notice = harnessNotice(view, pressedAt, called);
  useHarnessFollow(followsUpdate(notice));
  const tf = useTimeFormat();
  const sheet = useDetailSheet("update");
  const { pick, question } = useSheetLeave(sheet);
  const command = useCommand("/api/harness-update");
  const [error, setError] = useState<CommandError | null>(null);
  const { onOpen, record } = sheet.row("all");

  const update = async (): Promise<void> => {
    setError(null);
    const sent = await command.send<HarnessUpdateResult>({});
    // Whatever came of it, the reading may have changed.
    refresh();
    if (!sent.ok) {
      setError(sent.error);
      return;
    }
    if (sent.value !== null) press(sent.value.startedAt);
    if (sheet.isOn("all")) sheet.close();
  };

  const checked = view?.readAt == null ? null : tf.dayTime(view.readAt);
  const drawn = (shown: HarnessNoticeView | "current"): SheetRecord => {
    const close = (words: string): ReactNode => (
      <Button variant="outline" className="h-11 flex-1" onClick={sheet.close}>
        {words}
      </Button>
    );
    if (shown === "current") return { title: "Everything is up to date", body: <p className="text-sm">Every agent runs the newest code.</p>, foot: close("Close") };
    return {
      title: shown.title,
      body: <Body notice={shown} pick={pick} called={called} checked={checked} />,
      foot: (
        <>
          {/* What an answer says stays in sight, whatever the list above is scrolled to. */}
          {error !== null && (
            <AnswerLine answer={error} className="w-full text-sm text-status-bad">
              <CommandNotice error={error} />
            </AnswerLine>
          )}
          {shown.action !== null && command.why !== null && <p className="w-full text-sm text-muted-foreground">{command.why}</p>}
          {command.queued && <p role="status" className="w-full text-sm text-muted-foreground">{RELAY_QUEUED}</p>}
          {shown.action !== null && (
            <Button className="h-11 flex-1" disabled={command.disabled || command.pending} onClick={() => void update()}>
              {command.pending ? "Starting…" : shown.action}
            </Button>
          )}
          {close(shown.action === null ? "Close" : "Not now")}
        </>
      ),
    };
  };

  return (
    <>
      {notice !== null && (
        // Not sticky, unlike the sleep banner: two sticky strips would cover each other.
        <section
          aria-label="Updates"
          data-harness-notice={notice.kind}
          className={cn("flex items-center gap-2 border-b px-4 text-xs", notice.warn ? "border-status-warn/30 bg-status-warn/[0.08]" : "bg-muted/40")}
        >
          {notice.warn ? <TriangleAlert className="size-3.5 shrink-0 text-status-warn" aria-hidden /> : <CircleArrowUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
          <span className="min-w-0 flex-1 truncate tabular-nums">{notice.line}</span>
          {/* A thumb's height, around a button that leaves the strip its look. */}
          <button
            type="button"
            data-record={record}
            aria-haspopup="dialog"
            aria-expanded={sheet.isOpen}
            className="group flex h-11 shrink-0 items-center outline-none md:h-9"
            onClick={(event) => {
              // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
              event.currentTarget.focus({ preventScroll: true });
              setError(null);
              onOpen();
            }}
          >
            <span
              className={cn(
                "flex h-8 items-center rounded-md px-3 font-medium group-focus-visible:ring-2 group-focus-visible:ring-ring md:h-7",
                notice.kind === "ready" ? "bg-primary text-primary-foreground" : "border bg-background text-foreground",
              )}
            >
              {notice.kind === "ready" ? "Update" : "Details"}
            </span>
          </button>
        </section>
      )}
      {/* Kept while the strip is gone: the last agent can finish with the sheet open. */}
      <DetailSheet sheet={sheet} find={() => (view === null ? undefined : (notice ?? "current"))}>
        {drawn}
      </DetailSheet>
      {question}
    </>
  );
}
