/**
 * A project's settings (#689), one page per section at
 * `/p/<project>/settings/<section>`, in the order an operator sets a project
 * up: General, Gates, Worktrees, Agents, Connectors, Prompts, then the Danger
 * zone. The Settings sidebar lists them under the project, beside the
 * Factory's own pages (`factory-settings.tsx`), and flags a section with
 * unsent changes. Every section is one route, so the draft below survives
 * moving between them.
 *
 * The config's fields are edited in place: there is no read-only copy beside
 * a form. Project (display name, base branch), Gates (gate commands, required
 * CI checks, files that block startup) and the Worktree setup steps share one
 * draft, and a bar at the foot of the page proposes all of it as one config
 * PR over `POST /api/settings/project` (#691, #692, #694), after a review of
 * what changes. Nothing changes until that PR merges. A problem is shown on
 * the field it is about, in plain words; `settings-form-model.ts` keeps the
 * server's words, which the parity test pins.
 *
 * Run (#690) starts one saved gate in the main checkout over
 * `POST /api/settings/gates/run` and the page polls `GET` for its outcome;
 * Run all runs every saved gate in order as one run, and Stop ends a run in
 * flight. A strip at the top follows the project's settings PRs from open to
 * merged, when the loops still need a restart. Suggestions read off the main
 * checkout (`GET /api/settings/suggestions`) offer gates, check names and
 * setup steps in a click.
 * The Agent worktrees folder (#693) is the registry's, not the config's, so it
 * saves on its own. Clean up worktrees (#696) appears beside the worktree
 * list only when a registration points at a folder that is gone. Prompts
 * (#695) is read only.
 *
 * On the remote page every one of those writes is local-only: the page says
 * so once, at the top, and shows the values as text rather than as a wall of
 * disabled inputs.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  ExternalLink,
  FileText,
  FolderGit2,
  GitPullRequest,
  Loader2,
  Lock,
  Monitor,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

import type {
  CleanUpWorktreesResult,
  GateRunAnswer,
  GateRunStopAnswer,
  GateRunView,
  ProjectSettingsView,
  SettingsSuggestionsView,
  SetWorktreesResult,
  WorktreesFolderCheck,
} from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { Answer, saidOf, type Said } from "./agent-setup";
import { Confirming, RemoveProject, useRemoveProject } from "./agents";
import { ChipInput } from "./chip-input";
import { ClaudeAccounts } from "./claude-accounts";
import { isRemote } from "./api";
import { AnswerLine, CommandNotice, useCommand, useCommandAvailability, type SendOptions } from "./command";
import type { CommandError, CommandPath } from "./command-model";
import { ConnectorsPage } from "./connectors";
import { DangerPhone } from "./danger-phone";
import { useFormDraft } from "./form-draft";
import { readAnswer, settleWrite } from "./form-draft-session";
import { FormSection, SettingsHeading } from "./form-section";
import { ProjectRepositories } from "./project-repos";
import { goToPlace } from "./scroll-to-place";
import { reportSectionChanges } from "./settings-changes";
import { SettingsPrsPhone, useLoopRestart } from "./settings-prs-phone";
import { ChangeLines, FieldError, SentText, TooLongNote, type Sent } from "./settings-save-parts";
import { SettingsReviewSheet, SettingsSaveBar } from "./settings-save-phone";
import { projectSection, type ProjectSectionId } from "./settings-sections";
import { RepositoryChooser, SECTION_VIA, SettingsTopLine, type Repositories, type Via } from "./settings-top-line";
import {
  formatGateElapsed,
  gateRunAllSummary,
  gateRunningSince,
  GATE_RUN_POLL_MS,
  gateRunAvailability,
  gateRunFailed,
  gateRunResult,
  gateWaitingFor,
  keepPolling,
  type GateRunResult,
} from "./gate-run-model";
import { AboutCheckout, GeneralPhone } from "./general-phone";
import { aboutFields } from "./general-phone-model";
import { HelpTip } from "./help-tip";
import { usePhone } from "./hooks/use-mobile";
import { InAppLink } from "./in-app-link";
import { Loading, SkeletonFields } from "./loading";
import { NoticeWords, useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import type { Read } from "./query-reads";
import { gateRunUrl, ofRepo, worktreesCheckUrl } from "./reads";
import {
  fieldProblems,
  gateVar,
  gateRowState,
  gatesFormList,
  kebabName,
  SETUP_DEFAULT_SECONDS,
  settingsChangeRows,
  settingsDraftFromView,
  settingsFields,
  relayedEditTooLarge,
  settingsEditFromDraft,
  settingsEditProblems,
  settingsChangeTotal,
  settingsSectionChanges,
  setupBudget,
  stepRowState,
  worktreesFolderProblems,
  worktreesSaveNotice,
  type FieldProblem,
  type ProblemField,
  type ProjectSaveNotice,
  type RowState,
  type SettingsDraft,
  type SetupForm,
} from "./settings-form-model";
import { promptsModel, type PromptBody } from "./prompts-model";
import { LOCAL_ONLY } from "./remote-model";
import { settingsModel, type SettingsField, type SettingsModel } from "./settings-model";
import {
  blockingFileOffers,
  copyConflicts,
  gateOffers,
  listOffers,
  runningLoops,
  settingsPrStrip,
  setupPresets,
  type SettingsPrItem,
} from "./settings-suggestions-model";
import { Absent, Dot, TONE_TEXT } from "./shell-parts";
import { useProjectPrompts, useProjectSettings, useSettingsSuggestions, useTimeFormat } from "./use-reads";
import { useAnySheetOpen, useDetailSheet } from "./use-detail-sheet";
import { cleanUpArrival, cleanUpCandidates, cleanUpConfirmLabel, cleanUpLink, cleanUpOutcome, cleanUpWhy, nextToLookIn, type CleanUpOutcome } from "./worktree-cleanup-model";
import { Tip } from "./tip";

/** The chip that says where a section's changes go: a PR to the project's config, or this machine. */
function ProjectScope({ project, repo, via }: { project: string; repo?: string; via: Via }) {
  const Icon = via === "pr" ? GitPullRequest : via === "machine" ? Monitor : FileText;
  const text = via === "pr" ? `${repo ?? project} · changes open a PR to .ralph` : via === "machine" ? `${project} · saved on this machine` : `${project} · read only`;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs whitespace-nowrap",
        via === "pr" ? "border-status-good/40 text-status-good" : "text-muted-foreground",
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {text}
    </span>
  );
}

/** A command about one of the project's other repositories; absent, the first (#928). */
const ofCommand = (repo: string | undefined): SendOptions => (repo === undefined ? {} : { params: { repo } });

/**
 * The Clean up panel's id. Not the address's hash: the router scrolls to an
 * element whose id is the hash, and would put it under the sticky header.
 */
const CLEAN_UP_PLACE = "clean-up-worktrees";

/** When the page was opened by a link to the Clean up panel; null for any other, and once that is settled. */
interface CleanUpLinkArrival {
  at: number | null;
  /** The entry it was for; null for any, also once no repository has that one. */
  path: string | null;
  /** The other repositories looked in so far. */
  looked: Set<string>;
}

/**
 * Brings the Clean up panel into view for a page opened by a link to it: once,
 * and never after a later read. When this repository has nothing to clean up it
 * looks in the project's others, and ends on the first one if none has.
 */
