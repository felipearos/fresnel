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
import { useEffect, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { CreateCheckoutResult, ProjectReposRequest, ProjectReposResult, ProjectRepoView, PullCap } from "../contracts";
import { checkoutNotice, type Notice } from "./agents-model";
import { capCount, capHolds, capParts, countFor, typedCap } from "./cap-model";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import { noticeText, type CommandError } from "./command-model";
import { namesOf } from "./crew-model";
import { readAnswer, settleCommand, settleWrite } from "./form-draft-session";
import { FormSection } from "./form-section";
import { lazyDialog } from "./lazy";
import { SkeletonFields } from "./loading";
import { useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { addBody, agentsWithout, EMPTY_ADD, offered, repoState, sentence, type AddDraft, type MissingCheckout } from "./project-repos-model";
import { SetupPanel } from "./setup";
import { Dot, TONE_TEXT } from "./shell-parts";
import { Tip } from "./tip";
import { toast } from "./toast";
import { useDashboard, useProjectRepos, useProjects } from "./use-reads";

const AddProjectDialog = lazyDialog(() => import("./add-project"), "AddProjectDialog");

/** How long after the last edit the plan is made again. */
const PLAN_AFTER_MS = 600;

type Planned = { state: "planning" } | { state: "ready"; plan: ProjectReposResult } | { state: "refused"; error: CommandError };

/**
 * A change shown as what it will do, then made. `request` is planned as it is
 * and sent as it was planned; while a newer one is being planned nothing can
 * be confirmed.
 */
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
  const command = useCommand("/api/repos");
  const { send } = command;
  const [planned, setPlanned] = useState<Planned>({ state: "planning" });
  // The last plan stays under a newer one being made, so the fields keep what they offer.
  const [last, setLast] = useState<ProjectReposResult | null>(null);
  const [making, setMaking] = useState(false);
  const asked = useRef(0);
  const body = JSON.stringify(request);
  useEffect(() => {
    const ask = ++asked.current;
    setPlanned({ state: "planning" });
    const timer = setTimeout(
      () => {
        void send<ProjectReposResult>({ ...(JSON.parse(body) as ProjectReposRequest), dryRun: true }).then((result) => {
          const answer = settleCommand(result);
          if (ask !== asked.current || answer.kind === "cancelled") return;
          if (answer.kind === "refused") return setPlanned({ state: "refused", error: answer.error });
          setLast(answer.value);
          setPlanned({ state: "ready", plan: answer.value });
        });
      },
      ask === 1 ? 0 : PLAN_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [body, send]);

  const make = async () => {
    setMaking(true);
    const answer = settleCommand(await send<ProjectReposResult>(JSON.parse(body)));
    setMaking(false);
    if (answer.kind === "cancelled") return;
    if (answer.kind === "refused") setPlanned({ state: "refused", error: answer.error });
    else onDone(answer.value);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !making && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{blurb}</DialogDescription>
        </DialogHeader>
        {children?.(last)}
        {planned.state === "refused" ? (
          <Alert variant="destructive">
            <AlertTitle>Not possible now</AlertTitle>
            <AlertDescription className="break-words">
              <div>
                <CommandNotice error={planned.error} />
              </div>
            </AlertDescription>
          </Alert>
        ) : planned.state === "planning" ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            Checking what this changes…
          </p>
        ) : (
          <div className="grid gap-3 text-sm" data-plan>
            {planned.plan.steps.length === 0 ? (
              <p className="text-muted-foreground">Nothing is left to do.</p>
            ) : (
              <ol className="list-decimal space-y-1 pl-5">
                {planned.plan.steps.map((step) => (
                  <li key={step} className="break-words">
                    {sentence(step)}
                  </li>
                ))}
              </ol>
            )}
            {planned.plan.notes.length > 0 && (
              <ul className="space-y-1 border-l-2 border-status-warn/50 pl-3 text-xs text-muted-foreground">
                {planned.plan.notes.map((note) => (
                  <li key={note} className="break-words">
                    {sentence(note)}.
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={making} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={planned.state !== "ready" || making} onClick={() => void make()}>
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

/** The project's name, in its own file: saving the first one makes that file. */
function ProjectName({ project, name, onSaved }: { project: string; name: string | null; onSaved: () => void }) {
  const command = useCommand("/api/repos");
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<CommandError | null>(null);
  const shown = typed ?? name ?? project;
  const changed = shown.trim() !== "" && shown.trim() !== (name ?? project);
  return (
    <form
      className="grid gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed) return;
        setError(null);
        void command.send<ProjectReposResult>({ action: "rename", name: shown.trim() }).then((result) => {
          const answer = settleCommand(result);
          if (answer.kind === "cancelled") return;
          if (answer.kind === "refused") return setError(answer.error);
          setTyped(null);
          onSaved();
          toast({ tone: "success", title: `Renamed to ${shown.trim()}`, key: "project-name" });
        });
      }}
    >
      <Label htmlFor="project-name">Project name</Label>
      <div className="flex gap-2">
        <Input id="project-name" className="max-w-sm" value={shown} aria-describedby="project-name-note" onChange={(event) => setTyped(event.target.value)} />
        <Button type="submit" variant="outline" disabled={!changed || command.pending || command.disabled}>
          {command.pending && <Loader2 className="animate-spin" />}
          Rename
        </Button>
      </div>
      <div id="project-name-note" className={cn("text-xs", error === null ? "text-muted-foreground" : "text-status-bad")}>
        {error === null ? `What the dashboard calls it. Its id stays ${project}.` : (
          <AnswerLine>
            <CommandNotice error={error} />
          </AnswerLine>
        )}
      </div>
    </form>
  );
}

/** The most open pull requests the project's loops may have, beside how many there are (#928). */
function PullRequestCap({ cap, count, onSaved }: { cap: number | null; count: PullCap | undefined; onSaved: () => void }) {
  const command = useCommand("/api/repos");
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<CommandError | null>(null);
  const shown = typed ?? (cap === null ? "" : String(cap));
  const next = typedCap(shown);
  const changed = next !== undefined && next !== cap;
  const counted = countFor(cap, count);
  return (
    <form
      className="grid gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed) return;
        setError(null);
        void command.send<ProjectReposResult>({ action: "cap", max: next }).then((result) => {
          const answer = settleCommand(result);
          if (answer.kind === "cancelled") return;
          if (answer.kind === "refused") return setError(answer.error);
          setTyped(null);
          onSaved();
          toast({ tone: "success", title: next === null ? "No limit on open pull requests" : `At most ${next} open pull requests`, key: "project-cap" });
        });
      }}
    >
      <Label htmlFor="project-cap">Most open pull requests</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="project-cap"
          className="w-28 tabular-nums"
          inputMode="numeric"
          placeholder="No limit"
          value={shown}
          aria-invalid={next === undefined}
          aria-describedby="project-cap-note"
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!changed || command.pending || command.disabled}>
          {command.pending && <Loader2 className="animate-spin" />}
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
      <div id="project-cap-note" className={cn("text-xs", error === null && next !== undefined ? "text-muted-foreground" : "text-status-bad")}>
        {error !== null ? (
          <AnswerLine>
            <CommandNotice error={error} />
          </AnswerLine>
        ) : next === undefined ? (
          "A whole number of at least 1, or empty for no limit."
        ) : (
          "At this many, no agent takes a new ticket until one closes. Drafts and people's own do not count."
        )}
      </div>
    </form>
  );
}

function RepositoryRow({ repo, several, onRemove, onChanged }: { repo: ProjectRepoView; several: boolean; onRemove: () => void; onChanged: () => void }) {
  const state = repoState(repo);
  const [settingUp, setSettingUp] = useState(false);
  // The project's page sets its first repository up; only another one's form is here.
  const setup = !repo.home && repo.key !== null && repo.setup !== null && repo.setup.status !== "ready" ? repo.setup : null;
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

/**
 * The agents a repository joined after, and the worktrees they need in it
 * (#927). One at a time: each runs its repository's setup steps.
 */
function MissingCheckouts({ agents, onMade }: { agents: readonly MissingCheckout[]; onMade: () => void }) {
  const command = useCommand("/api/agents/checkout");
  const [making, setMaking] = useState<string | null>(null);
  const [troubles, setTroubles] = useState<Notice[]>([]);
  if (agents.length === 0 && troubles.length === 0) return null;
  const make = async () => {
    const found: Notice[] = [];
    for (const { loop } of agents) {
      setMaking(loop);
      const settled = settleWrite(await command.send<CreateCheckoutResult>({ name: loop }), readAnswer<CreateCheckoutResult>, onMade);
      if (settled === null) break;
      const notice: Notice = settled.ok ? checkoutNotice(settled.answer) : { tone: "bad", title: `${loop}'s worktrees were not made`, detail: noticeText(settled.error) };
      if (notice.tone !== "good") found.push(notice);
    }
    setMaking(null);
    setTroubles(found);
  };
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-sm" data-page-box data-missing-checkouts>
      {agents.length > 0 && (
        <>
          <p className="text-muted-foreground">An agent takes a repository's tickets once it has a worktree there.</p>
          <ul className="space-y-1">
            {agents.map(({ loop, repos }) => (
              <li key={loop}>
                <span className="font-medium">{loop}</span> has none in {namesOf(repos)}
              </li>
            ))}
          </ul>
          <div>
            <Button type="button" size="sm" disabled={making !== null || command.disabled} onClick={() => void make()}>
              {making !== null && <Loader2 className="animate-spin" />}
              {making === null ? "Create their worktrees" : `Creating ${making}'s…`}
            </Button>
          </div>
        </>
      )}
      {troubles.map(({ tone, title, detail }) => (
        <div key={title} className="text-xs">
          <p className={cn("font-medium", TONE_TEXT[tone])}>{title}</p>
          <p className="break-words text-muted-foreground">{detail}</p>
        </div>
      ))}
    </div>
  );
}

export function ProjectRepositories({ project }: { project: string }) {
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
  return (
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
          <ProjectName project={project} name={view.name} onSaved={changed} />
          <PullRequestCap
            cap={view.cap}
            count={crew.read.state === "loading" ? undefined : crew.read.data?.frontier?.view?.cap}
            onSaved={() => {
              refresh();
              crew.refresh();
            }}
          />
          <ul className="divide-y border-t pt-4" aria-label="Repositories">
            {view.repos.map((repo) => (
              <RepositoryRow key={repo.key ?? repo.path} repo={repo} several={several} onRemove={() => setRemoving(repo)} onChanged={refresh} />
            ))}
          </ul>
          {several && <MissingCheckouts agents={without} onMade={crew.refresh} />}
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => setPicking(true)}>
              <Plus />
              Add repository
            </Button>
          </div>
        </div>
      )}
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
    </FormSection>
  );
}
