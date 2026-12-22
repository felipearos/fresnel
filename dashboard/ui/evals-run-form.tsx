/**
 * The Run screen's New run form (#801), split out of `evals.tsx` in the Evals
 * UX pass: the source, the arms, the folded Judging & limits, the estimate as
 * figures and Start / Add to inbox. Each arm and judge field says its own
 * problem beside it; the overlay and judge model are picked from what earlier
 * runs used. Every decision is in `evals-model.ts`.
 */
import { ChevronRight, Plus, X } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { EvalInboxWriteResult, EvalSetView, EvalsView, EvalStartResult } from "../contracts";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import {
  armProblems,
  buildPlan,
  defaultForm,
  estimate,
  estimateChips,
  hasFieldProblems,
  judgeFamilies,
  judgeProblems,
  judgingSummary,
  knownJudgeModels,
  knownOverlays,
  MAX_ARMS,
  MAX_CLERK_CAP,
  MAX_TRIAL_MINUTES,
  MIN_TRIAL_MINUTES,
  restoreForm,
  setShortVersion,
  setTagsOffered,
  slugArmName,
  type RunForm,
} from "./evals-model";
import { Quiet } from "./label";
import { Loading, SkeletonLines } from "./loading";
import { DisabledTip, Tip } from "./tip";

export const Field = ({ label, children, className, problem }: { label: string; children: React.ReactNode; className?: string; problem?: string }) => (
  <label className={cn("flex flex-col gap-1 text-xs text-muted-foreground", className)}>
    <span>{label}</span>
    {children}
    {problem !== undefined && <span className="text-status-warn">{problem}</span>}
  </label>
);

/** Where a project's Run form is kept across reloads, one per project. */
const formKey = (project: string | null): string => `ralph.evals.form.${project ?? "_"}`;

function loadForm(project: string | null, fallback: RunForm): RunForm {
  try {
    const raw = localStorage.getItem(formKey(project));
    return raw === null ? fallback : restoreForm(JSON.parse(raw), fallback);
  } catch {
    // Storage blocked or a value that is not JSON: the form opens fresh.
    return fallback;
  }
}

function saveForm(project: string | null, form: RunForm): void {
  try {
    localStorage.setItem(formKey(project), JSON.stringify(form));
  } catch {
    // Storage blocked or full: the form just does not survive a reload.
  }
}