function useCleanUpArrival({
  arrival,
  section,
  read,
  repo,
  repos: kept,
  lookIn,
}: {
  arrival: CleanUpLinkArrival;
  section: ProjectSectionId;
  read: Read<ProjectSettingsView>;
  repo?: string;
  /** From the last good read: one repository that cannot be read must not end the search. */
  repos: Repositories;
  /** Shows another repository; null where the page keeps to this one. */
  lookIn: ((repo: string | undefined) => void) | null;
}): void {
  const view = read.state === "loading" ? null : read.data;
  const readAt = read.state === "loading" ? null : (read.at?.getTime() ?? null);
  const failed = read.state === "error";
  const repos = (read.state === "loading" ? undefined : read.data?.repos) ?? kept;
  useEffect(() => {
    if (arrival.at === null) return;
    if (section !== "worktrees") {
      arrival.at = null;
      // Left in the middle of the search: nobody chose this repository.
      if (repo !== undefined) lookIn?.(undefined);
      return;
    }
    const listed = cleanUpCandidates(view);
    const wanted = arrival.path === null ? listed : listed.filter(({ path }) => path === arrival.path);
    const next = cleanUpArrival({ candidates: wanted.length, readAt, arrivedAt: arrival.at, failed });
    if (next === "wait") return;
    // A frame later: a cached answer is drawn once and then dropped for a
    // skeleton, and the panel would go from under the page.
    const frame = requestAnimationFrame(() => {
      const other = next === "stay" && lookIn !== null ? nextToLookIn(repos, arrival.looked) : null;
      if (other !== null) {
        arrival.looked.add(other);
        lookIn?.(other);
        return;
      }
      if (next === "stay" && arrival.path !== null && repo !== undefined && lookIn !== null) {
        // The entry is gone everywhere: the first repository's others will do, if it has any.
        arrival.path = null;
        lookIn(undefined);
        return;
      }
      arrival.at = null;
      if (next === "go" || (arrival.path !== null && listed.length > 0)) goToPlace(CLEAN_UP_PLACE);
      else if (repo !== undefined) lookIn?.(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [arrival, section, view, readAt, failed, repos, repo, lookIn]);
}

/** The project's settings. Another repository's are another form: nothing typed for one may be sent to the other (#928). */
export function ProjectSettings({ project, section }: { project: string; section: ProjectSectionId }) {
  const [repo, setRepo] = useState<string | undefined>(undefined);
  // Kept from the last read, so the choice stays while another repository's settings load, and when they cannot be read.
  const [repos, setRepos] = useState<Repositories>([]);
  const router = useRouter();
  // Here, over the form that another repository mounts anew: choosing one is no arrival.
  const [arrival] = useState<CleanUpLinkArrival>(() => {
    const link = cleanUpLink(router.history.location.hash);
    return { at: link === null ? null : Date.now(), path: link?.path ?? null, looked: new Set() };
  });
  const chooseRepo = (next: string | undefined) => {
    arrival.at = null;
    setRepo(next);
  };
  return <RepositorySettings key={repo ?? ""} project={project} section={section} repo={repo} onRepo={chooseRepo} repos={repos} onRepos={setRepos} arrival={arrival} lookIn={setRepo} />;
}

function RepositorySettings({
  project,
  section,
  repo,
  onRepo,
  repos,
  onRepos,
  arrival,
  lookIn,
}: {
  project: string;
  section: ProjectSectionId;
  repo?: string;
  onRepo: (repo: string | undefined) => void;
  repos: Repositories;
  onRepos: (repos: Repositories) => void;
  arrival: CleanUpLinkArrival;
  /** `onRepo` for the arrival itself, which goes on over it. */
  lookIn: (repo: string | undefined) => void;
}) {
  const tf = useTimeFormat();
  const settings = useProjectSettings(project, repo);
  const read = settings.read;
  useOldData(oldDataOf(read));
  const view = read.state === "loading" ? null : read.data;
  useEffect(() => {
    if (view !== null) onRepos(view.repos ?? []);
  }, [view, onRepos]);
  const proposing = useCommand("/api/settings/project");
  const proposal = { ...proposing, send: (body: unknown) => proposing.send(body, ofCommand(repo)) };
  // Every config edit is one route, so its lock is the whole draft's. It is
  // relayed (9B): the remote page proposes the same PR through the machine,
  // and is read only only while the machine is not there to take it.
  const readOnly = proposing.disabled;
  // The worktrees folder never relays: locked as local-only, this is the remote page.
  const remote = useCommandAvailability("/api/settings/worktrees").why === LOCAL_ONLY;
  const gateRun = useGateRun(project, repo);
  const suggestionsRead = useSettingsSuggestions(project, repo).read;
  const suggestions = suggestionsRead.state === "loading" ? null : suggestionsRead.data;
  const [dismissedPrs, dismissPr] = useDismissedPrs(project);

  // The form draft session (#332) seeds the draft from the first read and
  // carries it onto each later one per key, so a poll landing mid-edit never
  // wipes what was typed; a landed proposal takes the sent keys back to the view.
  const { state, session } = useFormDraft(settingsFields, read, proposal, settings.reload);
  const draft = state.draft;
  const change: ChangeDraft = useCallback(
    (update) => {
      const current = session.snapshot().draft;
      if (current !== null) session.edit(update(current));
    },
    [session],
  );
  // A proposal's answer, kept until the operator dismisses it rather than cleared by the next keystroke.
  const sent: Sent | null =
    state.outcome === null
      ? null
      : state.outcome.kind === "refused"
        ? { kind: "refused", error: state.outcome.error }
        : { kind: "done", notice: state.outcome.notice };
  const [reviewing, setReviewing] = useState(false);
  const reviewSheet = useDetailSheet("settings-review");
  const prsSheet = useDetailSheet("settings-prs");
  const fieldSheet = useDetailSheet("settings-field");
  const repositorySheet = useDetailSheet("settings-repository");
  // The save bar makes way for any sheet: these, and the header's.
  const sheetOpen = useAnySheetOpen();

  const editable = view !== null && view.config !== null && draft !== null;
  const edit = editable ? settingsEditFromDraft(draft, view) : null;
  // Another repository is another form: not over something typed, and the remote page has no way back from it.
  useCleanUpArrival({ arrival, section, read, repo, repos, lookIn: remote || edit !== null ? null : lookIn });
  const messages = editable ? settingsEditProblems(draft, view) : [];
  const problems = editable ? fieldProblems(messages, draft) : [];
  const rows = view === null ? [] : settingsChangeRows(edit, view);
  // The relay stores a body of at most 4 KiB: past it, say so here rather than meet a bare 413.
  const tooLong = remote && relayedEditTooLarge(edit);
  const sections = settingsSectionChanges(rows);
  const model = view === null ? null : settingsModel(view, tf.stamp);
  const prunable = cleanUpCandidates(view).length;
  const strip = settingsPrStrip(view?.settingsPrs, dismissedPrs);
  const phone = usePhone();
  // Here rather than in the phone's sheet, whose content goes when it closes: a restart and its answers outlive that.
  const phoneRestart = useLoopRestart(project, settings.reload);

  const discard = () => session.reset();

  const propose = async () => {
    await session.save();
    setReviewing(false);
  };
  const proposeFromSheet = async () => {
    await session.save();
    // Whatever the answer: the bar shows it, and the sheet lies over the bar.
    reviewSheet.close();
  };

  // The sidebar flags the sections the unsent draft touches; cleared when the page goes.
  useEffect(() => {
    reportSectionChanges({ general: sections.project, gates: sections.gates, worktrees: sections.worktrees });
  }, [sections.project, sections.gates, sections.worktrees]);
  useEffect(() => () => reportSectionChanges({}), []);
  const page = projectSection(section);
  // Gates, General and Worktrees edit the config draft; the other sections save on their own.
  const draftSection = section === "general" || section === "gates" || section === "worktrees";
  const chooser = (draftSection || section === "prompts") && !remote ? { repos, repo, held: edit !== null || proposing.pending, onRepo } : null;

  return (
    <section className="max-w-4xl space-y-8 max-md:space-y-3" aria-label={`Project settings: ${page.title}`}>
      <SettingsHeading
        title={page.title}
        blurb={page.blurb}
        scope={phone ? undefined : <ProjectScope project={project} repo={draftSection ? view?.repo : undefined} via={SECTION_VIA[section]} />}
      />
      {phone ? (
        <SettingsTopLine via={draftSection && readOnly ? "read" : SECTION_VIA[section]} chooser={chooser} />
      ) : (
        chooser !== null && <RepositoryChooser {...chooser} />
      )}
      {remote && phone && <RemoteLine why={readOnly ? (proposing.why ?? NOT_TAKING) : null} />}
      {remote && !phone && (
        <Alert className="bg-transparent">
          <Monitor className={TONE_TEXT.info} />
          {readOnly ? (
            <>
              <AlertTitle>Read only here</AlertTitle>
              <AlertDescription>
                {proposing.why ?? NOT_TAKING} Config changes go to the machine as a PR once it is back; this page shows
                what the loops read.
              </AlertDescription>
            </>
          ) : (
            <>
              <AlertTitle>Remote</AlertTitle>
              <AlertDescription>Config changes go to the machine as a PR. Run, the worktrees folder and cleanup are local only.</AlertDescription>
            </>
          )}
        </Alert>
      )}
      {draftSection && (
        <SettingsPrsPhone
          project={project}
          phone={phone}
          sheet={prsSheet}
          items={view === null ? null : strip}
          loops={runningLoops(view)}
          restart={phoneRestart}
          onDismiss={readOnly ? null : dismissPr}
        />
      )}
      {draftSection && !phone && <SettingsPrStrip project={project} items={strip} loops={runningLoops(view)} elsewhere={phoneRestart.busy} reload={settings.reload} onDismiss={readOnly ? null : dismissPr} />}
      <div className="min-w-0 space-y-8 pb-4">
        {/* The section's heading is the page's own and draws at once; only its fields wait on the read. */}
        {draftSection &&
          (read.state === "error" && read.data === null ? (
            <Alert variant="destructive" className="bg-transparent">
              <CircleAlert />
              <AlertTitle>The settings could not be read</AlertTitle>
              <AlertDescription>
                <p className="whitespace-pre-wrap">{read.message}</p>
              </AlertDescription>
            </Alert>
          ) : section === "general" ? (
            <>
              <GeneralPhone
                phone={phone}
                sheet={fieldSheet}
                view={view}
                model={model}
                draft={draft}
                changed={rows.map((row) => row.key)}
                problems={problems}
                readOnly={readOnly}
                change={change}
              />
              {!phone && (
                <FormSection title="Project" blurb="Loops branch from the base branch and open their PRs against it. The display name titles the intake page." icon={SlidersHorizontal}>
                  {view === null || model === null ? (
                    <SkeletonFields count={2} className="grid gap-4 sm:grid-cols-2" />
                  ) : (
                    <ProjectBand view={view} model={model} draft={draft} change={change} problems={problems} readOnly={readOnly} />
                  )}
                </FormSection>
              )}
            </>
          ) : section === "gates" ? (
            <FormSection
              title="Gate commands"
              blurb={gateRunFailed(gateRun.run) ? "The last run failed: see the gate below." : "Run tries a saved gate in the main checkout."}
              icon={ShieldCheck}
              help={
                <>
                  Each gate is a one-line command the harness exports as <span className="font-mono">$RALPH_GATE_&lt;NAME&gt;</span> and a loop runs
                  before it hands work off. Run tries a saved gate in the main checkout.
                </>
              }
            >
              {/* A draft not seeded yet (the render before the session takes the read) is the read still landing, not a broken config. */}
              {view === null || (view.config !== null && draft === null) ? (
                <SkeletonFields count={3} className="grid gap-4" />
              ) : view.config === null || draft === null ? (
                <p className="text-sm text-muted-foreground">The config has problems (see General), so there are no gates to show. Fix it on the base branch.</p>
              ) : (
                <GatesBand
                  repo={repo}
                  view={view}
                  draft={draft}
                  change={change}
                  problems={problems}
                  readOnly={readOnly}
                  gateRun={gateRun}
                  suggestions={suggestions}
                />
              )}
            </FormSection>
          ) : (
            <FormSection
              title="Setup"
              blurb={prunable > 0 ? `${prunable} worktree(s) can be cleaned up.` : "The folder agents work in, and the steps a new worktree runs."}
              icon={FolderGit2}
            >
              {view === null || model === null ? (
                <SkeletonFields count={2} className="grid gap-4" />
              ) : (
                <WorktreesBand
                  project={project}
                  repo={repo}
                  view={view}
                  model={model}
                  draft={draft}
                  change={change}
                  problems={problems}
                  readOnly={readOnly}
                  reload={settings.reload}
                  suggestions={suggestions}
                />
              )}
            </FormSection>
          ))}
        {section === "general" && !remote && <ProjectRepositories key={project} project={project} phone={phone} sheet={repositorySheet} />}
        {section === "general" && phone && (view !== null || read.state === "loading") && <AboutCheckout project={project} model={model} />}
        {section === "agents" && <ClaudeAccounts project={project} show="agents" />}
        {section === "connectors" && <ConnectorsPage />}
        {section === "prompts" && (
          <FormSection title="Prompt fragments" blurb="From the project's .ralph folder, and the prompt they render to." icon={FileText}>
            <Prompts project={project} repo={repo} />
          </FormSection>
        )}
        {section === "danger" &&
          (remote ? (
            <p className="text-sm text-muted-foreground">Removing a project is local only.</p>
          ) : (
            <DangerZone key={project} project={project} phone={phone} />
          ))}
        {!readOnly && phone && !sheetOpen && (
          <SettingsSaveBar
            project={project}
            section={section}
            sheet={reviewSheet}
            edit={edit !== null}
            count={settingsChangeTotal(rows)}
            problems={problems}
            tooLong={tooLong}
            sent={sent}
            onDismiss={() => session.dismiss()}
          />
        )}
        {!readOnly && !phone && (
          <PendingBar
            edit={edit !== null}
            count={settingsChangeTotal(rows)}
            labels={rows.map((row) => row.label)}
            problems={problems.length}
            tooLong={tooLong}
            loose={problems.filter((problem) => problem.field.kind === "other")}
            sent={sent}
            onDismiss={() => session.dismiss()}
            onDiscard={discard}
            onReview={() => setReviewing(true)}
          />
        )}
      </div>
      {view !== null && (
        <ReviewDialog
          open={reviewing}
          onOpenChange={setReviewing}
          view={view}
          rows={rows}
          pending={proposing.pending}
          queued={proposing.queued}
          onConfirm={() => void propose()}
        />
      )}
      {/* At any width, so a phone turned on its side keeps an open one. */}
      <SettingsReviewSheet
        sheet={reviewSheet}
        rows={view === null ? null : rows}
        count={settingsChangeTotal(rows)}
        base={view?.config?.baseBranch ?? "the base branch"}
        pending={proposing.pending}
        blocked={problems.length > 0 || tooLong}
        queued={proposing.queued}
        onDiscard={discard}
        onConfirm={() => void proposeFromSheet()}
      />
    </section>
  );
}

const NOT_TAKING = "The machine is not taking commands.";

/** The remote page's notice on a phone: one line, and a tap shows the rest. `why` is null while config changes can be proposed. */
function RemoteLine({ why }: { why: string | null }) {
  return (
    // 44px and not the 32 of the notices under the header: it stands among the page's own controls.
    <div role="status" data-remote-line className="flex rounded-md border px-3 text-xs [&>button]:min-h-11">
      <NoticeWords>
        <Monitor aria-hidden className={cn("mr-2 inline size-3.5", TONE_TEXT.info)} />
        {why === null ? (
          "Run, the worktrees folder and cleanup are local only. Config changes go to the machine as a PR."
        ) : (
          <>
            Read only here: {why} Config changes go to the machine as a PR once it is back; this page shows what the loops read.
          </>
        )}
      </NoticeWords>
    </div>
  );
}

/** Holds the removal for both widths: a phone turned on its side in the middle of a send must not offer a second one. */
function DangerZone({ project, phone }: { project: string; phone: boolean }) {
  const removal = useRemoveProject(project);
  return (
    <>
      <DangerPhone project={project} phone={phone} removal={removal} />
      {!phone && (
        <FormSection title="Remove project" blurb="The repository and its worktrees stay on disk." icon={TriangleAlert} tone="danger">
          <RemoveProject project={project} removal={removal} />
        </FormSection>
      )}
    </>
  );
}

/* ------------------------------------------------------- the PR strip */

const dismissedKey = (project: string): string => `ralph.settings.dismissedPrs.${project}`;

/**
 * The merged settings PRs the operator said the loops were restarted for,
 * kept in this browser only: a convenience, so a failed read is no dismissal
 * rather than an error, and the strip shows the PR again.
 */
function useDismissedPrs(project: string): [string[], (url: string) => void] {
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(dismissedKey(project)) ?? "[]");
      return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string") : [];
    } catch {
      return [];
    }
  });
  const dismiss = useCallback(
    (url: string) =>
      setDismissed((current) => {
        // The newest few are plenty: a merged PR leaves the strip after a day anyway.
        const next = [url, ...current.filter((entry) => entry !== url)].slice(0, 50);
        try {
          window.localStorage.setItem(dismissedKey(project), JSON.stringify(next));
        } catch {
          // Private window or blocked storage: dismissed for this visit only.
        }
        return next;
      }),
    [project],
  );
  return [dismissed, dismiss];
}

