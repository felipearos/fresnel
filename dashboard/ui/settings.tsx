/**
 * The project's settings page, opened from the sidebar's foot (#689).
 *
 * It reads as bands, in the order an operator sets a project up: Project,
 * Gates, Worktrees, Claude accounts, Prompts, then the Danger zone, with a
 * section nav that stays in view and flags a band with unsent changes or a
 * failed gate run.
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
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
  ProposeProjectResult,
  RestartResult,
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
import { Answer, Confirming, RemoveProject, shown, type Said } from "./agents";
import { ChipInput } from "./chip-input";
import { ClaudeAccounts } from "./claude-accounts";
import { isRemote } from "./api";
import { CommandNotice, useCommand, useCommandAvailability } from "./command";
import type { CommandError, CommandPath } from "./command-model";
import { FormSection } from "./form-section";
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
import { HelpTip } from "./help-tip";
import { InAppLink } from "./in-app-link";
import { gateRunUrl, worktreesCheckUrl } from "./reads";
import {
  fieldProblems,
  gateVar,
  gateRowState,
  gatesFormList,
  kebabName,
  projectSaveNotice,
  SETUP_DEFAULT_SECONDS,
  settingsChangeRows,
  settingsDraftFromView,
  relayedEditTooLarge,
  settingsEditFromDraft,
  settingsEditProblems,
  settingsChangeTotal,
  settingsSectionChanges,
  rebaseSettingsDraft,
  settledSettingsDraft,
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
  restartLine,
  runningLoops,
  settingsPrStrip,
  setupPresets,
  type SettingsPrItem,
} from "./settings-suggestions-model";
import { Absent, Dot, TONE_TEXT } from "./shell-parts";
import { useProjectPrompts, useProjectSettings, useSettingsSuggestions } from "./use-reads";
import { cleanUpCandidates, cleanUpConfirmLabel, cleanUpOutcome, cleanUpWhy, type CleanUpOutcome } from "./worktree-cleanup-model";

const SECTIONS = {
  project: "settings-project",
  gates: "settings-gates",
  worktrees: "settings-worktrees",
  accounts: "settings-accounts",
  prompts: "settings-prompts",
  danger: "settings-danger",
} as const;

// Clears the shell's sticky header (3rem) and, below xl, the section strip under it.
const ANCHOR = "scroll-mt-28 xl:scroll-mt-20";

/** A proposal's answer, kept until the operator dismisses it rather than cleared by the next keystroke. */
type Sent = { kind: "done"; notice: ProjectSaveNotice } | { kind: "refused"; error: CommandError };

