/**
 * The project's repositories, in Settings, General (#926): its name, each
 * repository with where its setup stands, and adding or removing one.
 *
 * Both changes show their plan first, which is the harness's own dry run, and
 * a refusal is shown in the harness's words. A repository that is not set up
 * has its setup form here, and its tickets wait until that is merged. Only the
 * machine's page has any of this: the folders are its own.
 */
import { ExternalLink, FolderGit2, Loader2, Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { ProjectReposRequest, ProjectReposResult, ProjectRepoView, PullCap } from "../contracts";
import { capCount, capHolds, capParts, countFor } from "./cap-model";
import { AnswerLine, CommandNotice } from "./command";
import { FormSection } from "./form-section";
import { setupOf } from "./general-phone-model";
import { lazyDialog } from "./lazy";
import { SkeletonFields } from "./loading";
import { useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { addBody, agentsWithout, EMPTY_ADD, offered, repoState, type AddDraft } from "./project-repos-model";
import { RepositoriesPhone } from "./project-repos-phone";
import {
  CAP_HELP,
  MissingAgents,
  MissingAnswers,
  nameHelp,
  PlanLines,
  troublesOf,
  useChangePlan,
  useMissingWork,
  useProjectCap,
  useProjectName,
  type FileSetting,
  type MissingWork,
} from "./project-repos-shared";
import { SetupPanel } from "./setup";
import { Dot, TONE_TEXT } from "./shell-parts";
import { Tip } from "./tip";
import { toast } from "./toast";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useDashboard, useProjectRepos, useProjects } from "./use-reads";

const AddProjectDialog = lazyDialog(() => import("./add-project"), "AddProjectDialog");

/** A change shown as what it will do, then made. */
function PlanDialog({
  title,
  blurb,
  confirm,
  request,
  onClose,
  onDone,
  children,
}: {
  title: string;
  blurb: string;
  confirm: string;
  request: ProjectReposRequest;
  onClose: () => void;
  onDone: (done: ProjectReposResult) => void;
  /** Fields that change the request, given the latest plan. */
  children?: (plan: ProjectReposResult | null) => React.ReactNode;
}) {
  const { planned, last, making, make } = useChangePlan(request);
  const confirmed = async () => {
    const answer = await make();
    if (answer?.kind === "answered") onDone(answer.value);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !making && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{blurb}</DialogDescription>
        </DialogHeader>
        {children?.(last)}
        <PlanLines planned={planned} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={making} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={planned.state !== "ready" || making} onClick={() => void confirmed()}>
            {making && <Loader2 className="animate-spin" />}
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const ADD_FIELDS: readonly { field: keyof AddDraft; label: string; home: boolean }[] = [
  { field: "key", label: "Short name", home: false },
  { field: "label", label: "Ticket label", home: false },
  { field: "homeKey", label: "First repository's short name", home: true },
  { field: "homeLabel", label: "First repository's ticket label", home: true },
];

/** The plan of adding the repository at `path`. `unnamed`: the first repository has no short name yet, as in a project with no file, so it gets one here. */
function AddRepository({ path, unnamed, onClose, onDone }: { path: string; unnamed: boolean; onClose: () => void; onDone: (done: ProjectReposResult) => void }) {
  const [draft, setDraft] = useState<AddDraft>(EMPTY_ADD);
  return (
    <PlanDialog
      title="Add repository"
      blurb="A ticket is built in the repository its label names. Nothing changes until you confirm."
      confirm="Add repository"
      request={addBody(path, draft)}
      onClose={onClose}
      onDone={onDone}
    >
      {(plan) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <p className="break-all font-mono text-xs text-muted-foreground sm:col-span-2">{path}</p>
          {ADD_FIELDS.filter(({ home }) => unnamed || !home).map(({ field, label }) => (
            <div key={field} className="grid content-start gap-1.5">
              <Label htmlFor={`add-repository-${field}`}>{label}</Label>
              <Input
                id={`add-repository-${field}`}
                className="font-mono"
                value={draft[field]}
                placeholder={offered(plan)[field]}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            </div>
          ))}
        </div>
      )}
    </PlanDialog>
  );
}

function ProjectName({ project, setting }: { project: string; setting: FileSetting }) {
  return (
    <form
      className="grid gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void setting.save();
      }}
    >
      <Label htmlFor="project-name">Project name</Label>
      <div className="flex gap-2">
        <Input id="project-name" className="max-w-sm" value={setting.shown} aria-describedby="project-name-note" onChange={(event) => setting.type(event.target.value)} />
        <Button type="submit" variant="outline" disabled={!setting.canSave}>
          {setting.pending && <Loader2 className="animate-spin" />}
          Rename
        </Button>
      </div>
      <div id="project-name-note" className={cn("text-xs", setting.error === null ? "text-muted-foreground" : "text-status-bad")}>
        {setting.error === null ? nameHelp(project) : (
          <AnswerLine>
            <CommandNotice error={setting.error} />
          </AnswerLine>
        )}
      </div>
    </form>
  );
}

