/**
 * A project's name, its limit and its repositories on a phone (#1040): rows,
 * and one sheet for whichever is open. What a row says is decided in
 * `general-phone-model.ts`; the state is the page's (`project-repos.tsx`),
 * because a sheet's content goes when it closes.
 */
import { useEffect, useRef } from "react";
import { ExternalLink, Loader2, Plus, Trash2, UserX } from "lucide-react";

import type { ProjectReposView, ProjectRepoView, PullCap } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { capParts, countFor } from "./cap-model";
import { noticeText } from "./command-model";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { capRow, missingTitle, repoRecord, repoRow, repoTitle, setupOf } from "./general-phone-model";
import { HelpTip } from "./help-tip";
import { repoState } from "./project-repos-model";
import { CAP_HELP, MissingAgents, MissingAnswers, nameHelp, PlanLines, troublesOf, useChangePlan, type ChangePlan, type FileSetting, type MissingWork } from "./project-repos-shared";
import { RecordRow } from "./record-row";
import { SetupPanel } from "./setup";
import { fieldSheet, RowGroup, RowsLoading, SettingRow } from "./setting-row";
import { TONE_TEXT } from "./shell-parts";
import { toast } from "./toast";
import type { DetailSheetControl } from "./use-detail-sheet";

/** The records of the sheet that are no repository's. */
const NAME = "name";
const CAP = "cap";
const MISSING = "missing";

/** The second views of a repository's sheet. */
const SETUP = "setup";
const REMOVE = "remove";

const FOOT_BUTTON = "min-h-11 w-full";

interface RepositoriesPhoneProps {
  project: string;
  /** Whether the rows show. The sheet stays either way. */
  phone: boolean;
  sheet: DetailSheetControl;
  /** Null until the repositories are read. */
  view: ProjectReposView | null;
  /** Why they could not be. */
  problem: string | null;
  count: PullCap | undefined;
  name: FileSetting;
  cap: FileSetting;
  missing: MissingWork;
  onAdd: () => void;
  onChanged: () => void;
}

/** What the open sheet shows, from the page's live data. */
type Shown = { kind: "name" | "cap"; view: ProjectReposView } | { kind: "missing" } | { kind: "repo"; repo: ProjectRepoView; several: boolean };

function shownOf(record: string, view: ProjectReposView | null, known: boolean): Shown | null | undefined {
  if (record === MISSING) return known ? { kind: "missing" } : undefined;
  if (view === null) return undefined;
  if (record === NAME || record === CAP) return { kind: record, view };
  const repo = view.repos.find((each) => repoRecord(each) === record);
  return repo === undefined ? null : { kind: "repo", repo, several: view.repos.length > 1 };
}