export function ProjectSettings({ project }: { project: string }) {
  const settings = useProjectSettings(project);
  const read = settings.read;
  const view = read.state === "loading" ? null : read.data;
  const proposing = useCommand("/api/settings/project");
  // Every config edit is one route, so its lock is the whole draft's. It is
  // relayed (9B): the remote page proposes the same PR through the machine,
  // and is read only only while the machine is not there to take it.
  const readOnly = proposing.disabled;
  // The worktrees folder never relays: locked as local-only, this is the remote page.
  const remote = useCommandAvailability("/api/settings/worktrees").why === LOCAL_ONLY;
  const gateRun = useGateRun(project);
  const suggestionsRead = useSettingsSuggestions(project).read;
  const suggestions = suggestionsRead.state === "loading" ? null : suggestionsRead.data;
  const [dismissedPrs, dismissPr] = useDismissedPrs(project);

  // Seeded per snapshot: a new read replaces a draft only while it holds no
  // edit, so a poll landing mid-edit never wipes what was typed.
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const seededFrom = useRef<ProjectSettingsView | null>(null);
  useEffect(() => {
    if (view === null) return;
    // Captured now: the updater may run after the ref below moves on.
    const from = seededFrom.current;
    setDraft((previous) => (previous === null || from === null ? settingsDraftFromView(view) : rebaseSettingsDraft(previous, from, view)));
    seededFrom.current = view;
  }, [view]);
  const change: ChangeDraft = useCallback((update) => setDraft((current) => (current === null ? current : update(current))), []);

  const [sent, setSent] = useState<Sent | null>(null);
  const [reviewing, setReviewing] = useState(false);

  const editable = view !== null && view.config !== null && draft !== null;
  const edit = editable ? settingsEditFromDraft(draft, view) : null;
  const messages = editable ? settingsEditProblems(draft, view) : [];
  const problems = editable ? fieldProblems(messages, draft) : [];
  const rows = view === null ? [] : settingsChangeRows(edit, view);
  // The relay stores a body of at most 4 KiB: past it, say so here rather than meet a bare 413.
  const tooLong = remote && relayedEditTooLarge(edit);
  const sections = settingsSectionChanges(rows);
  const model = view === null ? null : settingsModel(view);
  const prunable = cleanUpCandidates(view).length;
  const strip = settingsPrStrip(view?.settingsPrs, dismissedPrs);

  const discard = () => {
    if (view !== null) setDraft(settingsDraftFromView(view));
  };

  const propose = async () => {
    if (edit === null || messages.length > 0 || draft === null || view === null) return;
    // What this request sends, kept to settle against: the operator may type on while it is in flight.
    const submitted = draft;
    const sentFrom = view;
    const result = await proposing.send<Partial<ProposeProjectResult>>(edit);
    setReviewing(false);
    // A refusal sets no new snapshot, so the draft stays as typed.
    if (!result.ok) {
      if (result.error.kind !== "Aborted") setSent({ kind: "refused", error: result.error });
      return;
    }
    const body = result.value;
    if (body === null || body.outcome === undefined) {
      setSent({ kind: "done", notice: { tone: "bad", text: "Not proposed: the proposal answered nothing" } });
      return;
    }
    setSent({ kind: "done", notice: projectSaveNotice(body as ProposeProjectResult) });
    // Proposed: the PR holds what was sent, so those keys go back to what a
    // loop reads (the base branch's config) rather than offering the same PR
    // again; a key edited while the request was in flight keeps that edit.
    if (body.outcome === "proposed" || body.outcome === "reused") {
      // Against the newest snapshot the draft was rebased onto, not the one
      // at Send: a snapshot that landed meanwhile is what the loops read now,
      // and settling a sent key back to an older value would make that value
      // look like an edit the next proposal sends.
      const latest = seededFrom.current ?? sentFrom;
      setDraft((current) => (current === null ? current : settledSettingsDraft(current, submitted, latest)));
      settings.reload();
    }
  };

  const nav: NavItem[] = [
    // A merged settings PR whose change waits for a restart is worth a look from anywhere on the page.
    { id: SECTIONS.project, label: "Project", changes: sections.project, alert: strip.some((item) => item.stage === "merged") ? "warn" : null },
    { id: SECTIONS.gates, label: "Gates", changes: sections.gates, alert: gateRunFailed(gateRun.run) ? "bad" : null },
    { id: SECTIONS.worktrees, label: "Worktrees", changes: sections.worktrees, alert: prunable > 0 ? "warn" : null },
    { id: SECTIONS.accounts, label: "Claude accounts", changes: 0 },
    { id: SECTIONS.prompts, label: "Prompts", changes: 0 },
    ...(remote ? [] : [{ id: SECTIONS.danger, label: "Danger zone", changes: 0, danger: true }]),
  ];

  return (
    <section className="space-y-6" aria-label="Project settings">
      {remote && (
        <Alert className="bg-transparent">
          <Monitor className={TONE_TEXT.info} />
          {readOnly ? (
            <>
              <AlertTitle>Read only here</AlertTitle>
              <AlertDescription>
                {proposing.why ?? "The machine is not taking commands."} Config changes go to the machine as a PR once it is back; this page shows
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
      <SettingsPrStrip project={project} items={strip} loops={runningLoops(view)} onDismiss={readOnly ? null : dismissPr} />
      <div className="xl:grid xl:grid-cols-[9.5rem_1fr] xl:gap-8">
        <SectionNav items={nav} />
        <div className="min-w-0 space-y-8 pb-4">
          {read.state === "loading" ? (
            <div className="space-y-3">
              <Skeleton className="h-24" />
              <Skeleton className="h-40" />
            </div>
          ) : read.state === "error" && read.data === null ? (
            <Alert variant="destructive" className="bg-transparent">
              <CircleAlert />
              <AlertTitle>The settings could not be read</AlertTitle>
              <AlertDescription>
                <p className="whitespace-pre-wrap">{read.message}</p>
              </AlertDescription>
            </Alert>
          ) : view !== null && model !== null ? (
            <>
              <FormSection id={SECTIONS.project} className={ANCHOR} title="Project" blurb="Its name, repository and base branch." icon={SlidersHorizontal}>
                <ProjectBand view={view} model={model} draft={draft} change={change} problems={problems} readOnly={readOnly} />
              </FormSection>
              <FormSection
                id={SECTIONS.gates}
                className={ANCHOR}
                title="Gates"
                blurb="Commands a loop runs to check its own work."
                icon={ShieldCheck}
                help={
                  <>
                    Each gate is a one-line command the harness exports as <span className="font-mono">$RALPH_GATE_&lt;NAME&gt;</span> and a loop runs
                    before it hands work off. Run tries a saved gate in the main checkout.
                  </>
                }
              >
                {view.config === null || draft === null ? (
                  <p className="text-sm text-muted-foreground">The config has problems (see Project), so there are no gates to show. Fix it on the base branch.</p>
                ) : (
                  <GatesBand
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
              <FormSection
                id={SECTIONS.worktrees}
                className={ANCHOR}
                title="Worktrees"
                blurb="Where agents work, and how a new worktree is set up."
                icon={FolderGit2}
              >
                <WorktreesBand
                  project={project}
                  view={view}
                  model={model}
                  draft={draft}
                  change={change}
                  problems={problems}
                  readOnly={readOnly}
                  reload={settings.reload}
                  suggestions={suggestions}
                />
              </FormSection>
            </>
          ) : null}
          <section id={SECTIONS.accounts} className={cn(ANCHOR, "border-t pt-5")}>
            <ClaudeAccounts project={project} />
          </section>
          <FormSection
            id={SECTIONS.prompts}
            title="Prompts"
            blurb="What an agent of this project reads."
            icon={FileText}
            className={cn(ANCHOR, "border-t pt-5")}
            help="Read only: a fragment changes by a PR to the project's .ralph folder, not from here."
          >
            <Prompts project={project} />
          </FormSection>
          {!remote && (
            <section id={SECTIONS.danger} aria-label="Danger zone" className={cn(ANCHOR, "space-y-3 rounded-md border border-destructive/60 p-4")}>
              <h3 className={cn("flex items-center gap-2 text-sm font-semibold tracking-wide uppercase", TONE_TEXT.bad)}>
                <TriangleAlert aria-hidden className="size-3.5" />
                Danger zone
              </h3>
              <RemoveProject project={project} />
            </section>
          )}
          {!readOnly && (
            <PendingBar
              edit={edit !== null}
              count={settingsChangeTotal(rows)}
              labels={rows.map((row) => row.label)}
              problems={problems.length}
              tooLong={tooLong}
              loose={problems.filter((problem) => problem.field.kind === "other")}
              sent={sent}
              onDismiss={() => setSent(null)}
              onDiscard={discard}
              onReview={() => setReviewing(true)}
            />
          )}
        </div>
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
    </section>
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
  onDismiss,
}: {
  project: string;
  items: SettingsPrItem[];
  loops: string[];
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
          {item.stage === "merged" && <RestartLoops project={project} loops={loops} />}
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
function RestartLoops({ project, loops }: { project: string; loops: string[] }) {
  const restart = useCommand("/api/restart");
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [lines, setLines] = useState<ReturnType<typeof restartLine>[]>([]);

  if (restart.disabled) {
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

  const run = async () => {
    setArmed(false);
    setLines([]);
    // One at a time, in order: each restart reads its own loop's checkout, and a stack of them at once is load nobody asked for.
    for (const loop of loops) {
      setBusy(loop);
      const result = await restart.send<RestartResult>({ loop, why: "restarted from Settings to apply a merged settings PR", confirm: true });
      const line: ReturnType<typeof restartLine> = result.ok
        ? result.value === null
          ? { loop, tone: "warn", text: "sent; no answer yet" }
          : restartLine(result.value)
        : { loop, tone: "bad", text: result.error.kind === "Aborted" ? "not sent" : "refused" };
      setLines((current) => [...current, line]);
    }
    setBusy(null);
  };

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
            <Button size="sm" variant="destructive" onClick={() => void run()}>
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

/* ------------------------------------------------------------- the nav */

interface NavItem {
  id: string;
  label: string;
  changes: number;
  alert?: "bad" | "warn" | null;
  danger?: boolean;
}

/**
 * Stays in view: a column beside the bands on a wide screen, a strip above
 * them on a narrow one. A link scrolls its band into view rather than setting
 * the URL's hash, which the router owns.
 */
function SectionNav({ items }: { items: NavItem[] }) {
  return (
    <nav
      aria-label="Settings sections"
      className="sticky top-12 z-10 -mx-1 mb-6 flex gap-1 overflow-x-auto border-b bg-background px-1 py-2 xl:top-16 xl:mx-0 xl:mb-0 xl:flex-col xl:self-start xl:overflow-visible xl:border-b-0 xl:p-0"
    >
      {items.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          className={cn(
            "flex shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground",
            item.danger && "text-status-bad hover:text-status-bad",
          )}
          onClick={(event) => {
            event.preventDefault();
            document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        >
          <span className="flex-1">{item.label}</span>
          {item.changes > 0 && (
            <span className="rounded-sm border border-status-warn/50 px-1 text-[10px] text-status-warn tabular-nums" title={`${item.changes} unsent`}>
              {item.changes}
            </span>
          )}
          {item.alert && <Dot tone={item.alert} />}
        </a>
      ))}
    </nav>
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
      {htmlFor === null ? <span className="text-xs font-semibold tracking-wide uppercase">{children}</span> : <Label htmlFor={htmlFor}>{children}</Label>}
      {aside}
    </div>
  );
}

function FieldError({ problems, tone = "bad" }: { problems: string[]; tone?: "bad" | "warn" }) {
  if (problems.length === 0) return null;
  return (
    <ul className={cn("mt-1 space-y-0.5 text-xs", TONE_TEXT[tone])}>
      {[...new Set(problems)].map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

const ROW_TINT: Record<RowState, string> = {
  same: "",
  changed: "border-status-warn/50 bg-status-warn/[0.04]",
  new: "border-status-info/50 bg-status-info/[0.04]",
};

function RowBadge({ state }: { state: RowState }) {
  if (state === "same") return null;
  return (
    <span className={cn("text-[10px] font-semibold tracking-wider uppercase", state === "new" ? TONE_TEXT.info : TONE_TEXT.warn)}>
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
  const facts = [...(model.fields ?? []).filter((field) => field.label === "Repository" || field.label === "Owner"), ...model.location.slice(0, 2)];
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
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor={readOnly ? null : "settings-display-name"}>Display name</FieldLabel>
            {readOnly ? (
              <p className="text-sm">{view.config.displayName ?? view.project}</p>
            ) : (
              <Input
                id="settings-display-name"
                value={draft.project.displayName}
                placeholder={view.project}
                aria-invalid={problemsFor(problems, (field) => field.kind === "displayName").length > 0}
                onChange={(event) => change((current) => ({ ...current, project: { ...current.project, displayName: event.target.value } }))}
              />
            )}
            <FieldError problems={problemsFor(problems, (field) => field.kind === "displayName")} />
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
                aria-invalid={problemsFor(problems, (field) => field.kind === "baseBranch").length > 0}
                onChange={(event) => change((current) => ({ ...current, project: { ...current.project, baseBranch: event.target.value } }))}
              />
            )}
            <FieldError problems={problemsFor(problems, (field) => field.kind === "baseBranch")} />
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
function useGateRun(project: string) {
  const [run, setRun] = useState<GateRunView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const remote = isRemote();

  const read = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await fetch(gateRunUrl(project), { signal, cache: "no-store" });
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
    [project],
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

function GatesBand({
  view,
  draft,
  change,
  problems,
  readOnly,
  gateRun,
  suggestions,
}: {
  view: ProjectSettingsView;
  draft: SettingsDraft;
  change: ChangeDraft;
  problems: FieldProblem[];
  readOnly: boolean;
  gateRun: GateRun;
  suggestions: SettingsSuggestionsView | null;
}) {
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
    const result = await running.send<Partial<GateRunAnswer>>(body);
    if (!result.ok) {
      if (result.error.kind !== "Aborted") setRefusal(result.error);
      refresh();
      return;
    }
    // The answer is the run as it started; the poll takes it from there.
    if (result.value?.run) setRun(result.value.run);
  };

  const stop = async () => {
    setRefusal(null);
    const result = await stopping.send<Partial<GateRunStopAnswer>>({});
    if (!result.ok) {
      if (result.error.kind !== "Aborted") setRefusal(result.error);
      return;
    }
    // The run settles once its group is gone; the poll reads that.
    if (result.value?.run) setRun(result.value.run);
    refresh();
  };

  const setGates = (next: SettingsDraft["gates"]["gates"]) => change((current) => ({ ...current, gates: { ...current.gates, gates: next } }));
  const setList = (key: "requiredChecks" | "refuseFiles", values: string[]) =>
    change((current) => ({ ...current, gates: { ...current.gates, [key]: values.join("\n") } }));

  return (
    <div className="space-y-5">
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
            const result = state === "new" ? null : gateRunResult(run, gate.name);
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
                        onChange={(event) => setGates(gates.map((row, at) => (at === index ? { ...row, name: kebabName(event.target.value) } : row)))}
                      />
                    )}
                    {gate.name !== "" && <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">${gateVar(gate.name)}</p>}
                    <FieldError problems={nameProblems} />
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
                        onChange={(event) => setGates(gates.map((row, at) => (at === index ? { ...row, command: event.target.value } : row)))}
                      />
                    )}
                    <FieldError problems={commandProblems} />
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
                <Button key={offer.name} size="sm" variant="outline" aria-label={`Add gate ${offer.name}`} onClick={() => setGates([...gates, offer])}>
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
          // A div, not a span: the refusal's problems are a list.
          <div className={cn("text-xs", TONE_TEXT.bad)}>
            Not started: <CommandNotice error={refusal} />
          </div>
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
          <summary className="cursor-pointer text-muted-foreground">Output{result.truncated ? " (earlier lines cut)" : ""}</summary>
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
              className={cn("rounded-sm px-1 underline underline-offset-2 hover:bg-muted hover:text-foreground", mono && "font-mono")}
              onClick={() => onChange([...values, offer])}
            >
              {offer}
            </button>
          ))}
        </p>
      )}
      <FieldError problems={problems} />
    </div>
  );
}

/* ---------------------------------------------------------- Worktrees */

function WorktreesBand({
  project,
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
      <WorktreesFolder project={project} view={view} reload={reload} />
      {view.config !== null && draft !== null && (
        <SetupSteps view={view} draft={draft} change={change} problems={problems} readOnly={readOnly} suggestions={suggestions} />
      )}
      <div className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">Worktrees on this machine</h4>
        <CleanUpWorktrees view={view} reload={reload} />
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
    <div className="space-y-2">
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
                      aria-invalid={stepProblems(index, "name").length > 0}
                      onChange={(event) => changeStep(index, { name: kebabName(event.target.value) })}
                    />
                  )}
                  <FieldError problems={stepProblems(index, "name")} />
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
                      aria-invalid={stepProblems(index, "command").length > 0}
                      onChange={(event) => changeStep(index, { command: event.target.value })}
                    />
                  )}
                  <FieldError problems={stepProblems(index, "command")} />
                  {/* A warning, never a refusal: read off the command's text, which can spell a copy many ways. */}
                  <FieldError tone="warn" problems={problemsFor(warnings, (field) => field.kind === "step" && field.index === index)} />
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
                        className="h-7 w-16 text-right"
                        value={step.timeoutSeconds}
                        placeholder={String(SETUP_DEFAULT_SECONDS)}
                        aria-invalid={stepProblems(index, "timeoutSeconds").length > 0}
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
                <FieldError problems={stepProblems(index, "timeoutSeconds")} />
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
          <div
            key={index}
            className={cn(budget.over ? "bg-status-bad" : index % 2 === 0 ? "bg-status-info" : "bg-status-info/55")}
            style={{ width: `${(segment.seconds / scale) * 100}%` }}
            title={`${segment.name || `step ${index + 1}`}: ${segment.seconds} s`}
          />
        ))}
      </div>
      <p className={cn("text-xs", budget.over ? TONE_TEXT.bad : "text-muted-foreground")}>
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
function CleanUpWorktrees({ view, reload }: { view: ProjectSettingsView; reload: () => void }) {
  const candidates = cleanUpCandidates(view);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Said | null>(null);
  const [outcome, setOutcome] = useState<CleanUpOutcome | null>(null);
  const command = useCommand("/api/settings/worktrees/cleanup");
  const why = cleanUpWhy(command.why, candidates.length);
  if (candidates.length === 0 && failure === null && outcome === null) return null;
  const count = candidates.length;
  return (
    <section className="space-y-2" aria-label="Clean up worktrees">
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
                  const result = await command.send<CleanUpWorktreesResult>({ paths, confirm: true });
                  setBusy(false);
                  if (!result.ok) {
                    setFailure(shown(result.error));
                    return;
                  }
                  if (result.value !== null) setOutcome(cleanUpOutcome(result.value, paths));
                  reload();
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
    const result = await setting.send<Partial<SetWorktreesResult>>(body);
    // A refusal sets no new snapshot, so the draft stays as typed.
    if (!result.ok) {
      setSave(result.error.kind === "Aborted" ? { kind: "idle" } : { kind: "refused", error: result.error });
      return;
    }
    const answer = result.value;
    if (answer === null || answer.worktreesDir === undefined) {
      setSave({ kind: "done", notice: { tone: "bad", text: "Not saved: the server answered nothing" } });
      return;
    }
    setSave({ kind: "done", notice: worktreesSaveNotice(answer as SetWorktreesResult) });
    setEditing(false);
    reload();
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
          <FieldError problems={problems} />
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
      {save.kind === "done" && <p className={cn("text-xs", TONE_TEXT[save.notice.tone])}>{save.notice.text}</p>}
      {save.kind === "refused" && (
        // A div, not a p: the refusal's problems are a list.
        <div className={cn("text-xs", TONE_TEXT.bad)}>
          Not saved: <CommandNotice error={save.error} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ Prompts */

/** Read-only: a fragment changes by a PR to the project, not from here. */
function Prompts({ project }: { project: string }) {
  const prompts = useProjectPrompts(project);
  const read = prompts.read;
  const [role, setRole] = useState<string | null>(null);
  const model = read.state === "loading" || read.data === null ? null : promptsModel(read.data, role);
  return (
    <div className="space-y-4">
      {read.state === "loading" ? (
        <div className="space-y-3">
          <Skeleton className="h-16" />
          <Skeleton className="h-40" />
        </div>
      ) : read.state === "error" && read.data === null ? (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>The prompts could not be read</AlertTitle>
          <AlertDescription>
            <p className="whitespace-pre-wrap">{read.message}</p>
          </AlertDescription>
        </Alert>
      ) : model === null ? null : (
        <>
          {model.problems.length > 0 && (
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
            {model.fragments.length === 0 ? (
              <p className="text-xs text-muted-foreground">The config names no prompt fragments.</p>
            ) : (
              model.fragments.map((fragment) => (
                <PromptSource key={`${fragment.label}:${fragment.path}`} title={fragment.label} path={fragment.path} body={fragment.body} />
              ))
            )}
          </div>
          <div className="space-y-2">
            <h4 className="text-xs font-medium text-muted-foreground">Rendered prompt</h4>
            {model.chosen === null ? (
              <p className="text-xs text-muted-foreground">No role to render: the roster names no loops.</p>
            ) : (
              <>
                <Tabs value={model.chosen.id} onValueChange={setRole}>
                  <TabsList variant="line" className="h-auto flex-wrap justify-start gap-1 p-0" aria-label="Render the prompt of">
                    {model.options.map((option) => (
                      <TabsTrigger key={option.id} value={option.id} className="h-7 flex-none px-2.5">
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

/** A fragment or render as Markdown source: there is no renderer here, and the source is what the agent reads. */
function PromptSource({ title, path, body }: { title: string; path: string | null; body: PromptBody }) {
  const heading = (
    <span className="flex flex-wrap items-baseline gap-x-2">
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
    <div className="sticky bottom-4 z-10 space-y-2">
      {sent !== null && (
        <div
          role="status"
          className={cn(
            "flex items-start gap-2 rounded-md border bg-popover px-3 py-2 text-xs shadow-md",
            sent.kind === "refused" || sent.notice.tone === "bad" ? "border-status-bad/50" : sent.notice.tone === "warn" ? "border-status-warn/50" : "border-status-good/50",
          )}
        >
          <div className="min-w-0 flex-1">
            {sent.kind === "refused" ? (
              <div className={TONE_TEXT.bad}>
                Not proposed: <CommandNotice error={sent.error} />
              </div>
            ) : (
              <span className={cn("whitespace-pre-line", TONE_TEXT[sent.notice.tone])}>
                {sent.notice.text}{" "}
                {sent.notice.url && (
                  <a className="inline-flex items-center gap-1 underline" href={sent.notice.url} target="_blank" rel="noreferrer">
                    Open the PR
                    <ExternalLink className="size-3" />
                  </a>
                )}
              </span>
            )}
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
          {tooLong && (
            <p className={cn("mt-1.5 text-xs", TONE_TEXT.warn)}>
              Too long to send from the remote page (4 KB at most). Propose fewer changes at a time, or this edit from the local dashboard.
            </p>
          )}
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
          {rows.map((row) => (
            <div key={row.key} className="space-y-1">
              <p className="text-sm font-medium">{row.label}</p>
              {(row.removed.length > 0 || row.added.length > 0) && (
                <ul className="space-y-0.5 font-mono text-xs">
                  {row.removed.map((line, index) => (
                    <li key={`-${index}`} className={cn("break-all", TONE_TEXT.bad)}>
                      - {line}
                    </li>
                  ))}
                  {row.added.map((line, index) => (
                    <li key={`+${index}`} className={cn("break-all", TONE_TEXT.good)}>
                      + {line}
                    </li>
                  ))}
                </ul>
              )}
              {row.reordered && (
                // The order is part of the change (gates and steps run in it), so both orders show whole.
                <div className="grid gap-3 sm:grid-cols-2">
                  {[
                    { title: "Order before", lines: row.before },
                    { title: "Order after", lines: row.after },
                  ].map(({ title, lines }) => (
                    <div key={title} className="space-y-0.5">
                      <p className="text-xs text-muted-foreground">{title}</p>
                      <ol className="list-decimal space-y-0.5 pl-5 font-mono text-xs">
                        {lines.map((line, index) => (
                          <li key={index} className="break-all">
                            {line}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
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
