/**
 * What a project that is not ready shows in place of its agents: the setup
 * form while it needs setup, and the setup PR's progress while that is open.
 *
 * The form leads with a checklist of its four sections, each done or saying
 * what is left, and asks only for what git, gh and package.json could not
 * fill in. The server checks the config a moment after each edit, and each
 * problem shows under the section it is about, so one button opens the PR.
 * The panel logic is in `onboarding-model.ts` and `setup-form-model.ts`;
 * validation is `project-config`'s, run by the server.
 */
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  ExternalLink,
  File,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Loader2,
  Plus,
  Repeat2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ProjectSetupView, SetupDefaultsView, SetupPrView, SetupValidation } from "../contracts";
import { CommandNotice, LocalOnlyNote, send, useCommand } from "./command";
import { noticeText } from "./command-model";
import { useFormDraft } from "./form-draft";
import { FormSection } from "./form-section";
import {
  EMPTY_TRACKER,
  gateChips,
  listChips,
  setupFiles,
  setupPanel,
  type SetupForm,
  type TrackerDraft,
} from "./onboarding-model";
import { PageProse } from "./page-frame";
import { SecretsSlotSection, TrackerSlotSection } from "./setup-connectors";
import {
  addCheck,
  addLoop,
  ALL_DETECTED,
  checkRows,
  missingHint,
  pendingSteps,
  problemSection,
  problemText,
  recapLine,
  removeLoop,
  REPO_FIELDS,
  repoFieldsToAsk,
  sectionAnchor,
  sectionStatuses,
  settleCheck,
  setupBody,
  setupFields,
  submitLanded,
  submitProblems,
  toggleCheck,
  type Detected,
  type PendingStep,
  type RepoField,
  type SectionId,
  type SectionStatus,
} from "./setup-form-model";
import { toast } from "./toast";
import { useSetupDefaults } from "./use-reads";

/** The session's refresh for the setup form: a submit makes no read of this form's stale. */
const keepDefaults = (): void => {};

/** How long after the last edit the config is checked again. */
const VALIDATE_AFTER_MS = 600;

/**
 * One of the project's other repositories (#926), where that is what is set up.
 * Its tracker and its agents are the project's, so the form asks for neither.
 */
export interface SetupRepository {
  key: string;
  slug: string;
}

/** The form or the pending PR; nothing once the project is ready. */
export function SetupPanel({ setup, repo, onSubmitted }: { setup: ProjectSetupView; repo?: SetupRepository; onSubmitted: () => void }) {
  const panel = setupPanel(setup);
  if (panel.kind === "none") return null;
  if (panel.kind === "pending") return <PendingCard pr={setup.pr ?? { number: panel.number, url: panel.url }} baseBranch={panel.baseBranch} />;
  return <SetupFormCard project={setup.project} repo={repo} baseBranch={panel.baseBranch} onSubmitted={onSubmitted} />;
}

const STEP_ICON: Record<PendingStep["state"], { icon: typeof Circle; className: string }> = {
  done: { icon: CheckCircle2, className: "text-status-good" },
  running: { icon: CircleDot, className: "text-status-warn" },
  failed: { icon: XCircle, className: "text-status-bad" },
  todo: { icon: Circle, className: "text-muted-foreground" },
};

/**
 * The setup PR's way to running loops: opened, CI, merge, loops start. The
 * status read is polled, so CI moves on its own and the merge turns the
 * project ready with nobody refreshing.
 */