/** The limit beside how many there are. */
function PullRequestCap({ cap, count, setting }: { cap: number | null; count: PullCap | undefined; setting: FileSetting }) {
  const counted = countFor(cap, count);
  return (
    <form
      className="grid gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void setting.save();
      }}
    >
      <Label htmlFor="project-cap">Most open pull requests</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="project-cap"
          className="w-28 tabular-nums"
          inputMode="numeric"
          placeholder="No limit"
          value={setting.shown}
          aria-invalid={setting.problem !== null}
          aria-describedby="project-cap-note"
          onChange={(event) => setting.type(event.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!setting.canSave}>
          {setting.pending && <Loader2 className="animate-spin" />}
          Save
        </Button>
        {cap !== null &&
          (counted === undefined ? (
            <span className="text-sm text-muted-foreground" data-cap-count>
              Counted at the next backlog read
            </span>
          ) : (
            <Tip content={capParts(counted)}>
              <span className={cn("text-sm tabular-nums", capHolds(counted) ? TONE_TEXT.warn : "text-muted-foreground")} data-cap-count>
                {capCount(counted)}
              </span>
            </Tip>
          ))}
      </div>
      <div id="project-cap-note" className={cn("text-xs", setting.error === null && setting.problem === null ? "text-muted-foreground" : "text-status-bad")}>
        {setting.error !== null ? (
          <AnswerLine>
            <CommandNotice error={setting.error} />
          </AnswerLine>
        ) : (
          (setting.problem ?? CAP_HELP)
        )}
      </div>
    </form>
  );
}

function RepositoryRow({ repo, several, onRemove, onChanged }: { repo: ProjectRepoView; several: boolean; onRemove: () => void; onChanged: () => void }) {
  const state = repoState(repo);
  const [settingUp, setSettingUp] = useState(false);
  const setup = setupOf(repo);
  return (
    <li className="grid gap-3 py-3 first:pt-0 last:pb-0" data-repository={repo.key ?? "only"}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-64 gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-medium break-all">{repo.slug ?? repo.path}</span>
            {several && repo.home && <span className="text-xs text-muted-foreground">first repository</span>}
            {several && repo.label !== null && <span className="rounded border bg-muted/40 px-1 font-mono text-[11px] text-muted-foreground">{repo.label}</span>}
          </span>
          <span className="font-mono text-xs break-all text-muted-foreground">{repo.path}</span>
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <Dot tone={state.tone} />
            {state.url === null ? (
              <span className={cn("font-medium", TONE_TEXT[state.tone])}>{state.word}</span>
            ) : (
              <a href={state.url} target="_blank" rel="noreferrer" className={cn("inline-flex items-center gap-1 font-medium underline underline-offset-2", TONE_TEXT[state.tone])}>
                {state.word}
                <ExternalLink aria-hidden className="size-3" />
              </a>
            )}
            <span className="break-words">{state.detail}</span>
          </span>
        </div>
        <span className="flex shrink-0 gap-2">
          {setup !== null && setup.status === "needs-setup" && (
            <Button type="button" size="sm" variant={settingUp ? "outline" : "default"} aria-expanded={settingUp} onClick={() => setSettingUp(!settingUp)}>
              {settingUp ? "Close" : "Set up"}
            </Button>
          )}
          {several && !repo.home && (
            <Button type="button" size="sm" variant="outline" onClick={onRemove}>
              Remove…
            </Button>
          )}
        </span>
      </div>
      {setup !== null && (settingUp || setup.status === "setup-pending") && (
        <SetupPanel
          setup={setup}
          repo={{ key: repo.key!, slug: repo.slug ?? repo.key! }}
          onSubmitted={() => {
            setSettingUp(false);
            onChanged();
          }}
        />
      )}
    </li>
  );
}

function MissingCheckouts({ work }: { work: MissingWork }) {
  const { agents, making } = work;
  const troubles = troublesOf(work);
  if (agents.length === 0 && troubles.length === 0) return null;
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-sm" data-page-box data-missing-checkouts>
      {agents.length > 0 && (
        <>
          <MissingAgents agents={agents} />
          <div>
            <Button type="button" size="sm" disabled={making !== null || work.disabled} onClick={() => void work.make()}>
              {making !== null && <Loader2 className="animate-spin" />}
              {making === null ? "Create their worktrees" : `Creating ${making}'s…`}
            </Button>
          </div>
        </>
      )}
      <MissingAnswers answers={troubles} />
    </div>
  );
}