/** The test set's controls: which cases a set run replays, and the set's version. */
function SetControls({ form, setView, set }: { form: RunForm; setView: EvalSetView | null; set: (patch: Partial<RunForm>) => void }) {
  // `setView` is null while the set is read: the Cases choice needs only the
  // form, so it draws at once and placeholders hold the set's version and rows.
  const tags = setView === null ? [] : setTagsOffered(setView.cases);
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Cases" className="sm:w-56">
          <Select value={form.setMode} onValueChange={(value) => set({ setMode: value as RunForm["setMode"] })}>
            <SelectTrigger aria-label="Cases"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All active cases</SelectItem>
              <SelectItem value="tags">By tag</SelectItem>
              <SelectItem value="subset">Hand-picked</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        {setView === null ? (
          <Loading label="Reading the test set…" className="pb-2.5">
            <Skeleton className="h-3.5 w-32" />
          </Loading>
        ) : (
          <span className="pb-2 text-xs text-muted-foreground">Set <span className="font-mono">{setShortVersion(setView.version)}</span> · {setView.cases.length} case{setView.cases.length === 1 ? "" : "s"}</span>
        )}
      </div>
      {setView === null && form.setMode !== "all" && <SkeletonLines count={3} />}
      {setView !== null && setView.problem !== null && <p className="font-mono text-xs break-all text-status-warn">{setView.problem}</p>}
      {setView !== null && form.setMode === "tags" && (
        tags.length === 0 ? <Quiet>No case carries a tag.</Quiet> : (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <Button key={tag} size="xs" variant={form.setTags.includes(tag) ? "default" : "outline"} aria-pressed={form.setTags.includes(tag)} onClick={() => set({ setTags: toggle(form.setTags, tag) })}>
                {tag}
              </Button>
            ))}
          </div>
        )
      )}
      {setView !== null && form.setMode === "subset" && (
        <ul className="max-h-72 space-y-1 overflow-y-auto">
          {setView.cases.map((entry) => {
            const retired = entry.status === "retired";
            return (
              <li key={entry.id}>
                <label className={cn("flex flex-wrap items-baseline gap-x-2 text-sm", retired && "text-muted-foreground")}>
                  <input type="checkbox" disabled={retired} checked={!retired && form.setCases.includes(entry.id)} onChange={() => set({ setCases: toggle(form.setCases, entry.id) })} />
                  <span>{entry.title}</span>
                  <span className="font-mono text-xs text-muted-foreground">{entry.id}</span>
                  {entry.tags.map((tag) => <Badge key={tag} variant="outline" className="text-[10px]">{tag}</Badge>)}
                  {entry.status !== "active" && <Badge variant="secondary" className="text-[10px]">{entry.status}</Badge>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const NO_OVERLAY = "__none";
const OTHER_OVERLAY = "__other";

/**
 * An arm's prompt overlay: a pick among the overlays earlier runs used, None,
 * or Other path… for a new one, typed. With no overlay used yet it is the
 * typed field alone. A typed path that matches a known one shows as picked.
 */
function OverlayField({ value, known, problem, label, onChange }: {
  value: string;
  known: ReturnType<typeof knownOverlays>;
  problem: string | undefined;
  label: string;
  onChange: (overlay: string) => void;
}) {
  // Only an "Other path…" pick with nothing typed yet needs remembering; a typed path that is not
  // a known one reads as Other on its own, so the picker follows the runs list as it refreshes.
  const [otherPicked, setOtherPicked] = useState(false);
  const typing = otherPicked || (value.trim() !== "" && !known.some((entry) => entry.path === value.trim()));
  const input = <Input value={value} placeholder="/home/…/overlays/short-coder" aria-label={label} onChange={(event) => onChange(event.target.value)} />;
  if (known.length === 0) return <Field label="Prompt overlay (optional)" problem={problem}>{input}</Field>;
  const picked = typing ? OTHER_OVERLAY : value.trim() === "" ? NO_OVERLAY : value.trim();
  return (
    <Field label="Prompt overlay (optional)" problem={problem}>
      <Select
        value={picked}
        onValueChange={(choice) => {
          setOtherPicked(choice === OTHER_OVERLAY);
          onChange(choice === NO_OVERLAY || choice === OTHER_OVERLAY ? "" : choice);
        }}
      >
        <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_OVERLAY}>None</SelectItem>
          {known.map((entry) => (
            <SelectItem key={entry.path} value={entry.path}>
              {entry.name} <span className="text-muted-foreground">· used in {entry.run}</span>
            </SelectItem>
          ))}
          <SelectItem value={OTHER_OVERLAY}>Other path…</SelectItem>
        </SelectContent>
      </Select>
      {typing && input}
    </Field>
  );
}

export function RunFormCard({ view, setView, project, onStarted, onOpenRun }: {
  view: EvalsView | null;
  setView: EvalSetView | null;
  project: string | null;
  onStarted: () => void;
  /** Scrolls to a run's card once the refreshed list draws it. */
  onOpenRun: (id: string) => void;
}) {
  const start = useCommand("/api/evals/start");
  const add = useCommand("/api/evals/inbox/add");
  const modelsId = useId();
  const [reason, setReason] = useState("");
  const [inboxOpen, setInboxOpen] = useState(false);
  const [form, setForm] = useState<RunForm>(() => loadForm(project, defaultForm(view)));
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const [open, setOpen] = useState(true);
  // Ticket and repo are rarely set: folded unless the saved form already holds one.
  const [prDetails, setPrDetails] = useState(() => form.ticket.trim() !== "" || form.repo.trim() !== "");
  const set = (patch: Partial<RunForm>) => setForm((current) => ({ ...current, ...patch }));
  // Saved only once the view is in: a form seeded before it holds fallback
  // defaults, and storing those would outlive the view's own on every reload.
  useEffect(() => { if (view !== null) saveForm(project, form); }, [view, project, form]);
  const clerks = view?.clerks ?? [];
  // A form on "clerk" against a view with no clerks falls back to PRs, and an
  // unset clerk (the form was built before the view arrived) to the first
  // one: the plan is built from this resolved form, so what is shown is sent.
  const source = form.source === "clerk" ? (clerks.length > 0 ? "clerk" : "pr") : form.source;
  const effective: RunForm = { ...form, source, clerk: form.clerk === "" ? (clerks[0] ?? "") : form.clerk };
  const clerkRepos = view?.clerkRepos ?? [];
  const built = buildPlan(effective, clerkRepos, setView);
  const cost = estimate(effective, view?.history ?? null, setView?.cases ?? []);
  const chips = estimateChips(effective, view?.history ?? null, setView?.cases ?? []);
  const lineups = ["live", ...(view?.lineups ?? [])];
  const overlays = knownOverlays(view);
  const models = knownJudgeModels(view);
  // Before the view is in, the families an older harness offered (the form's own fallback judge is on claude).
  const judgeRunners = view?.defaults.judgeRunners ?? ["claude", "codex"];
  const armIssues = armProblems(form.arms);
  // Checked against the harness's runners only once its view is in; the fallback list above is a guess.
  const judgeIssues = judgeProblems(form.judges, view?.defaults.judgeRunners ?? null);
  const fieldProblem = hasFieldProblems(armIssues) || hasFieldProblems(judgeIssues);
  // Judging opens by itself when a judge field is the reason Start is off, and stays open once it
  // has: deriving it per render would fold it shut (and drop the focused input) on the keystroke that fixes the field.
  const [judgingOpen, setJudgingOpen] = useState(false);
  const judgeProblem = hasFieldProblems(judgeIssues);
  useEffect(() => { if (judgeProblem) setJudgingOpen(true); }, [judgeProblem]);
  const setArm = (index: number, patch: Partial<RunForm["arms"][number]>) => set({ arms: form.arms.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) });
  const setJudge = (index: number, patch: Partial<RunForm["judges"][number]>) => set({ judges: form.judges.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) });
  // Why Start is off, said before anyone clicks: a field's own problem is beside it, the rest here.
  // A field's problem holds Start and the Inbox even when the plan builds: a judge on a family
  // this harness lacks builds, and only the harness would refuse it.
  const ready = built.ok && !fieldProblem;
  const blocker = ready ? null : fieldProblem ? "Fix the fields marked above." : built.ok ? null : built.why;
  const emptyPrs = source === "pr" && form.prs.trim() === "";

  const submit = async (): Promise<void> => {
    setNotice(null);
    if (!built.ok || !ready) return;
    const result = await start.send<EvalStartResult>({ plan: built.plan });
    onStarted();
    if (!result.ok) setNotice(<CommandNotice error={result.error} />);
    else if (result.value !== null && !result.value.ok) setNotice(<span>Not started: {result.value.why}</span>);
    else if (result.value?.ok) {
      setNotice(<span className="text-status-good">Started {result.value.id}.</span>);
      // The form folds so the new card is what shows; the jump waits for the refreshed list to draw it.
      setOpen(false);
      onOpenRun(result.value.id);
    } else setNotice(<span className="text-status-good">Sent. The run shows below once the machine takes it.</span>);
  };

  // Puts the plan in the Inbox (#872) for later; it starts nothing.
  const addToInbox = async (): Promise<void> => {
    setNotice(null);
    if (!built.ok || !ready) return;
    const why = reason.trim();
    const result = await add.send<EvalInboxWriteResult>(why === "" ? { plan: built.plan } : { plan: built.plan, reason: why });
    if (!result.ok) setNotice(<CommandNotice error={result.error} />);
    else if (result.value !== null && !result.value.ok) setNotice(<span>Not added: {result.value.why}</span>);
    else {
      setReason("");
      setInboxOpen(false);
      setNotice(<span className="text-status-good">Added to the inbox. It waits there until you start it.</span>);
    }
  };

  if (!open) {
    return (
      <Card className="gap-2 py-3 shadow-none">
        <CardContent className="flex flex-wrap items-center gap-3 px-5">
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Plus /> New run</Button>
          {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        {source === "set" ? (
          <>
            <CardTitle className="text-sm">New run over the test set</CardTitle>
            <p className="text-xs text-muted-foreground">
              Each arm replays every selected case from its merge-base as one sandboxed coder iteration. Nothing is pushed or published.
            </p>
          </>
        ) : source === "clerk" ? (
          <>
            <CardTitle className="text-sm">New backtest on a clerk's person tickets</CardTitle>
            <p className="text-xs text-muted-foreground">
              Each arm replays up to the cap of the tickets the clerk handed to a person, each from its merge-base. Nothing is pushed or published.
            </p>
          </>
        ) : (
          <>
            <CardTitle className="text-sm">New A/B on a merged PR</CardTitle>
            <p className="text-xs text-muted-foreground">
              Each arm replays the PR's ticket from its merge-base as one sandboxed coder iteration, with the same simulated review rounds. Nothing is pushed or published.
            </p>
          </>
        )}
      </CardHeader>
      <CardContent className="space-y-4 px-5">
        <div className="sm:w-72">
          <Field label="Source">
            <Select value={source} onValueChange={(value) => set({ source: value as RunForm["source"] })}>
              <SelectTrigger aria-label="Source"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pr">Merged PRs</SelectItem>
                {clerks.length > 0 && <SelectItem value="clerk">A clerk's person tickets</SelectItem>}
                <SelectItem value="set">Test set</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
        {source === "set" ? (
          <SetControls form={form} setView={setView} set={set} />
        ) : source === "clerk" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Clerk">
              <Select value={effective.clerk} onValueChange={(clerk) => set({ clerk })}>
                <SelectTrigger aria-label="Clerk"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {clerks.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Tickets (cap)">
              <Input type="number" min={1} max={MAX_CLERK_CAP} value={form.cap} onChange={(event) => set({ cap: Number(event.target.value) })} />
            </Field>
            <Field label="Since (optional)">
              <Input type="date" value={form.since} onChange={(event) => set({ since: event.target.value })} />
            </Field>
            {clerkRepos.map((repo) => (
              <div key={repo} className="sm:col-span-3">
                <Field label={`Checkout of ${repo}`}>
                  <Input
                    value={form.checkouts[repo] ?? ""}
                    placeholder={`/home/…/${repo.split("/").pop() ?? repo}`}
                    onChange={(event) => set({ checkouts: { ...form.checkouts, [repo]: event.target.value } })}
                  />
                </Field>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2">
            <Field label="Merged PRs" className="sm:w-72">
              <Input value={form.prs} placeholder="2731, 2740" onChange={(event) => set({ prs: event.target.value })} />
            </Field>
            {prDetails ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Ticket (empty: the issue the PR closes)">
                  <Input value={form.ticket} placeholder="#2702 or OA-12" onChange={(event) => set({ ticket: event.target.value })} />
                </Field>
                <Field label="Repo (empty: the project's)">
                  <Input value={form.repo} placeholder="owner/name" onChange={(event) => set({ repo: event.target.value })} />
                </Field>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                One ticket's PRs. The ticket and repo are read from the PR ·{" "}
                <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setPrDetails(true)}>Set them</button>
              </p>
            )}
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Arms</p>
          {form.arms.map((arm, index) => (
            <div key={index} className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[10rem_12rem_1fr_auto]">
              <Field label="Name" problem={armIssues[index]?.name}>
                <Input value={arm.name} aria-invalid={armIssues[index]?.name !== undefined} onChange={(event) => setArm(index, { name: slugArmName(event.target.value) })} />
              </Field>
              <Field label="Lineup">
                <Select value={arm.lineup} onValueChange={(lineup) => setArm(index, { lineup })}>
                  <SelectTrigger aria-label={`${arm.name} lineup`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {lineups.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <OverlayField
                value={arm.overlay}
                known={overlays}
                problem={armIssues[index]?.overlay}
                label={`${arm.name} prompt overlay`}
                onChange={(overlay) => setArm(index, { overlay })}
              />
              <Button variant="ghost" size="icon-sm" className="mt-5" aria-label={`Remove arm ${arm.name}`} disabled={form.arms.length === 1} onClick={() => set({ arms: form.arms.filter((_, at) => at !== index) })}>
                <X />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="xs" disabled={form.arms.length >= MAX_ARMS} onClick={() => set({ arms: [...form.arms, { name: `arm-${form.arms.length + 1}`, lineup: "live", overlay: "" }] })}>
            <Plus /> Arm
          </Button>
        </div>

        <Collapsible open={judgingOpen || judgeProblem} onOpenChange={setJudgingOpen}>
          <CollapsibleTrigger className="group flex items-center gap-1.5 text-xs">
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
            <span className="font-medium text-muted-foreground">Judging &amp; limits</span>
            <span className="text-muted-foreground">{judgingSummary(form)}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 pt-3">
            <div className="space-y-2">
              <datalist id={modelsId}>{models.map((model) => <option key={model} value={model} />)}</datalist>
              {form.judges.map((judge, index) => (
                <div key={index} className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[8rem_1fr_10rem_auto]">
                  <Field label="Family" problem={judgeIssues[index]?.runner}>
                    <Select value={judge.runner} onValueChange={(runner) => setJudge(index, { runner })}>
                      <SelectTrigger aria-invalid={judgeIssues[index]?.runner !== undefined}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {judgeFamilies(judgeRunners, judge.runner).map((family) => <SelectItem key={family.value} value={family.value}>{family.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Model" problem={judgeIssues[index]?.model}>
                    <Input list={modelsId} value={judge.model} aria-invalid={judgeIssues[index]?.model !== undefined} onChange={(event) => setJudge(index, { model: event.target.value })} />
                  </Field>
                  <Field label="Name (optional)" problem={judgeIssues[index]?.name}>
                    <Input value={judge.name} onChange={(event) => setJudge(index, { name: event.target.value })} />
                  </Field>
                  <Button variant="ghost" size="icon-sm" className="mt-5" aria-label="Remove judge" disabled={form.judges.length === 1} onClick={() => set({ judges: form.judges.filter((_, at) => at !== index) })}>
                    <X />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="xs" onClick={() => set({ judges: [...form.judges, { name: "", runner: "claude", model: "" }] })}>
                <Plus /> Judge
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:w-96">
              <Field label="Repeats when arms disagree">
                <Select value={String(form.repeats)} onValueChange={(value) => set({ repeats: Number(value) })}>
                  <SelectTrigger aria-label="Repeats"><SelectValue /></SelectTrigger>
                  <SelectContent>{[0, 1, 2, 3].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="Trial cap (minutes)">
                <Input
                  type="number"
                  min={MIN_TRIAL_MINUTES}
                  max={MAX_TRIAL_MINUTES}
                  value={Number.isNaN(form.trialMinutes) ? "" : form.trialMinutes}
                  // Clamped on blur, not per keystroke, so 120 can be typed through 1 and 12; the plan refuses what is still out of range.
                  onChange={(event) => set({ trialMinutes: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
                  onBlur={() => set({ trialMinutes: Number.isNaN(form.trialMinutes) ? 90 : Math.min(MAX_TRIAL_MINUTES, Math.max(MIN_TRIAL_MINUTES, Math.round(form.trialMinutes))) })}
                />
              </Field>
            </div>
          </CollapsibleContent>
        </Collapsible>

        <Tip content={cost.text}>
          <div className="space-y-1">
            <div className="flex flex-wrap gap-1.5">
              {chips.map((chip) => <span key={chip} className="rounded-md border px-2 py-0.5 text-xs tabular-nums">{chip}</span>)}
            </div>
            <p className="text-[11px] text-muted-foreground">Trials wait for the live loops' host lease and a Claude window under the usage guard; the range runs to every repeat.</p>
          </div>
        </Tip>
        {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
        <div className="flex flex-wrap items-center gap-3">
          <DisabledTip why={start.why ?? blocker} disabled={!ready || start.disabled || start.pending}>
            <Button size="sm" disabled={!ready || start.disabled || start.pending} onClick={() => void submit()}>
              {start.queued ? "Waiting for the machine…" : start.pending ? "Starting…" : "Start"}
            </Button>
          </DisabledTip>
          {!inboxOpen && (
            <DisabledTip why={add.why ?? blocker} disabled={!ready || add.disabled}>
              <Tip content="Keep this plan in the Inbox to start later">
                <Button size="sm" variant="outline" disabled={!ready || add.disabled} onClick={() => setInboxOpen(true)}>
                  Add to inbox…
                </Button>
              </Tip>
            </DisabledTip>
          )}
          {blocker !== null && <span className={cn("text-xs", emptyPrs ? "text-muted-foreground" : "text-status-warn")}>{blocker}</span>}
          {start.why !== null && <span className="text-xs text-muted-foreground">{start.why}</span>}
        </div>
        {inboxOpen && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border p-2">
            <Input className="h-8 max-w-72 text-xs" placeholder="Why (optional)" aria-label="Why add to the inbox" value={reason} autoFocus onChange={(event) => setReason(event.target.value)} />
            <Button size="sm" variant="outline" disabled={!ready || add.disabled || add.pending} onClick={() => void addToInbox()}>
              {add.queued ? "Waiting for the machine…" : add.pending ? "Adding…" : "Add"}
            </Button>
            <Button size="sm" variant="ghost" disabled={add.pending} onClick={() => setInboxOpen(false)}>Cancel</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