function PendingCard({ pr, baseBranch }: { pr: SetupPrView; baseBranch: string }) {
  const steps = pendingSteps(pr, baseBranch);
  return (
    <Card>
      <CardHeader className="max-md:gap-0">
        <CardTitle className="flex items-center gap-2">
          <GitPullRequest className="size-4 text-status-info" />
          Setup {pr.number === null ? "PR" : `PR #${pr.number}`} open
        </CardTitle>
        <CardDescription className="max-md:contents">
          <PageProse text="This page follows the PR by itself, and agents can start once it merges." />
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ol className="grid gap-1.5 text-sm" aria-label="Where the setup stands">
          {steps.map((step) => {
            const { icon: Icon, className } = STEP_ICON[step.state];
            return (
              <li key={step.label} className={cn("flex items-center gap-2", step.state === "todo" && "text-muted-foreground")}>
                <Icon aria-hidden className={cn("size-4 shrink-0", className)} />
                <span>{step.label}</span>
                {step.detail !== null && <span className="text-xs text-muted-foreground">· {step.detail}</span>}
              </li>
            );
          })}
        </ol>
        {pr.recap != null && <p className="text-xs text-muted-foreground">{recapLine(pr.recap)}</p>}
        <div>
          <Button asChild variant="outline">
            <a href={pr.url} target="_blank" rel="noreferrer">
              Review {pr.number === null ? "the setup PR" : `PR #${pr.number}`}
              <ExternalLink />
            </a>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const HEADER_CHIP = "inline-flex items-center gap-1.5 border bg-foreground/[0.04] px-2 py-0.5 font-mono text-foreground";
const CHIP = "border bg-secondary px-1.5 py-0.5 font-mono text-xs";
const WARN_CHIP = "border border-status-warn/60 px-1.5 py-0.5 font-mono text-xs text-status-warn";

const scrollToSection = (id: SectionId): void => {
  document.getElementById(sectionAnchor(id))?.scrollIntoView?.({ block: "start", behavior: "smooth" });
};

/** The header's checklist: each section done, or what is left in it, and a click away. */
function Checklist({ statuses }: { statuses: SectionStatus[] }) {
  return (
    <ul className="grid gap-1 text-sm" aria-label="Setup checklist">
      {statuses.map((row) => (
        <li key={row.id}>
          <button type="button" className="group flex items-center max-md:min-h-8 gap-2 text-left" onClick={() => scrollToSection(row.id)}>
            {row.done ? (
              <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
            ) : (
              <CircleDot aria-hidden className="size-4 shrink-0 text-status-warn" />
            )}
            <span className="text-foreground group-hover:underline">{row.label}</span>
            <span className={cn("text-xs", row.done ? "text-muted-foreground" : "text-status-warn")}>· {row.detail}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A section's validation problems, under its fields, in plain words. */
function SectionProblems({ problems, id }: { problems: readonly string[] | null; id: SectionId }) {
  const mine = (problems ?? []).filter((problem) => problemSection(problem) === id);
  if (mine.length === 0) return null;
  return (
    <ul className="grid gap-1 text-xs text-destructive" aria-label="Problems in this section">
      {mine.map((problem) => (
        <li key={problem}>{problemText(problem)}</li>
      ))}
    </ul>
  );
}

/**
 * The gates textarea in a filled box with a line-number gutter. It grows to
 * its lines rather than scrolling, and does not wrap, so the gutter stays
 * level with the text without syncing a scroll position.
 */
function GatesEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const lines = Math.max(3, value.split("\n").length);
  return (
    <div className="grid grid-cols-[2rem_1fr] border bg-foreground/[0.03] font-mono text-sm leading-6 focus-within:border-ring">
      <div aria-hidden className="select-none border-r py-2 pr-2 text-right text-muted-foreground/60">
        {Array.from({ length: lines }, (_, index) => (
          <div key={index}>{index + 1}</div>
        ))}
      </div>
      <Textarea
        id="setup-gates"
        aria-label="Gates, one per line as name: command"
        rows={lines}
        wrap="off"
        spellCheck={false}
        className="resize-none overflow-x-auto overflow-y-hidden border-0 px-3 py-2 font-mono leading-6 whitespace-pre md:text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** Each gate as the config gets it, with its command; a line the server will refuse is flagged in the warning tone. */
function GateChips({ form }: { form: SetupForm }) {
  const chips = gateChips(form);
  if (chips.length === 0) return null;
  const lines = form.gates.split("\n");
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Gates as the config will hold them">
      {chips.map((chip) => {
        const line = lines[chip.line - 1] ?? "";
        const command = line.slice(line.indexOf(":") + 1).trim();
        return (
          <li key={chip.line} className={chip.problem === null ? CHIP : WARN_CHIP}>
            {chip.problem === "no-colon" ? `line ${chip.line} · no "name:"` : command === "" ? chip.name : `${chip.name} · ${command}`}
            {chip.problem === "repeated" && " · repeated"}
          </li>
        );
      })}
    </ul>
  );
}

/** A one-line input with an Add button; Enter adds too, without submitting the form. */
function AddInput({ id, label, placeholder, onAdd }: { id: string; label: string; placeholder: string; onAdd: (value: string) => void }) {
  const [value, setValue] = useState("");
  const add = () => {
    if (value.trim() === "") return;
    onAdd(value);
    setValue("");
  };
  return (
    <div className="flex gap-1.5">
      <Input
        id={id}
        aria-label={label}
        className="h-7 w-44 font-mono text-xs md:text-xs"
        placeholder={placeholder}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }}
      />
      <Button type="button" variant="outline" size="sm" className="h-7" disabled={value.trim() === ""} onClick={add}>
        <Plus aria-hidden />
        Add
      </Button>
    </div>
  );
}

function RepositorySection({
  form,
  detected,
  edit,
  problems,
}: {
  form: SetupForm;
  detected: Detected;
  edit: (patch: Partial<SetupForm>) => void;
  problems: readonly string[] | null;
}) {
  const [editing, setEditing] = useState(false);
  // The fields asked for are settled when the form opens (and again on Done),
  // not on each keystroke: a blank field typed into must not unmount under the cursor.
  const [initial] = useState(form);
  const [askedOutside, setAskedOutside] = useState(() => repoFieldsToAsk(form, detected, false));
  const asked = editing ? repoFieldsToAsk(form, detected, true) : askedOutside;
  const field = (key: RepoField) => REPO_FIELDS.find((entry) => entry.key === key)!;
  // The fix is shown while the value is still what git and gh left: blank, or the guess untouched.
  const missing = (key: RepoField): boolean =>
    form[key].trim() === "" || (key !== "displayName" && !detected[key] && form[key] === initial[key]);
  return (
    <FormSection id={sectionAnchor("repository")} title="Repository" blurb="Where the config lands and who tickets are assigned to." icon={FolderGit2}>
      <div className="grid content-start gap-3">
        {!editing && asked.length < REPO_FIELDS.length && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
            {!asked.includes("repo") && <code className="font-mono">{form.repo}</code>}
            {!asked.includes("baseBranch") && (
              <>
                <span className="text-muted-foreground">→</span>
                <code className="font-mono">{form.baseBranch}</code>
              </>
            )}
            {!asked.includes("owner") && <span className="text-xs text-muted-foreground">· tickets to @{form.owner}</span>}
            {!asked.includes("displayName") && <span className="text-xs text-muted-foreground">· shown as {form.displayName}</span>}
            <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => setEditing(true)}>
              Edit
            </Button>
          </div>
        )}
        {!editing && asked.length < REPO_FIELDS.length && <p className="text-xs text-muted-foreground">Detected from git and gh.</p>}
        {asked.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {asked.map((key) => (
              <div key={key} className="grid content-start gap-1.5">
                <Label htmlFor={`setup-${key}`}>{field(key).label}</Label>
                <Input id={`setup-${key}`} className="font-mono" value={form[key]} onChange={(event) => edit({ [key]: event.target.value })} />
                <p className={cn("text-xs", missing(key) && !editing ? "text-status-warn" : "text-muted-foreground")}>
                  {missing(key) && !editing ? missingHint(key) : field(key).hint}
                </p>
              </div>
            ))}
          </div>
        )}
        {editing && (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setAskedOutside((previous) => [...new Set([...previous, ...repoFieldsToAsk(form, detected, false)])]);
                setEditing(false);
              }}
            >
              Done
            </Button>
          </div>
        )}
        <SectionProblems problems={problems} id="repository" />
      </div>
    </FormSection>
  );
}