export function RepositoriesPhone({ project, phone, sheet, view, problem, count, name, cap, missing, onAdd, onChanged }: RepositoriesPhoneProps) {
  /** The sheet as it is when an answer comes, which may be on another record by then. */
  const now = useRef(sheet);
  useEffect(() => {
    now.current = sheet;
  });
  const isOn = (record: string, view: string | null = null): boolean => now.current.isOpen && now.current.record === record && now.current.view === view;

  const removing = sheet.isOpen && sheet.view === REMOVE ? (view?.repos.find((repo) => repoRecord(repo) === sheet.record) ?? null) : null;
  const plan = useChangePlan(removing?.key == null ? null : { action: "remove", key: removing.key });
  const remove = async (repo: ProjectRepoView) => {
    const answer = await plan.make();
    if (answer === null) return;
    if (answer.kind === "refused") {
      // Told in the plan's place; with that closed since, nothing else would say it.
      if (!answer.told) toast({ tone: "error", title: `${repoTitle(repo)} was not removed`, description: noticeText(answer.error), key: "remove-repository" });
      return;
    }
    if (isOn(repoRecord(repo), REMOVE)) now.current.close();
    onChanged();
    toast({ tone: "success", title: `Removed ${repoTitle(repo)}`, key: "remove-repository" });
  };

  const save = (record: string, setting: FileSetting) => () => {
    void setting.save().then((saved) => {
      if (saved && isOn(record)) now.current.close();
    });
  };

  return (
    <>
      {phone && <Rows project={project} sheet={sheet} view={view} problem={problem} count={count} name={name} cap={cap} missing={missing} onAdd={onAdd} />}
      <DetailSheet sheet={sheet} find={(record) => shownOf(record, view, missing.known)}>
        {(shown) => {
          switch (shown.kind) {
            case "name":
              return fieldSheet({ ...ofFile("project-name", "Project name", name, save(NAME, name)), saved: shown.view.name ?? project, help: nameHelp(project) }, sheet);
            case "cap": {
              const counted = shown.view.cap === null ? undefined : countFor(shown.view.cap, count);
              const { value, held } = capRow(shown.view.cap, count);
              return fieldSheet(
                {
                  ...ofFile("project-cap", "Most open pull requests", cap, save(CAP, cap)),
                  saved: value,
                  placeholder: "No limit",
                  numeric: true,
                  help: (
                    <>
                      {counted !== undefined && (
                        <p className={cn("mb-2", held && TONE_TEXT.warn)}>
                          {value}: {capParts(counted)}.
                        </p>
                      )}
                      <p>{CAP_HELP}</p>
                    </>
                  ),
                },
                sheet,
              );
            }
            case "missing":
              return missingSheet(missing);
            case "repo":
              return repoSheet({ ...shown, sheet, plan, onRemove: () => void remove(shown.repo), onSetUp: () => {
                if (isOn(repoRecord(shown.repo), SETUP)) now.current.back();
                onChanged();
              } });
          }
        }}
      </DetailSheet>
    </>
  );
}

/** A setting of the project's own file, as the sheet's field. */
const ofFile = (id: string, label: string, setting: FileSetting, run: () => void) => ({
  // Not the wide page's id: for a moment both can be drawn.
  id: `${id}-sheet`,
  label,
  text: setting.shown,
  problems: setting.problem === null ? [] : [setting.problem],
  onChange: setting.disabled ? null : setting.type,
  save: { canSave: setting.canSave, pending: setting.pending, error: setting.error, run },
});

function Rows({ project, sheet, view, problem, count, name, cap, missing, onAdd }: Omit<RepositoriesPhoneProps, "phone" | "onChanged">) {
  if (view === null && problem !== null) return <p className="text-sm text-status-bad [overflow-wrap:anywhere]">The repositories could not be read: {problem}</p>;
  const several = view !== null && view.repos.length > 1;
  // Locked, the row and its sheet both show what is saved.
  const nameEdited = name.edited && !name.disabled;
  const capEdited = cap.edited && !cap.disabled;
  const limit = capRow(view?.cap ?? null, count);
  const lacking = missingTitle(missing.agents) ?? (troublesOf(missing).length > 0 ? "Some worktrees need a look" : null);
  return (
    <>
      <RowGroup title="This project" aside="Saved on this machine">
        {view === null ? (
          <RowsLoading count={2} />
        ) : (
          <>
            <SettingRow label="Project name" value={nameEdited ? name.shown || "Empty" : (view.name ?? project)} edited={nameEdited} problem={nameEdited && (name.problem !== null || name.error !== null)} {...sheet.row(NAME)} />
            <SettingRow
              label="Most open pull requests"
              value={capEdited ? cap.shown || "No limit" : limit.value}
              warn={!capEdited && limit.held}
              edited={capEdited}
              problem={capEdited && (cap.problem !== null || cap.error !== null)}
              {...sheet.row(CAP)}
            />
          </>
        )}
      </RowGroup>
      <RowGroup
        title="Repositories"
        aside={
          <HelpTip label="About Repositories">
            One backlog and one crew for all of them. A ticket is built in the one its label names. Each keeps its own base branch, gates, prompts and
            merge rule, and an agent works on one ticket in one of them at a time.
          </HelpTip>
        }
      >
        {view === null ? (
          <RowsLoading count={3} />
        ) : (
          <>
            {several && lacking !== null && (
              <RecordRow className="bg-status-warn/5 px-4" leading={<UserX aria-hidden className={cn("size-4", TONE_TEXT.warn)} />} title={lacking} {...sheet.row(MISSING)} />
            )}
            {view.repos.map((repo) => (
              <RecordRow key={repoRecord(repo)} className="px-4" strong {...repoRow(repo, several)} {...sheet.row(repoRecord(repo))} />
            ))}
            <button
              type="button"
              className="flex min-h-12 w-full cursor-pointer items-center gap-2 px-4 text-left text-sm transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
              onClick={onAdd}
            >
              <Plus aria-hidden className="size-4 text-muted-foreground" />
              Add repository
            </button>
          </>
        )}
      </RowGroup>
    </>
  );
}