/**
 * The project's settings PRs, from proposed to applied: an open PR's change
 * waits for its merge, and a merged one's for the loops to restart, which only
 * the operator can say is done. Nothing when there is neither.
 */
function SettingsPrStrip({
  project,
  items,
  loops,
  elsewhere,
  reload,
  onDismiss,
}: {
  project: string;
  items: SettingsPrItem[];
  loops: string[];
  /** The loop a restart begun in the phone's sheet is at, before the phone was turned: no second run beside it. */
  elsewhere: string | null;
  /** Re-reads the settings, whose running loops a restart changes. */
  reload: () => void;
  onDismiss: ((url: string) => void) | null;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="space-y-2" aria-label="Settings PRs">
      {items.map((item) => (
        <li
          key={item.url}
          className={cn(
            "space-y-2 rounded-md border px-3 py-2 text-sm",
            item.stage === "open" ? "border-status-info/40" : "border-status-warn/50 bg-status-warn/5",
          )}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <GitPullRequest className={cn("size-4 shrink-0", item.stage === "open" ? TONE_TEXT.info : TONE_TEXT.warn)} aria-hidden />
            <span className="min-w-0 flex-1">
              <a className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline" href={item.url} target="_blank" rel="noreferrer">
                #{item.number} {item.title}
                <ExternalLink className="size-3" aria-hidden />
              </a>
              <span className="block text-xs text-muted-foreground">
                {item.stage === "open"
                  ? "Open: the change applies once it is merged and the loops are restarted."
                  : "Merged: the loops still run the config they started with until they are restarted."}
              </span>
            </span>
            {item.stage === "merged" && onDismiss !== null && (
              <Button size="sm" variant="ghost" onClick={() => onDismiss(item.url)}>
                <Check />
                Done
              </Button>
            )}
          </div>
          {item.stage === "merged" && <RestartLoops project={project} loops={loops} elsewhere={elsewhere} reload={reload} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * Restart the project's running loops onto the merged config, through the
 * loop page's own restart command (`POST /api/restart`), one loop at a time,
 * after a confirm that names them. Where that command is not offered, the
 * agents page, which restarts each loop, is a link away.
 */
function RestartLoops({ project, loops, elsewhere, reload }: { project: string; loops: string[]; elsewhere: string | null; reload: () => void }) {
  const { disabled, busy: own, lines, run } = useLoopRestart(project, reload);
  const busy = own ?? elsewhere;
  const [armed, setArmed] = useState(false);

  if (disabled) {
    return (
      <Button size="sm" variant="outline" asChild>
        <InAppLink href={`/p/${encodeURIComponent(project)}/`}>
          <RotateCcw />
          Restart from Agents
        </InAppLink>
      </Button>
    );
  }
  if (loops.length === 0 && lines.length === 0) {
    return <p className="text-xs text-muted-foreground">No loop is running: each reads the new config when it next starts.</p>;
  }

  return (
    <div className="space-y-1.5 sm:pl-7">
      {!armed ? (
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setArmed(true)}>
          {busy !== null ? <Loader2 className="animate-spin" /> : <RotateCcw />}
          {busy !== null ? `Restarting ${busy}…` : loops.length === 1 ? `Restart ${loops[0]}…` : `Restart ${loops.length} loops…`}
        </Button>
      ) : (
        <div className="space-y-1.5 rounded-md border px-3 py-2">
          <p className="text-xs">
            Restart {loops.join(", ")}? Each stops at its next iteration boundary and starts again on the merged config.
          </p>
          <span className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                setArmed(false);
                void run(loops);
              }}
            >
              <RotateCcw />
              Confirm restart
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setArmed(false)}>
              Cancel
            </Button>
          </span>
        </div>
      )}
      {lines.length > 0 && (
        <ul className="space-y-0.5 text-xs" aria-label="Restart results">
          {lines.map((line) => (
            <li key={line.loop} className={TONE_TEXT[line.tone]}>
              {line.loop}: {line.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------- shared pieces */

/** The plain words of the problems on the fields `match` picks. */
const problemsFor = (problems: FieldProblem[], match: (field: ProblemField) => boolean): string[] =>
  problems.filter((problem) => match(problem.field)).map((problem) => problem.text);

/**
 * A field's name, with its help and badges beside the label rather than in
 * it, so the input's accessible name is the name alone. Without a field to
 * name (`htmlFor` null: the value shows as text) it is no label at all.
 */
function FieldLabel({ htmlFor, aside, children }: { htmlFor: string | null; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      {htmlFor === null ? <span className="text-xs font-semibold">{children}</span> : <Label htmlFor={htmlFor}>{children}</Label>}
      {aside}
    </div>
  );
}

/** The id for an input's `aria-describedby`: none while `FieldError` draws nothing, so it never dangles. */
const drawnErrorId = (id: string, problems: string[]): string | undefined => (problems.length > 0 ? id : undefined);

const ROW_TINT: Record<RowState, string> = {
  same: "",
  changed: "border-status-warn/50 bg-status-warn/[0.04]",
  new: "border-status-info/50 bg-status-info/[0.04]",
};

function RowBadge({ state }: { state: RowState }) {
  if (state === "same") return null;
  return (
    <span className={cn("text-xs font-semibold", state === "new" ? TONE_TEXT.info : TONE_TEXT.warn)}>
      {state === "new" ? "New" : "Edited"}
    </span>
  );
}

function Fields({ fields }: { fields: SettingsField[] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
      {fields.map((field) => (
        <div key={field.label} className="contents">
          <dt className="text-muted-foreground">{field.label}</dt>
          <dd className={cn("min-w-0 break-all", field.mono && "font-mono text-xs leading-5")}>{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Applies an edit to the shared draft, once there is one to edit. */
type ChangeDraft = (update: (draft: SettingsDraft) => SettingsDraft) => void;

/* ------------------------------------------------------------ Project */

function ProjectBand({
  view,
  model,
  draft,
  change,
  problems,
  readOnly,
}: {
  view: ProjectSettingsView;
  model: SettingsModel;
  draft: SettingsDraft | null;
  change: ChangeDraft;
  problems: FieldProblem[];
  readOnly: boolean;
}) {
  // Repository and owner come from the config but are not edited here; the
  // checkout's own facts are the registry's, shown whatever the config's state.
  const facts = aboutFields(model);
  const nameProblems = problemsFor(problems, (field) => field.kind === "displayName");
  const branchProblems = problemsFor(problems, (field) => field.kind === "baseBranch");
  return (
    <div className="space-y-4">
      {model.fields === null && (
        <Alert className="bg-transparent">
          <TriangleAlert className={TONE_TEXT.warn} />
          <AlertTitle>The project config has problems</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-4">
              {model.problems.map((problem, index) => (
                <li key={`${index}:${problem}`} className="whitespace-pre-wrap">
                  {problem}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {view.config !== null && draft !== null && (
        <div data-draft-fields className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor={readOnly ? null : "settings-display-name"}>Display name</FieldLabel>
            {readOnly ? (
              <p className="text-sm">{view.config.displayName ?? view.project}</p>
            ) : (
              <Input
                id="settings-display-name"
                value={draft.project.displayName}
                placeholder={view.project}
                aria-invalid={nameProblems.length > 0}
                aria-describedby={drawnErrorId("settings-display-name-error", nameProblems)}
                onChange={(event) => change((current) => ({ ...current, project: { ...current.project, displayName: event.target.value } }))}
              />
            )}
            <FieldError id="settings-display-name-error" problems={nameProblems} />
          </div>
          <div className="space-y-1.5">
            <FieldLabel
              htmlFor={readOnly ? null : "settings-base-branch"}
              aside={<HelpTip label="About the base branch">Loops branch from it and open their PRs against it. A new one must already exist on origin.</HelpTip>}
            >
              Base branch
            </FieldLabel>
            {readOnly ? (
              <p className="font-mono text-sm">{view.config.baseBranch}</p>
            ) : (
              <Input
                id="settings-base-branch"
                className="font-mono"
                value={draft.project.baseBranch}
                aria-invalid={branchProblems.length > 0}
                aria-describedby={drawnErrorId("settings-base-branch-error", branchProblems)}
                onChange={(event) => change((current) => ({ ...current, project: { ...current.project, baseBranch: event.target.value } }))}
              />
            )}
            <FieldError id="settings-base-branch-error" problems={branchProblems} />
          </div>
        </div>
      )}
      <Fields fields={facts} />
    </div>
  );
}

/* -------------------------------------------------------------- Gates */

/**
 * The project's latest run, read once on open (a run started earlier or from
 * another tab shows) and again every couple of seconds while it is in flight.
 * Never on the remote page: the route is local-only there and answers 403.
 */
function useGateRun(project: string, repo?: string) {
  const [run, setRun] = useState<GateRunView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const remote = isRemote();

  const read = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await fetch(gateRunUrl(project) + ofRepo(repo), { signal, cache: "no-store" });
        if (!response.ok) {
          setProblem(`The last run could not be read (HTTP ${response.status})`);
          return;
        }
        const body = (await response.json()) as Partial<GateRunAnswer> | null;
        setRun(body?.run ?? null);
        setProblem(null);
      } catch (error) {
        // An unmount aborts the read; that is not a problem worth showing.
        if (signal.aborted) return;
        setProblem(`The last run could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [project, repo],
  );

  useEffect(() => {
    if (remote) return;
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [remote, read]);

  const polling = !remote && keepPolling(run);
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    const timer = setInterval(() => void read(controller.signal), GATE_RUN_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [polling, read]);

  // A read outside the poll, for a refusal: the run that caused it is one this
  // page has not seen yet (another tab started it), and reading it starts the poll.
  const refresh = useCallback(() => {
    if (remote) return;
    void read(new AbortController().signal);
  }, [remote, read]);

  return { run, setRun, problem, refresh };
}

type GateRun = ReturnType<typeof useGateRun>;

/** The wall clock, ticking once a second while `on`: a running gate's timer. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/**
 * A gate run or stop answer: an object carrying `run`, the run as it stands or
 * null (no run in flight, a stop's ordinary answer). An answer with no `run` is no answer.
 */
const readGateRun = <T extends { run: GateRunView | null }>(value: unknown): T | null => {
  const answer = readAnswer<Partial<T>>(value);
  if (answer === null || !("run" in answer)) return null;
  // `typeof null` is "object" too: a null run is a readable answer.
  return typeof answer.run === "object" ? (answer as T) : null;
};

function GatesBand({
  repo,
  view,
  draft,
  change,
  problems,
  readOnly,
  gateRun,
  suggestions,
}: {
  repo?: string;
  view: ProjectSettingsView;
  draft: SettingsDraft;
  change: ChangeDraft;
  problems: FieldProblem[];
  readOnly: boolean;
  gateRun: GateRun;
  suggestions: SettingsSuggestionsView | null;
}) {
  const tf = useTimeFormat();
  const seed = settingsDraftFromView(view).gates.gates;
  const gates = draft.gates.gates;
  const { run, setRun, problem, refresh } = gateRun;
  const running = useCommand("/api/settings/gates/run");
  const stopping = useCommand("/api/settings/gates/stop");
  const [refusal, setRefusal] = useState<CommandError | null>(null);
  const offered = gateRunAvailability(run, running);
  const now = useNow(keepPolling(run));
  const canRun = !running.disabled;
  const inFlight = run !== null && run.state === "running";
  const summary = gateRunAllSummary(run);
  const offers = readOnly ? [] : gateOffers(suggestions, gates);

  const start = async (body: { gate: string } | { all: true }) => {
    setRefusal(null);
    const result = await running.send<unknown>(body, ofCommand(repo));
    // Refreshed whatever the answer: a refused start may be another tab's run, which must still be seen.
    const settled = settleWrite(result, readGateRun<GateRunAnswer>, refresh);
    if (settled === null) return;
    if (!settled.ok) {
      setRefusal(settled.error);
      return;
    }
    // The answer is the run as it started; the poll takes it from there.
    if (settled.answer.run !== null) setRun(settled.answer.run);
  };

  const stop = async () => {
    setRefusal(null);
    const result = await stopping.send<unknown>({}, ofCommand(repo));
    // Refreshed whatever the answer: a refused or cancelled stop may still have landed.
    const settled = settleWrite(result, readGateRun<GateRunStopAnswer>, refresh);
    if (settled === null) return;
    if (!settled.ok) {
      setRefusal(settled.error);
      return;
    }
    // The run settles once its group is gone; the poll reads that.
    if (settled.answer.run !== null) setRun(settled.answer.run);
  };

  const setGates = (next: SettingsDraft["gates"]["gates"]) => change((current) => ({ ...current, gates: { ...current.gates, gates: next } }));
  const setList = (key: "requiredChecks" | "refuseFiles", values: string[]) =>
    change((current) => ({ ...current, gates: { ...current.gates, [key]: values.join("\n") } }));

  return (
    <div data-draft-fields className="space-y-5">
      <div className="space-y-2">
        {canRun && seed.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={offered.disabled} onClick={() => void start({ all: true })}>
              <Play />
              Run all
            </Button>
            {inFlight && (
              <Button size="sm" variant="outline" disabled={stopping.pending} onClick={() => void stop()}>
                <Square />
                Stop
              </Button>
            )}
            {summary !== null && <span className="text-xs text-muted-foreground">{summary}</span>}
          </div>
        )}
        {seed.length > 0 && <LocalMarker route="/api/settings/gates/run">Run is local only</LocalMarker>}
        {gates.length === 0 ? (
          <div className="rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground">
            No gates yet. A loop with no gates hands work off without checking anything locally.
          </div>
        ) : (
          gates.map((gate, index) => {
            const state = gateRowState(gate, seed);
            // A run is of the saved command: a row that is new or edited has none to show yet.
            const result = state === "new" ? null : gateRunResult(run, gate.name, tf.stamp);
            const waiting = gateWaitingFor(run, gate.name);
            const nameProblems = problemsFor(problems, (field) => field.kind === "gate" && field.index === index && field.part === "name");
            const commandProblems = problemsFor(problems, (field) => field.kind === "gate" && field.index === index && field.part === "command");
            return (
              // By position: a row has no identity of its own while its name is being typed.
              <div key={index} className={cn("space-y-2 rounded-md border p-2.5", ROW_TINT[state])}>
                <div className="grid gap-2 sm:grid-cols-[11rem_1fr_auto] sm:items-start">
                  <div className="min-w-0">
                    {readOnly ? (
                      <p className="text-sm">{gate.name}</p>
                    ) : (
                      <Input
                        aria-label={`Gate ${index + 1} name`}
                        className="font-mono"
                        value={gate.name}
                        placeholder="name"
                        aria-invalid={nameProblems.length > 0}
                        aria-describedby={drawnErrorId(`settings-gate-${index}-name-error`, nameProblems)}
                        onChange={(event) => setGates(gates.map((row, at) => (at === index ? { ...row, name: kebabName(event.target.value) } : row)))}
                      />
                    )}
                    {gate.name !== "" && <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">${gateVar(gate.name)}</p>}
                    <FieldError id={`settings-gate-${index}-name-error`} problems={nameProblems} />
                  </div>
                  <div className="min-w-0">
                    {readOnly ? (
                      <p className="font-mono text-xs leading-6 break-all whitespace-pre-wrap">{gate.command}</p>
                    ) : (
                      <Input
                        aria-label={`Gate ${index + 1} command`}
                        className="font-mono"
                        value={gate.command}
                        placeholder="command"
                        aria-invalid={commandProblems.length > 0}
                        aria-describedby={drawnErrorId(`settings-gate-${index}-command-error`, commandProblems)}
                        onChange={(event) => setGates(gates.map((row, at) => (at === index ? { ...row, command: event.target.value } : row)))}
                      />
                    )}
                    <FieldError id={`settings-gate-${index}-command-error`} problems={commandProblems} />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <RowBadge state={state} />
                    {canRun && state === "same" && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Run ${gate.name}`}
                        disabled={offered.disabled}
                        onClick={() => void start({ gate: gate.name })}
                      >
                        {run?.state === "running" && run.gate === gate.name ? <Loader2 className="animate-spin" /> : <Play />}
                        Run
                      </Button>
                    )}
                    {!readOnly && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Remove gate ${gate.name.trim() === "" ? index + 1 : gate.name}`}
                        onClick={() => setGates(gates.filter((_, at) => at !== index))}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                </div>
                {canRun && (
                  <GateRunLine
                    state={state}
                    run={run}
                    gate={gate.name}
                    result={result}
                    waiting={waiting}
                    now={now}
                  />
                )}
              </div>
            );
          })
        )}
        {!readOnly && (
          <Button size="sm" variant="outline" onClick={() => setGates([...gates, { name: "", command: "" }])}>
            <Plus />
            Add gate
          </Button>
        )}
        {offers.length > 0 && (
          <div className="space-y-1.5 rounded-md border border-status-info/40 px-3 py-2">
            <p className="flex items-center gap-1.5 text-xs font-medium">
              <Sparkles className={cn("size-3.5", TONE_TEXT.info)} aria-hidden />
              Found in package.json
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {offers.map((offer) => (
                <Button
                  key={offer.name}
                  size="sm"
                  variant="outline"
                  aria-label={`Add gate ${offer.name}`}
                  // Name and command wrap on a phone: a long command ran out of the card.
                  className="max-md:h-auto max-md:min-h-8 max-md:max-w-full max-md:shrink max-md:py-1 max-md:text-left max-md:whitespace-normal"
                  onClick={() => setGates([...gates, offer])}
                >
                  <Plus />
                  {offer.name}
                  <span className="font-mono text-[11px] text-muted-foreground">{offer.command}</span>
                </Button>
              ))}
              {offers.length > 1 && (
                <Button size="sm" variant="ghost" onClick={() => setGates([...gates, ...offers])}>
                  Add all
                </Button>
              )}
            </div>
          </div>
        )}
        {refusal !== null && (
          <AnswerLine className={cn("text-xs", TONE_TEXT.bad)}>
            Not started: <CommandNotice error={refusal} />
          </AnswerLine>
        )}
        {problem !== null && <p className="text-xs text-muted-foreground">{problem}</p>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <ListField
          id="settings-required-checks"
          label="Required CI checks"
          help="Check names (as GitHub shows them on a PR) that must be green before a loop's PR merges. A name nothing reports holds every hand-off."
          blurb="Must be green before a loop's PR merges."
          placeholder="e.g. ci / test"
          values={gatesFormList(draft.gates.requiredChecks)}
          saved={view.config?.requiredChecks ?? []}
          offers={readOnly ? [] : listOffers(suggestions?.checks ?? [], gatesFormList(draft.gates.requiredChecks))}
          offersLabel="Seen on recent PRs"
          readOnly={readOnly}
          problems={problemsFor(problems, (field) => field.kind === "requiredChecks")}
          onChange={(values) => setList("requiredChecks", values)}
        />
        <ListField
          id="settings-refuse-files"
          label="Files that block startup"
          help="Paths relative to the project root. If one exists, the loops refuse to start: such a file (an .env.local, say) would shadow the environment the harness injects."
          blurb="If one exists, loops refuse to start."
          placeholder="e.g. .env.local"
          mono
          values={gatesFormList(draft.gates.refuseFiles)}
          saved={view.config?.refuseFiles ?? []}
          offers={readOnly ? [] : blockingFileOffers(gatesFormList(draft.gates.refuseFiles), draft.setup.steps)}
          offersLabel="Common"
          readOnly={readOnly}
          problems={problemsFor(problems, (field) => field.kind === "refuseFiles")}
          onChange={(values) => setList("refuseFiles", values)}
        />
      </div>
    </div>
  );
}

/** What a gate's row says under it: its run in flight, why it waits, its last result, or why it has none. */
function GateRunLine({
  state,
  run,
  gate,
  result,
  waiting,
  now,
}: {
  state: RowState;
  run: GateRunView | null;
  gate: string;
  result: GateRunResult | null;
  waiting: string | null;
  now: number;
}) {
  if (state !== "same") return <p className="text-xs text-muted-foreground">Runs once the change is proposed and merged.</p>;
  if (run !== null && run.state === "running" && run.gate === gate) {
    return (
      <p className={cn("inline-flex items-center gap-1.5 text-xs", TONE_TEXT.info)}>
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Running · {formatGateElapsed(gateRunningSince(run, gate), now)}
      </p>
    );
  }
  if (waiting !== null) return <p className="text-xs text-muted-foreground">{waiting}</p>;
  if (result === null) return null;
  return <GateResult result={result} />;
}

function GateResult({ result }: { result: GateRunResult }) {
  const facts = [result.exit, result.duration, result.started === null ? null : `started ${result.started}`].filter(
    (fact): fact is string => fact !== null,
  );
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <span className="inline-flex items-center gap-1.5">
          <Dot tone={result.tone} />
          <span className={TONE_TEXT[result.tone]}>{result.label}</span>
        </span>
        <span className="text-xs text-muted-foreground">{facts.join(" · ")}</span>
      </div>
      {result.error !== null && <p className={cn("text-xs whitespace-pre-wrap", TONE_TEXT.bad)}>{result.error}</p>}
      {result.output !== "" && (
        // Open by itself only when the run failed: a passing gate's output is rarely read.
        <details open={result.failed} className="text-xs">
          <summary className="cursor-pointer text-muted-foreground max-md:py-2">Output{result.truncated ? " (earlier lines cut)" : ""}</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-4 whitespace-pre">{result.output}</pre>
        </details>
      )}
    </div>
  );
}

function ListField({
  id,
  label,
  help,
  blurb,
  placeholder,
  mono = false,
  values,
  saved,
  offers = [],
  offersLabel,
  readOnly,
  problems,
  onChange,
}: {
  id: string;
  label: string;
  help: ReactNode;
  blurb: string;
  placeholder: string;
  mono?: boolean;
  values: string[];
  saved: string[];
  /** Entries to add in a click: what the repository reports, or the usual ones. */
  offers?: string[];
  offersLabel?: string;
  readOnly: boolean;
  problems: string[];
  onChange: (values: string[]) => void;
}) {
  const changed = !readOnly && (values.length !== saved.length || values.some((value, index) => value !== saved[index]));
  return (
    // Bordered like a gate or step row, so an edited list is tinted the same way.
    <div className={cn("space-y-1.5 rounded-md border p-2.5", ROW_TINT[changed ? "changed" : "same"])}>
      <FieldLabel
        htmlFor={readOnly ? null : id}
        aside={
          <>
            <HelpTip label={`About ${label}`}>{help}</HelpTip>
            {changed && <RowBadge state="changed" />}
          </>
        }
      >
        {label}
      </FieldLabel>
      {readOnly ? (
        values.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ul className={cn("list-disc space-y-0.5 pl-4 text-sm", mono && "font-mono text-xs leading-5")}>
            {values.map((value, index) => (
              <li key={`${index}:${value}`}>{value}</li>
            ))}
          </ul>
        )
      ) : (
        <ChipInput id={id} values={values} onChange={onChange} placeholder={placeholder} mono={mono} invalid={problems.length > 0} />
      )}
      <p className="text-xs text-muted-foreground">{blurb}</p>
      {offers.length > 0 && (
        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          {offersLabel}:
          {offers.map((offer) => (
            <button
              key={offer}
              type="button"
              aria-label={`Add ${offer} to ${label}`}
              className={cn("rounded-sm px-1 underline underline-offset-2 hover:bg-muted hover:text-foreground max-md:min-h-8 max-md:px-2", mono && "font-mono")}
              onClick={() => onChange([...values, offer])}
            >
              {offer}
            </button>
          ))}
        </p>
      )}
      <FieldError field={id} problems={problems} />
    </div>
  );
}

/* ---------------------------------------------------------- Worktrees */

function WorktreesBand({
  project,
  repo,
  view,
  model,
  draft,
  change,
  problems,
  readOnly,
  reload,
  suggestions,
}: {
  project: string;
  repo?: string;
  view: ProjectSettingsView;
  model: SettingsModel;
  draft: SettingsDraft | null;
  change: ChangeDraft;
  problems: FieldProblem[];
  readOnly: boolean;
  reload: () => void;
  suggestions: SettingsSuggestionsView | null;
}) {
  return (
    <div className="space-y-6">
      {repo === undefined ? (
        <WorktreesFolder project={project} view={view} reload={reload} />
      ) : (
        <p className="text-sm text-muted-foreground">
          New worktrees of {repo} go in <span className="font-mono text-xs break-all text-foreground">{view.worktreesDir}</span>, inside the project's folder.
        </p>
      )}
      {view.config !== null && draft !== null && (
        <SetupSteps view={view} draft={draft} change={change} problems={problems} readOnly={readOnly} suggestions={suggestions} />
      )}
      <div className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">Worktrees on this machine</h4>
        <CleanUpWorktrees view={view} repo={repo} reload={reload} />
        <WorktreeTable model={model} />
      </div>
    </div>
  );
}

function SetupSteps({
  view,
  draft,
  change,
  problems,
  readOnly,
  suggestions,
}: {
  view: ProjectSettingsView;
  draft: SettingsDraft;
  change: ChangeDraft;
  problems: FieldProblem[];
  readOnly: boolean;
  suggestions: SettingsSuggestionsView | null;
}) {
  const steps = draft.setup.steps;
  const presets = readOnly ? [] : setupPresets(suggestions, steps, gatesFormList(draft.gates.refuseFiles));
  const warnings = readOnly ? [] : copyConflicts(draft);
  const seed = settingsDraftFromView(view).setup.steps;
  const setSteps = (next: SetupForm["steps"]) => change((current) => ({ ...current, setup: { steps: next } }));
  const changeStep = (index: number, next: Partial<SetupForm["steps"][number]>) =>
    setSteps(steps.map((step, at) => (at === index ? { ...step, ...next } : step)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    if (step === undefined) return;
    next.splice(index + by, 0, step);
    setSteps(next);
  };
  const label = (step: SetupForm["steps"][number], index: number) => (step.name.trim() === "" ? String(index + 1) : step.name);
  const stepProblems = (index: number, part: "name" | "command" | "timeoutSeconds") =>
    problemsFor(problems, (field) => field.kind === "step" && field.index === index && field.part === part);

  return (
    <div data-draft-fields className="space-y-2">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        Setup steps
        <HelpTip label="About setup steps">
          Run in order in a new agent worktree, right after git worktree add. A failing step stops the rest and keeps the worktree.
          $RALPH_MAIN_CHECKOUT names the main checkout, to copy an env file from it, say. A change applies to worktrees made after its PR is
          merged and the main checkout has pulled it.
        </HelpTip>
      </h4>
      {steps.length === 0 ? (
        <div className="rounded-md border border-dashed px-3 py-3 text-sm text-muted-foreground">
          No setup steps: a new worktree is used as git worktree add leaves it.
        </div>
      ) : (
        steps.map((step, index) => {
          const state = stepRowState(step, seed);
          const nameProblems = stepProblems(index, "name");
          const commandProblems = stepProblems(index, "command");
          const commandWarnings = problemsFor(warnings, (field) => field.kind === "step" && field.index === index);
          const timeoutProblems = stepProblems(index, "timeoutSeconds");
          const errorId = `settings-step-${index}-command-error`;
          const warningId = `settings-step-${index}-command-warning`;
          const commandNotes = [drawnErrorId(errorId, commandProblems), drawnErrorId(warningId, commandWarnings)].filter((id) => id !== undefined);
          return (
            // By position: a row has no identity of its own while its name is being typed.
            <div key={index} className={cn("space-y-2 rounded-md border p-2.5", ROW_TINT[state])}>
              <div className="grid gap-2 sm:grid-cols-[1.25rem_10rem_1fr] sm:items-start">
                <span className="pt-2 text-xs text-muted-foreground tabular-nums">{index + 1}</span>
                <div className="min-w-0">
                  {readOnly ? (
                    <p className="font-mono text-xs leading-6">{step.name}</p>
                  ) : (
                    <Input
                      aria-label={`Step ${index + 1} name`}
                      className="font-mono"
                      value={step.name}
                      placeholder="name"
                      aria-invalid={nameProblems.length > 0}
                      aria-describedby={drawnErrorId(`settings-step-${index}-name-error`, nameProblems)}
                      onChange={(event) => changeStep(index, { name: kebabName(event.target.value) })}
                    />
                  )}
                  <FieldError id={`settings-step-${index}-name-error`} problems={nameProblems} />
                </div>
                <div className="min-w-0">
                  {readOnly ? (
                    <p className="font-mono text-xs leading-6 break-all whitespace-pre-wrap">{step.command}</p>
                  ) : (
                    <Input
                      aria-label={`Step ${index + 1} command`}
                      className="font-mono"
                      value={step.command}
                      placeholder="command"
                      aria-invalid={commandProblems.length > 0}
                      aria-describedby={commandNotes.length > 0 ? commandNotes.join(" ") : undefined}
                      onChange={(event) => changeStep(index, { command: event.target.value })}
                    />
                  )}
                  <FieldError id={errorId} problems={commandProblems} />
                  {/* A warning, never a refusal: read off the command's text, which can spell a copy many ways. */}
                  <FieldError id={warningId} tone="warn" problems={commandWarnings} />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:pl-[1.75rem]">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  Time limit
                  {readOnly ? (
                    <span className="text-foreground">{step.timeoutSeconds === "" ? SETUP_DEFAULT_SECONDS : step.timeoutSeconds} s</span>
                  ) : (
                    <span className="flex items-center gap-1">
                      <Input
                        aria-label={`Step ${index + 1} time limit in seconds`}
                        inputMode="numeric"
                        className="h-7 w-16 text-right max-md:h-8"
                        value={step.timeoutSeconds}
                        placeholder={String(SETUP_DEFAULT_SECONDS)}
                        aria-invalid={timeoutProblems.length > 0}
                        aria-describedby={drawnErrorId(`settings-step-${index}-timeoutSeconds-error`, timeoutProblems)}
                        onChange={(event) => changeStep(index, { timeoutSeconds: event.target.value })}
                      />
                      s
                    </span>
                  )}
                </label>
                <span className="flex items-center gap-1.5 text-xs">
                  {readOnly ? (
                    // As text: a disabled checkbox on a page nobody can edit reads as a control that is broken.
                    <span className={step.installsDependencies ? undefined : "text-muted-foreground"}>
                      {step.installsDependencies ? "Dependency install" : "Not the dependency install"}
                    </span>
                  ) : (
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        className="max-md:after:-inset-y-2.5"
                        aria-label={`Step ${index + 1} is the dependency install`}
                        checked={step.installsDependencies}
                        onCheckedChange={(checked) => changeStep(index, { installsDependencies: checked === true })}
                      />
                      Dependency install
                    </label>
                  )}
                  <HelpTip label="About dependency install">
                    The agent's readiness check counts this step's last run as proof the worktree's dependencies are installed, instead of looking
                    for a node_modules folder.
                  </HelpTip>
                </span>
                <span className="ml-auto flex items-center gap-1">
                  <RowBadge state={state} />
                  {!readOnly && (
                    <>
                      <Button size="icon-sm" variant="ghost" aria-label={`Move step ${label(step, index)} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                        <ArrowUp />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Move step ${label(step, index)} down`}
                        disabled={index === steps.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Remove step ${label(step, index)}`}
                        onClick={() => setSteps(steps.filter((_, at) => at !== index))}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </span>
              </div>
              <div className="sm:pl-[1.75rem]">
                <FieldError id={`settings-step-${index}-timeoutSeconds-error`} problems={timeoutProblems} />
              </div>
            </div>
          );
        })
      )}
      {!readOnly &&
        (presets.length === 0 ? (
          <Button size="sm" variant="outline" onClick={() => setSteps([...steps, BLANK_STEP])}>
            <Plus />
            Add step
          </Button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                <Plus />
                Add step
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              {presets.map((preset) => (
                <DropdownMenuItem key={preset.id} className="flex-col items-start gap-0.5" onSelect={() => setSteps([...steps, preset.step])}>
                  <span>{preset.label}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{preset.step.command}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setSteps([...steps, BLANK_STEP])}>Custom step</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
      {steps.length > 0 && <SetupBudget form={draft.setup} problems={problemsFor(problems, (field) => field.kind === "setupTotal")} />}
    </div>
  );
}

const BLANK_STEP: SetupForm["steps"][number] = { name: "", command: "", timeoutSeconds: "", installsDependencies: false };

/** Each step's share of the time the whole setup may take, as one stacked bar. */
function SetupBudget({ form, problems }: { form: SetupForm; problems: string[] }) {
  const budget = setupBudget(form);
  // Over the cap the bar is scaled to the total, so every step still shows its share.
  const scale = Math.max(budget.total, budget.max);
  return (
    <div className="space-y-1">
      <div className="flex h-2 gap-px overflow-hidden rounded-full bg-muted" aria-hidden>
        {budget.segments.map((segment, index) => (
          <Tip key={index} content={`${segment.name || `step ${index + 1}`}: ${segment.seconds} s`}>
            <div
              className={cn(budget.over ? "bg-status-bad" : index % 2 === 0 ? "bg-status-info" : "bg-status-info/55")}
              style={{ width: `${(segment.seconds / scale) * 100}%` }}
            />
          </Tip>
        ))}
      </div>
      {/* Over the limit this line is the problem, so it carries the mark of one. */}
      <p data-field-error={problems.length > 0 && budget.over ? "" : undefined} className={cn("text-xs", budget.over ? TONE_TEXT.bad : "text-muted-foreground")}>
        {budget.segments.map((segment, index) => `${segment.name || `step ${index + 1}`} ${segment.seconds} s`).join(" · ")}
        {" · "}
        {budget.over ? `${budget.total - budget.max} s over the ${budget.max} s limit` : `${budget.max - budget.total} s left of ${budget.max} s`}
      </p>
      {problems.length > 0 && !budget.over && <FieldError problems={problems} />}
    </div>
  );
}

function WorktreeTable({ model }: { model: SettingsModel }) {
  if (model.rows === null) {
    return (
      <Alert className="bg-transparent">
        <TriangleAlert className={TONE_TEXT.warn} />
        <AlertTitle>The worktrees could not be listed</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap">{model.worktreesProblem}</p>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Worktree</TableHead>
          <TableHead>Branch</TableHead>
          <TableHead>Loop</TableHead>
          <TableHead>Use</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {model.rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={4} className="text-muted-foreground">
              No worktrees.
            </TableCell>
          </TableRow>
        ) : (
          model.rows.map((row) => (
            <TableRow key={row.path}>
              <TableCell className="min-w-48 font-mono text-xs break-all whitespace-normal">{row.path}</TableCell>
              <TableCell className={cn("font-mono text-xs", row.branch === "detached" && "text-muted-foreground")}>{row.branch}</TableCell>
              <TableCell>{row.loop ?? <Absent />}</TableCell>
              <TableCell>
                <span className="inline-flex items-center gap-1.5">
                  <Dot tone={row.tone} />
                  <span className={TONE_TEXT[row.tone]}>{row.use}</span>
                </span>
                {row.detail !== null && <div className="text-xs text-muted-foreground">{row.detail}</div>}
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}

/**
 * Prunes git's registration of worktrees whose directory is gone (#696): a
 * stale registration makes `git worktree add` refuse that path. Shown beside
 * the list, and only when there is one to prune (or an answer to show). The
 * server re-checks each path and skips an orphaned (locked) worktree or one a
 * loop runs in, so the outcome lists what it skipped and why.
 */
function CleanUpWorktrees({ view, repo, reload }: { view: ProjectSettingsView; repo?: string; reload: () => void }) {
  const candidates = cleanUpCandidates(view);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Said | null>(null);
  const [outcome, setOutcome] = useState<CleanUpOutcome | null>(null);
  const command = useCommand("/api/settings/worktrees/cleanup");
  const why = cleanUpWhy(command.why, candidates.length);
  if (candidates.length === 0 && failure === null && outcome === null) return null;
  const count = candidates.length;
  return (
    <section id={CLEAN_UP_PLACE} className="space-y-2 outline-none" aria-label="Clean up worktrees">
      {count > 0 && (
        <Alert className="border-status-warn/40 bg-status-warn/[0.04]">
          <TriangleAlert className={TONE_TEXT.warn} />
          <AlertTitle className="flex items-center gap-1.5">
            {count === 1 ? "1 registration points at a folder that is gone" : `${count} registrations point at folders that are gone`}
            <HelpTip label="About cleaning up worktrees">
              A stale registration makes git worktree add refuse that path. Clean up removes only git's registration; an orphaned (locked)
              worktree and one a loop runs in are never touched. A checkout on a volume that is not mounted reads as gone too: lock it with git
              worktree lock to keep it.
            </HelpTip>
          </AlertTitle>
          <AlertDescription className="space-y-2">
            <WorktreeList entries={candidates} />
            <LocalMarker route="/api/settings/worktrees/cleanup">Clean up is local only</LocalMarker>
            {!command.disabled && (
              <Confirming
                label="Clean up…"
                confirm={cleanUpConfirmLabel(count)}
                busy={busy}
                unavailable={count === 0}
                why={why}
                onConfirm={async () => {
                  setBusy(true);
                  setFailure(null);
                  setOutcome(null);
                  const paths = candidates.map((candidate) => candidate.path);
                  const result = await command.send<CleanUpWorktreesResult>({ paths, confirm: true }, ofCommand(repo));
                  setBusy(false);
                  // The shared settle step (#336): the list is re-read whatever the answer.
                  const settled = settleWrite(result, readAnswer<CleanUpWorktreesResult>, reload);
                  setFailure(saidOf(settled, () => null));
                  if (settled?.ok) setOutcome(cleanUpOutcome(settled.answer, paths));
                }}
              />
            )}
          </AlertDescription>
        </Alert>
      )}
      {failure && <Answer notice={failure} />}
      {outcome && (
        <div className="space-y-2">
          <Answer notice={outcome.notice} />
          {outcome.pruned.length > 0 && <WorktreeList title="Pruned:" entries={outcome.pruned} />}
          {outcome.skipped.length > 0 && <WorktreeList title="Skipped:" entries={outcome.skipped} />}
        </div>
      )}
    </section>
  );
}

function WorktreeList({ title, entries }: { title?: string; entries: { path: string; branch: string | null; reason?: string }[] }) {
  return (
    <div className="space-y-1 text-xs">
      {title !== undefined && <p className="text-muted-foreground">{title}</p>}
      <ul className="list-disc space-y-0.5 pl-4">
        {entries.map((entry) => (
          <li key={entry.path}>
            <span className="font-mono">{entry.path}</span>
            {entry.branch !== null && <span className="text-muted-foreground"> ({entry.branch})</span>}
            {entry.reason !== undefined && <span className="text-muted-foreground">: {entry.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "done"; notice: ProjectSaveNotice } | { kind: "refused"; error: CommandError };

/** How long the folder check waits after the last keystroke before it asks the host. */
const FOLDER_CHECK_DEBOUNCE_MS = 400;

/**
 * The registry's verdict on `folder`, asked once typing pauses: null while
 * there is nothing to ask (the shape check already failed, or the field holds
 * the folder in effect) or no answer yet. A failed read is no verdict: the
 * save judges the folder again either way.
 */
function useFolderCheck(project: string, folder: string, ask: boolean): WorktreesFolderCheck | null {
  const [check, setCheck] = useState<WorktreesFolderCheck | null>(null);
  useEffect(() => {
    setCheck(null);
    if (!ask) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(worktreesCheckUrl(project, folder), { signal: controller.signal, cache: "no-store" });
          if (!response.ok) return;
          const body = (await response.json()) as Partial<WorktreesFolderCheck> | null;
          if (body?.folder === folder) setCheck(body as WorktreesFolderCheck);
        } catch {
          // Aborted by the next keystroke, or the host is away: no verdict.
        }
      })();
    }, FOLDER_CHECK_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [project, folder, ask]);
  return check;
}

/** The folder save's answer: an object naming the folder now in effect; anything else is no answer. */
const readWorktreesAnswer = (value: unknown): SetWorktreesResult | null => {
  const answer = readAnswer<Partial<SetWorktreesResult>>(value);
  return answer !== null && typeof answer.worktreesDir === "string" ? (answer as SetWorktreesResult) : null;
};

/**
 * The folder lives in the registry, not in the config, so it saves on its own
 * rather than through the config PR. It reads as the folder in effect, with a
 * Default badge, until Change opens it for editing; while the operator types,
 * the host says whether the save would take it.
 */
function WorktreesFolder({ project, view, reload }: { project: string; view: ProjectSettingsView; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(view.worktreesDir);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const setting = useCommand("/api/settings/worktrees");

  const typed = draft !== view.worktreesDir;
  const shape = typed ? worktreesFolderProblems(draft) : [];
  const check = useFolderCheck(project, draft, editing && typed && shape.length === 0);
  const problems = shape.length > 0 ? shape : check?.problem != null ? [check.problem] : [];
  // The host counts them with paths resolved, which a prefix match on the page cannot.
  const staying = check?.staying ?? 0;

  const open = () => {
    setDraft(view.worktreesDir);
    setSave({ kind: "idle" });
    setEditing(true);
  };

  const commit = async (body: { folder: string | null }) => {
    setSave({ kind: "saving" });
    const result = await setting.send<unknown>(body);
    // Re-read whatever the answer, since a refused save may still have landed.
    // The draft is local state no read feeds, so a failure leaves it as typed.
    const settled = settleWrite(result, readWorktreesAnswer, reload);
    if (settled === null) {
      setSave({ kind: "idle" });
      return;
    }
    if (!settled.ok) {
      setSave({ kind: "refused", error: settled.error });
      return;
    }
    setSave({ kind: "done", notice: worktreesSaveNotice(settled.answer) });
    setEditing(false);
  };

  return (
    <div className="space-y-1.5">
      <FieldLabel
        htmlFor={editing ? "settings-worktrees-folder" : null}
        aside={
          <HelpTip label="About the agent worktrees folder">
            New agent worktrees are created here as &lt;agent&gt;-loop. Existing worktrees stay where they are; a change only affects worktrees
            created after it. It is this machine's setting, saved at once, not a config PR.
          </HelpTip>
        }
      >
        Agent worktrees folder
      </FieldLabel>
      {!editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 font-mono text-xs leading-6 break-all">{view.worktreesDir}</p>
          {view.worktreesDefault && <Badge variant="outline">Default</Badge>}
          <LocalMarker route="/api/settings/worktrees">Changed on the machine</LocalMarker>
          {!setting.disabled && (
            <span className="flex items-center gap-1.5">
              <Button size="sm" variant="outline" onClick={open}>
                Change
              </Button>
              {!view.worktreesDefault && (
                <Button size="sm" variant="ghost" disabled={save.kind === "saving"} onClick={() => void commit({ folder: null })}>
                  <RotateCcw />
                  Reset to default
                </Button>
              )}
            </span>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="settings-worktrees-folder"
              className="min-w-64 flex-1 font-mono"
              value={draft}
              placeholder={view.defaultWorktreesDir}
              aria-invalid={problems.length > 0}
              aria-describedby={drawnErrorId("settings-worktrees-folder-error", problems)}
              autoFocus
              onChange={(event) => {
                setDraft(event.target.value);
                if (save.kind !== "saving") setSave({ kind: "idle" });
              }}
            />
            <Button
              size="sm"
              disabled={!typed || problems.length > 0 || save.kind === "saving"}
              onClick={() => {
                if (typed && problems.length === 0) void commit({ folder: draft });
              }}
            >
              {save.kind === "saving" ? "Saving…" : "Save"}
            </Button>
            <Button size="sm" variant="ghost" disabled={save.kind === "saving"} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
          <FieldError id="settings-worktrees-folder-error" problems={problems} />
          {typed && problems.length === 0 && check !== null && (
            <p className={cn("inline-flex items-center gap-1 text-xs", TONE_TEXT.good)}>
              <Check className="size-3.5" aria-hidden />
              {check.willCreate ? "Writable; created on the next Add agent" : "Exists, writable"}
            </p>
          )}
          {typed && staying > 0 && (
            <p className="text-xs text-muted-foreground">
              {staying === 1 ? "1 existing worktree stays" : `${staying} existing worktrees stay`} in {view.worktreesDir}. New ones go in the new
              folder as &lt;agent&gt;-loop.
            </p>
          )}
        </>
      )}
      {save.kind === "done" && <AnswerLine className={cn("text-xs", TONE_TEXT[save.notice.tone])}>{save.notice.text}</AnswerLine>}
      {save.kind === "refused" && (
        <AnswerLine className={cn("text-xs", TONE_TEXT.bad)}>
          Not saved: <CommandNotice error={save.error} />
        </AnswerLine>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ Prompts */

/** Read-only: a fragment changes by a PR to the project, not from here. */
function Prompts({ project, repo }: { project: string; repo?: string }) {
  const prompts = useProjectPrompts(project, repo);
  const read = prompts.read;
  useOldData(oldDataOf(read));
  const [role, setRole] = useState<string | null>(null);
  const model = read.state === "loading" || read.data === null ? null : promptsModel(read.data, role);
  return (
    <div className="space-y-4">
      {/* The two headings are the section's own and draw at once; the fragments and the render wait on the read. */}
      {read.state === "error" && read.data === null ? (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>The prompts could not be read</AlertTitle>
          <AlertDescription>
            <p className="whitespace-pre-wrap">{read.message}</p>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {model !== null && model.problems.length > 0 && (
            <Alert className="bg-transparent">
              <TriangleAlert className={TONE_TEXT.warn} />
              <AlertTitle>The prompts have problems</AlertTitle>
              <AlertDescription>
                <ul className="list-disc space-y-0.5 pl-4">
                  {model.problems.map((problem, index) => (
                    <li key={`${index}:${problem}`} className="whitespace-pre-wrap">
                      {problem}
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <h4 className="text-xs font-medium text-muted-foreground">Fragments</h4>
            {model === null ? (
              <PromptSourcesLoading count={3} />
            ) : model.fragments.length === 0 ? (
              <p className="text-xs text-muted-foreground">The config names no prompt fragments.</p>
            ) : (
              model.fragments.map((fragment) => (
                <PromptSource key={`${fragment.label}:${fragment.path}`} title={fragment.label} path={fragment.path} body={fragment.body} />
              ))
            )}
          </div>
          <div className="space-y-2">
            <h4 className="text-xs font-medium text-muted-foreground">Rendered prompt</h4>
            {model === null ? (
              <>
                {/* The role tabs to come; the row under them announces the load. */}
                <div aria-hidden="true" className="flex flex-wrap gap-1">
                  {[0, 1, 2].map((tab) => (
                    <Skeleton key={tab} className="h-7 w-16" />
                  ))}
                </div>
                <PromptSourcesLoading count={1} />
              </>
            ) : model.chosen === null ? (
              <p className="text-xs text-muted-foreground">No role to render: the roster names no loops.</p>
            ) : (
              <>
                <Tabs value={model.chosen.id} onValueChange={setRole}>
                  <TabsList variant="line" className="h-auto flex-wrap justify-start gap-1 p-0 max-md:gap-y-2 max-md:group-data-horizontal/tabs:h-auto" aria-label="Render the prompt of">
                    {model.options.map((option) => (
                      <TabsTrigger key={option.id} value={option.id} className="h-7 flex-none px-2.5 max-md:h-8">
                        {option.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <PromptSource title={model.chosen.label} path={null} body={model.chosen.body} />
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Fragments or a render still to come, each the bordered row `PromptSource` draws folded. */
function PromptSourcesLoading({ count }: { count: number }) {
  return (
    <Loading label="Loading the prompts…" className="flex flex-col gap-2">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex items-center gap-2 rounded-md border px-3 py-2.5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-40" />
        </div>
      ))}
    </Loading>
  );
}

/** A fragment or render as Markdown source: there is no renderer here, and the source is what the agent reads. */
function PromptSource({ title, path, body }: { title: string; path: string | null; body: PromptBody }) {
  const heading = (
    // Beside the row's triangle on a phone, not under it.
    <span className="flex flex-wrap items-baseline gap-x-2 max-md:inline-flex max-md:max-w-[calc(100%-1.25rem)] max-md:align-top">
      <span className="font-medium">{title}</span>
      {path !== null && <span className="font-mono text-muted-foreground">{path}</span>}
    </span>
  );
  if (body.kind !== "text") {
    return (
      <div className="rounded-md border px-3 py-2 text-xs">
        {heading}
        {body.kind === "missing" ? (
          <p className={cn("mt-1 font-medium", TONE_TEXT.bad)}>missing: the config names this file, but it does not exist</p>
        ) : (
          <p className={cn("mt-1 whitespace-pre-wrap", TONE_TEXT.bad)}>{body.text}</p>
        )}
      </div>
    );
  }
  return (
    <details className="rounded-md border text-xs">
      <summary className="cursor-pointer px-3 py-2">{heading}</summary>
      <pre className="max-h-96 overflow-auto border-t px-3 py-2 font-mono whitespace-pre-wrap">{body.text}</pre>
    </details>
  );
}

/* ------------------------------------------------- the pending changes */

/**
 * The foot of the page while the draft holds changes: how many, a way to
 * throw them away, and the review that sends them as one PR. After a send it
 * keeps the answer (the PR link, or why not) until it is dismissed.
 */
function PendingBar({
  edit,
  count,
  labels,
  problems,
  tooLong,
  loose,
  sent,
  onDismiss,
  onDiscard,
  onReview,
}: {
  edit: boolean;
  count: number;
  labels: string[];
  problems: number;
  /** Too long to relay from the remote page. */
  tooLong: boolean;
  loose: FieldProblem[];
  sent: Sent | null;
  onDismiss: () => void;
  onDiscard: () => void;
  onReview: () => void;
}) {
  if (!edit && sent === null) return null;
  return (
    <div data-save-bar className="sticky bottom-4 z-10 space-y-2">
      {sent !== null && (
        <div
          role="status"
          className={cn(
            "flex items-start gap-2 rounded-md border bg-popover px-3 py-2 text-xs shadow-md",
            sent.kind === "refused" || sent.notice.tone === "bad" ? "border-status-bad/50" : sent.notice.tone === "warn" ? "border-status-warn/50" : "border-status-good/50",
          )}
        >
          <div className="min-w-0 flex-1">
            <SentText sent={sent} />
          </div>
          <Button size="icon-xs" variant="ghost" aria-label="Dismiss" onClick={onDismiss}>
            <X />
          </Button>
        </div>
      )}
      {edit && (
        <div className="rounded-md border bg-popover px-3 py-2 shadow-md">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            <span className="rounded-sm border border-status-warn/50 px-1.5 py-0.5 font-medium text-status-warn">
              {count === 1 ? "1 change" : `${count} changes`}
            </span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{labels.join(" · ")}</span>
            {problems > 0 && <span className={TONE_TEXT.bad}>{problems === 1 ? "Fix 1 problem first" : `Fix ${problems} problems first`}</span>}
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              Discard
            </Button>
            <Button size="sm" disabled={problems > 0 || tooLong} onClick={onReview}>
              <GitPullRequest />
              Review and open PR
            </Button>
          </div>
          {tooLong && <TooLongNote />}
          {loose.length > 0 && <FieldError problems={loose.map((problem) => problem.text)} />}
        </div>
      )}
    </div>
  );
}

function ReviewDialog({
  open,
  onOpenChange,
  view,
  rows,
  pending,
  queued,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: ProjectSettingsView;
  rows: ReturnType<typeof settingsChangeRows>;
  pending: boolean;
  /** Relayed from the remote page and not yet taken by the machine. */
  queued: boolean;
  onConfirm: () => void;
}) {
  const base = view.config?.baseBranch ?? "the base branch";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Open one config PR</DialogTitle>
          <DialogDescription>
            Against <span className="font-mono">{base}</span>. It applies once the PR is merged and the loops are restarted.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-auto">
          <ChangeLines rows={rows} />
        </div>
        {queued && (
          <p role="status" className={cn("flex items-center gap-1.5 text-xs", TONE_TEXT.warn)}>
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            Queued: waiting for the machine to open the PR…
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={pending || rows.length === 0} onClick={onConfirm}>
            <GitPullRequest />
            {pending ? "Opening…" : `Open PR against ${base}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where a section's action is missing on the remote page because its route
 * never relays: a small lock in its place, so a hidden button does not read as
 * a missing feature. Nothing locally, nothing beside a relayed route.
 */
function LocalMarker({ route, children }: { route: CommandPath; children: ReactNode }) {
  const { why } = useCommandAvailability(route);
  if (why !== LOCAL_ONLY) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Lock className="size-3" aria-hidden />
      {children}
    </span>
  );
}