function LoopsSection({
  form,
  view,
  baseBranch,
  joined,
  edit,
  problems,
}: {
  form: SetupForm;
  view: SetupDefaultsView | null;
  baseBranch: string;
  /** The project's own agents work here: none are named. */
  joined: boolean;
  edit: (patch: Partial<SetupForm>) => void;
  problems: readonly string[] | null;
}) {
  // The gates open as chips while they read cleanly; a blank or broken list opens the editor.
  const [editingGates, setEditingGates] = useState(() => gateChips(form).length === 0 || gateChips(form).some((chip) => chip.problem !== null));
  const loops = listChips(form, "loops");
  const rows = checkRows(form, view?.checksSeen ?? []);
  const radio = (mode: SetupForm["mergeMode"], label: string, note: string) => (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="radio"
        name="setup-merge-mode"
        className="mt-1 accent-primary"
        checked={form.mergeMode === mode}
        onChange={() => edit({ mergeMode: mode })}
      />
      <span>
        {label} <span className="text-xs text-muted-foreground">— {note}</span>
      </span>
    </label>
  );
  return (
    <FormSection id={sectionAnchor("loops")} title="Loops & merging" blurb="Who works the backlog and what must pass on the way to a merge." icon={Repeat2}>
      <div className="grid content-start gap-5">
        {!joined && (<div className="grid gap-1.5">
          <Label htmlFor="setup-add-loop">Loops</Label>
          <div className="flex flex-wrap items-center gap-1.5">
            {loops.map((chip, index) => (
              <span key={`${chip.name}-${index}`} className={cn(chip.repeated ? WARN_CHIP : CHIP, "inline-flex items-center gap-1")}>
                {chip.name}
                <button
                  type="button"
                  aria-label={`Remove loop ${chip.name}`}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => edit({ loops: removeLoop(form, chip.name) })}
                >
                  <X aria-hidden className="size-3" />
                </button>
              </span>
            ))}
            <AddInput id="setup-add-loop" label="Add a loop" placeholder="loop name" onAdd={(name) => edit({ loops: addLoop(form, name) })} />
          </div>
          <p className="text-xs text-muted-foreground">Each loop is one agent working the backlog, in parallel with the others.</p>
        </div>)}

        <div className="grid gap-2 border-l-2 pl-3">
          <div className="text-sm font-medium">
            1 · Before a loop opens its PR <span className="text-xs font-normal text-muted-foreground">· gates, run on this machine</span>
          </div>
          {editingGates ? (
            <>
              <GatesEditor value={form.gates} onChange={(gates) => edit({ gates })} />
              <GateChips form={form} />
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-muted-foreground">One per line, as name: command.</p>
                {gateChips(form).length > 0 && (
                  <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => setEditingGates(false)}>
                    Done
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <GateChips form={form} />
                <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => setEditingGates(true)}>
                  Edit
                </Button>
              </div>
              {view?.gatesFrom === "package.json" && <p className="text-xs text-muted-foreground">Suggested from package.json.</p>}
            </>
          )}
        </div>

        <div className="grid gap-2 border-l-2 pl-3">
          <div className="text-sm font-medium">
            2 · Before it merges <span className="text-xs font-normal text-muted-foreground">· CI on GitHub</span>
          </div>
          <div className="grid gap-1.5" role="radiogroup" aria-label="When a loop merges">
            {radio("ci", "Wait for CI checks", rows.length === 0 ? `none seen on ${baseBranch}; add one below` : "the ticked ones must pass")}
            {form.mergeMode === "ci" && (
              <div className="grid gap-1.5 pl-6">
                {rows.length > 0 && (
                  <ul className="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Required checks">
                    {rows.map((row) => (
                      <li key={row.name}>
                        <label className="flex items-center gap-2 font-mono text-xs">
                          <Checkbox checked={row.ticked} onCheckedChange={() => edit({ requiredChecks: toggleCheck(form, row.name) })} />
                          {row.name}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                <AddInput
                  id="setup-add-check"
                  label={`Add a check not seen on ${baseBranch}`}
                  placeholder={`a check not seen on ${baseBranch}`}
                  onAdd={(name) => edit({ requiredChecks: addCheck(form, name) })}
                />
                {view?.checksRead === false && (
                  <p className="text-xs text-status-warn">
                    Couldn't read {baseBranch}'s checks. Tick or add the ones a PR must pass, or choose to merge when the gates pass.
                  </p>
                )}
                {view?.checksSeen !== undefined && view.checksSeen.length > 0 && (
                  <p className="text-xs text-muted-foreground">Seen on {baseBranch}'s latest commit.</p>
                )}
              </div>
            )}
            {radio("gates", "Merge when the gates pass", "no CI yet")}
            {form.mergeMode === "gates" && (
              <p className="pl-6 text-xs text-muted-foreground">
                Loops merge as soon as their own gates pass. You can add required checks later in Settings.
              </p>
            )}
          </div>
        </div>
        <SectionProblems problems={problems} id="loops" />
      </div>
    </FormSection>
  );
}

function SetupFormCard({ project, repo, baseBranch, onSubmitted }: { project: string; repo?: SetupRepository; baseBranch: string; onSubmitted: () => void }) {
  // The defaults are read from the checkout, and the PR opened from it: the
  // remote page offers neither, and the hook reads nothing there.
  const { read: defaultsRead } = useSetupDefaults(repo?.key);
  const params = repo === undefined ? {} : { repo: repo.key };
  // Opening the PR needs the machine's checkout, so the remote page is not offered it.
  const setup = useCommand("/api/setup");
  // No outcome of a submit changes what the checkout's defaults detect, so a
  // submit re-reads nothing here: the page's status read follows onSubmitted.
  // The session seeds the draft from the defaults and sends the submit; the form only edits it.
  const { state, session } = useFormDraft(setupFields, defaultsRead, { send: (body) => setup.send(body, { params }) }, keepDefaults);
  const form = state.draft;
  // The newest read's defaults; a failed read keeps the data it had.
  const view = defaultsRead.state === "loading" ? null : defaultsRead.data;
  const loadError = defaultsRead.state === "error" && form === null ? defaultsRead.message : null;
  // The last check's problems; null until one answers.
  const [problems, setProblems] = useState<string[] | null>(null);
  // Which candidate the last check answered for, and whether the check itself
  // failed: a result only counts while the form still holds that candidate.
  const [checked, setChecked] = useState<{ candidate: string; failed: boolean } | null>(null);
  // Whether the tracker's token was saved: set by Connect, not part of the draft.
  const [trackerSaved, setTrackerSaved] = useState(false);
  // Bumped by "Check again", so a problem fixed outside the form (an ignore rule) can be re-checked.
  const [recheck, setRecheck] = useState(0);
  const submitting = state.busy === "save";
  const outcome = state.outcome;

  // The submit's outcome: a landed one hands off, a config the server rejects
  // comes back as its problems (shown where the check's go, until a later
  // check of a newer candidate replaces them), any other is the failure notice.
  useEffect(() => {
    if (submitLanded(outcome)) onSubmitted();
    const rejected = submitProblems(outcome);
    if (rejected !== null) setProblems(rejected);
    // Keyed on the outcome object alone: each settle is a new one, and onSubmitted is the parent's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome]);
  const failure = outcome !== null && outcome.kind === "refused" && submitProblems(outcome) === null ? outcome.error : null;
  // The session's not-sent notice; the button's holds keep it out of reach, but it must not be silent.
  const notSent = outcome !== null && outcome.kind === "notice" && outcome.notice.tone === "bad" ? outcome.notice : null;
  const failureRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure !== null || notSent !== null) failureRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [failure, notSent]);

  // A sheet can close over a submit on its way (#1040), and the form goes with it: its answer is still told.
  const drawn = useRef(false);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  const submit = async (): Promise<void> => {
    await session.save();
    if (drawn.current) return;
    const { outcome: late } = session.snapshot();
    const about = repo?.slug ?? project;
    if (submitLanded(late)) {
      onSubmitted();
      toast({ tone: "success", title: `Setup PR opened for ${about}`, key: "setup-pr" });
    } else if (late?.kind === "refused") {
      const { problems: named } = late.error;
      toast({ tone: "error", title: `No setup PR was opened for ${about}`, description: named === undefined || named.length === 0 ? noticeText(late.error) : named.join("; "), key: "setup-pr" });
    }
  };

  const defaults = view?.config ?? null;
  const detected = view?.detected ?? ALL_DETECTED;
  const tracker = form?.tracker ?? EMPTY_TRACKER;

  // Check the config a moment after the last edit; an older answer that comes
  // back after a newer request is dropped.
  const asked = useRef(0);
  const candidate = view === null || form === null ? null : JSON.stringify(setupBody(form, view, { forValidation: true, trackerSaved }));
  useEffect(() => {
    if (candidate === null || setup.disabled) return;
    const ask = ++asked.current;
    const timer = setTimeout(() => {
      void send<SetupValidation>("/api/setup/validate", JSON.parse(candidate), { params }).then((answer) => {
        if (ask !== asked.current) return;
        // A failed check drops the last problems: they were about another candidate.
        const settled = settleCheck(answer, Date.now());
        setChecked({ candidate, failed: settled.failed });
        setProblems(settled.problems);
      });
    }, VALIDATE_AFTER_MS);
    return () => clearTimeout(timer);
    // `params` is a new object each render, and says the same for as long as this form is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate, recheck, setup.disabled]);

  const edit = (patch: Partial<SetupForm>) => {
    const current = session.snapshot().draft;
    if (current !== null) session.edit({ ...current, ...patch });
  };
  const editTracker: Dispatch<SetStateAction<TrackerDraft>> = (action) => {
    const current = session.snapshot().draft;
    if (current === null) return;
    session.edit({ ...current, tracker: typeof action === "function" ? action(current.tracker) : action });
  };

  const statuses =
    form === null
      ? null
      : sectionStatuses({ form, detected, tracker, trackerSaved, problems }).filter((row) => repo === undefined || row.id !== "tracker");
  const left = (statuses ?? []).filter((row) => !row.done);
  // The last check is about what the form holds now; until then it is checking.
  const current = checked !== null && checked.candidate === candidate ? checked : null;
  // The branch the PR targets as the form now names it: a guessed one may have been corrected.
  const base = form?.baseBranch.trim() || baseBranch;
  const after = repo === undefined ? "Agents start working the backlog once it merges." : "Its tickets are released once it merges.";
  const general = (problems ?? []).filter((problem) => problemSection(problem) === null);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Set up {repo?.slug ?? project}</CardTitle>
        <CardDescription className="grid gap-3">
          <PageProse className="text-foreground/85" text={`One PR into ${base}. ${after}`}>
            One PR into <code className="font-mono">{base}</code>. {after}
          </PageProse>
          {statuses !== null && !setup.disabled && <Checklist statuses={statuses} />}
          <Collapsible>
            <CollapsibleTrigger className="group flex items-center max-md:min-h-8 gap-1 text-xs text-muted-foreground hover:text-foreground">
              <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
              What the PR writes
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              {setupFiles(defaults).map((file) => (
                <span key={file} className={HEADER_CHIP}>
                  <File aria-hidden className="size-3 text-muted-foreground" />
                  {file}
                </span>
              ))}
              <span className="px-1">on</span>
              <span className={HEADER_CHIP}>
                <GitBranch aria-hidden className="size-3 text-muted-foreground" />
                ralph-setup
              </span>
              <span className="px-1">→ PR into {base}</span>
            </CollapsibleContent>
          </Collapsible>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {setup.disabled ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" disabled>
              Open setup PR
            </Button>
            <LocalOnlyNote route="/api/setup" />
          </div>
        ) : loadError !== null ? (
          <Alert variant="destructive">
            <AlertTitle>Could not read the defaults</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : form === null || view === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            Reading git, gh and package.json…
          </p>
        ) : (
          <form
            className="grid gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <RepositorySection form={form} detected={detected} edit={edit} problems={problems} />
            <LoopsSection form={form} view={view} baseBranch={base} joined={repo !== undefined} edit={edit} problems={problems} />
            {repo === undefined && (
              <TrackerSlotSection draft={tracker} onDraft={editTracker} saved={trackerSaved} onSaved={setTrackerSaved} repo={form.repo}>
                <SectionProblems problems={problems} id="tracker" />
              </TrackerSlotSection>
            )}
            <SecretsSlotSection form={form} edit={edit} envFiles={view?.envFiles ?? []}>
              <SectionProblems problems={problems} id="secrets" />
            </SecretsSlotSection>

            {general.length > 0 && (
              <Alert variant="destructive">
                <AlertTitle>
                  {general.length} problem{general.length === 1 ? "" : "s"} outside the form
                </AlertTitle>
                <AlertDescription>
                  <ul className="list-disc pl-4">
                    {general.map((problem) => (
                      <li key={problem}>{problemText(problem)}</li>
                    ))}
                  </ul>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    onClick={() => {
                      setChecked(null);
                      setRecheck((count) => count + 1);
                    }}
                  >
                    Check again
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {(failure !== null || notSent !== null) && (
              <div ref={failureRef}>
                <Alert variant="destructive">
                  <AlertTitle>Setup did not go through</AlertTitle>
                  <AlertDescription className="whitespace-pre-wrap break-words">
                    <div>
                      {failure !== null ? (
                        <CommandNotice error={failure} />
                      ) : (
                        notSent !== null && (
                          <>
                            <span>{notSent.text}</span>
                            {(notSent.items ?? []).length > 0 && (
                              <ul className="list-disc pl-4">
                                {(notSent.items ?? []).map((item) => (
                                  <li key={item}>{item}</li>
                                ))}
                              </ul>
                            )}
                          </>
                        )
                      )}
                    </div>
                  </AlertDescription>
                </Alert>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 border-t pt-5">
              <div className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-xs text-muted-foreground">
                {left.length > 0 ? (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-status-warn">
                    <span>Left:</span>
                    {left.map((row, index) => (
                      <button key={row.id} type="button" className="text-left underline-offset-2 hover:underline" onClick={() => scrollToSection(row.id)}>
                        {row.label} — {row.detail}
                        {index < left.length - 1 ? ";" : "."}
                      </button>
                    ))}
                  </span>
                ) : general.length > 0 ? (
                  <span className="text-destructive">Fix the problems above, then check again.</span>
                ) : current === null ? (
                  <span className="flex items-center gap-2">
                    <Loader2 aria-hidden className="size-3.5 animate-spin" />
                    Checking the config…
                  </span>
                ) : current.failed ? (
                  <span>Couldn't check the config just now; opening the PR checks it again.</span>
                ) : (problems ?? []).length > 0 ? (
                  <span className="text-destructive">Fix the problems above.</span>
                ) : (
                  <span className="flex items-center gap-2 text-status-good">
                    <CheckCircle2 aria-hidden className="size-4 shrink-0" />
                    Ready: the config is valid.
                  </span>
                )}
              </div>
              {/* Held until the check of what the form holds now answers, unless checking failed: opening the PR checks again anyway. */}
              <Button type="submit" disabled={submitting || left.length > 0 || current === null || (!current.failed && (problems ?? []).length > 0)}>
                {submitting && <Loader2 className="animate-spin" />}
                Open setup PR
                {!submitting && <GitPullRequest aria-hidden />}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