function missingSheet({ agents, making, answers, disabled, make }: MissingWork): SheetRecord {
  return {
    title: "Agents without a worktree",
    body: (
      <div className="space-y-4 text-sm">
        {agents.length > 0 ? <MissingAgents agents={agents} /> : <p>Every agent has its worktrees.</p>}
        {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
        <div role="status" className="space-y-2 [overflow-wrap:anywhere]">
          <MissingAnswers answers={answers} />
        </div>
      </div>
    ),
    foot: (agents.length > 0 || making !== null) && (
      <Button type="button" className={FOOT_BUTTON} disabled={making !== null || disabled} onClick={() => void make()}>
        {making !== null && <Loader2 aria-hidden className="animate-spin" />}
        {making === null ? "Create their worktrees" : `Creating ${making}'s…`}
      </Button>
    ),
  };
}

function repoSheet({ repo, several, sheet, plan, onRemove, onSetUp }: {
  repo: ProjectRepoView;
  several: boolean;
  sheet: DetailSheetControl;
  plan: ChangePlan;
  onRemove: () => void;
  onSetUp: () => void;
}): SheetRecord {
  const state = repoState(repo);
  const setup = setupOf(repo);
  const removable = several && !repo.home && repo.key !== null;
  const panel = setup !== null && <SetupPanel setup={setup} repo={{ key: repo.key!, slug: repo.slug ?? repo.key! }} onSubmitted={onSetUp} />;
  return {
    title: repoTitle(repo),
    body: (
      <div className="space-y-4">
        <div>
          <p className={cn("text-sm font-medium", TONE_TEXT[state.tone])}>{state.word}</p>
          <p className="text-sm [overflow-wrap:anywhere]">{state.detail}</p>
          {state.url !== null && (
            <a href={state.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1 text-sm underline underline-offset-2">
              Open the setup PR
              <ExternalLink aria-hidden className="size-3" />
            </a>
          )}
        </div>
        <DetailFields
          fields={[
            ...(several && repo.label !== null ? [{ label: "Ticket label", value: <span className="font-mono text-xs">{repo.label}</span> }] : []),
            { label: "Folder", value: <span className="font-mono text-xs">{repo.path}</span> },
          ]}
        />
        {setup?.status === "setup-pending" && panel}
        {several && repo.home && <p className="text-xs text-muted-foreground">This is the project's first repository, so it cannot be removed.</p>}
        {removable && (
          // Apart from the rest: it is the one thing here that takes something away.
          <div className="border-t pt-4">
            <Button type="button" variant="outline" className={cn("h-11", TONE_TEXT.bad)} onClick={() => sheet.show(REMOVE)}>
              <Trash2 aria-hidden />
              Remove from project
            </Button>
          </div>
        )}
      </div>
    ),
    foot: setup?.status === "needs-setup" && (
      <Button type="button" className={FOOT_BUTTON} onClick={() => sheet.show(SETUP)}>
        Set up
      </Button>
    ),
    views: {
      ...(setup?.status === "needs-setup" && { [SETUP]: { title: `Set up ${repoTitle(repo)}`, body: panel, form: true } }),
      ...(removable && {
        [REMOVE]: {
          title: `Remove ${repoTitle(repo)}`,
          body: (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">The repository, its folder and its worktrees stay as they are. It leaves this project's backlog and crew.</p>
              <PlanLines planned={plan.planned} />
            </div>
          ),
          foot: (
            <Button type="button" variant="destructive" className={FOOT_BUTTON} disabled={plan.planned.state !== "ready" || plan.making} onClick={onRemove}>
              {plan.making && <Loader2 aria-hidden className="animate-spin" />}
              Remove repository
            </Button>
          ),
        },
      }),
    },
  };
}