/** `phone` draws rows and `sheet` in place of the open fields (#1040); the page holds the sheet, whose save bar makes way for it. */
export function ProjectRepositories({ project, phone, sheet }: { project: string; phone: boolean; sheet: DetailSheetControl }) {
  const { read, refresh } = useProjectRepos(project);
  useOldData(oldDataOf(read));
  // Adding a repository that was a project of its own takes it off the rail.
  const { refresh: refreshProjects } = useProjects();
  const crew = useDashboard(project);
  const view = read.state === "loading" ? null : read.data;
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProjectRepoView | null>(null);
  const changed = () => {
    refresh();
    refreshProjects();
  };
  const several = view !== null && view.repos.length > 1;
  const without = several && crew.read.state !== "loading" && crew.read.data != null ? agentsWithout(crew.read.data.loops, view.repos) : [];
  const count = crew.read.state === "loading" ? undefined : crew.read.data?.frontier?.view?.cap;
  // Here for both widths, so a phone turned on its side keeps what is typed and what is on its way.
  const name = useProjectName(project, view?.name ?? null, changed);
  const cap = useProjectCap(view?.cap ?? null, () => {
    refresh();
    crew.refresh();
  });
  const missing = useMissingWork(view !== null && crew.read.state !== "loading" && crew.read.data != null, without, crew.refresh);
  const wide = (
    <FormSection
      title="Repositories"
      blurb={several ? "One backlog and one crew for all of them. A ticket is built in the one its label names." : "Add another to work both from one backlog, with one crew."}
      icon={FolderGit2}
      help="Each repository keeps its own base branch, gates, prompts and merge rule, and an agent works on one ticket in one of them at a time."
    >
      {read.state === "error" && view === null ? (
        <p className="text-sm text-status-bad">The repositories could not be read: {read.message}</p>
      ) : view === null ? (
        <SkeletonFields count={2} className="grid gap-4" />
      ) : (
        <div className="grid gap-5">
          <ProjectName project={project} setting={name} />
          <PullRequestCap cap={view.cap} count={count} setting={cap} />
          <ul className="divide-y border-t pt-4" aria-label="Repositories">
            {view.repos.map((repo) => (
              <RepositoryRow key={repo.key ?? repo.path} repo={repo} several={several} onRemove={() => setRemoving(repo)} onChanged={refresh} />
            ))}
          </ul>
          {several && <MissingCheckouts work={missing} />}
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => setPicking(true)}>
              <Plus />
              Add repository
            </Button>
          </div>
        </div>
      )}
    </FormSection>
  );
  return (
    <>
      {!phone && wide}
      {/* Its sheet is drawn at any width: turned on its side, a phone keeps an open one. */}
      <RepositoriesPhone
        project={project}
        phone={phone}
        sheet={sheet}
        view={view}
        problem={read.state === "error" ? read.message : null}
        count={count}
        name={name}
        cap={cap}
        missing={missing}
        onAdd={() => setPicking(true)}
        onChanged={changed}
      />
      <AddProjectDialog
        open={picking}
        into={project}
        onOpenChange={setPicking}
        onPicked={(path) => {
          setPicking(false);
          setAdding(path);
        }}
      />
      {adding !== null && (
        <AddRepository
          path={adding}
          unnamed={view?.repos[0]?.key == null}
          onClose={() => setAdding(null)}
          onDone={(done) => {
            setAdding(null);
            changed();
            const added = done.repos.at(-1);
            toast({ tone: "success", title: `Added ${added?.slug ?? "the repository"}`, ...(added === undefined ? {} : { description: `Its tickets carry ${added.label}` }), key: "add-repository" });
          }}
        />
      )}
      {removing?.key != null && (
        <PlanDialog
          title={`Remove ${removing.slug ?? removing.key}`}
          blurb="The repository, its folder and its worktrees stay as they are. It leaves this project's backlog and crew."
          confirm="Remove repository"
          request={{ action: "remove", key: removing.key }}
          onClose={() => setRemoving(null)}
          onDone={() => {
            setRemoving(null);
            changed();
            toast({ tone: "success", title: `Removed ${removing.slug ?? removing.key}`, key: "remove-repository" });
          }}
        />
      )}
    </>
  );
}
