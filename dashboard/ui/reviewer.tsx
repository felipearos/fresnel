/**
 * The reviewer's rules (loggd#3618): whether the panel's findings are posted
 * on pull requests or only recorded, how long a head must sit still before it
 * is reviewed, and how many heads it may review a day.
 *
 * A form over `GET /api/agents/reviewer` and `POST /api/agents/reviewer`, the
 * sentinel's sheet with less in it: the config is edited by
 * `project-config.ts --set-reviewer` and committed onto the base branch, where
 * the reviewer's gate reads it on its next poll, or opened as a PR (#787). A
 * reviewer needs no block, so there is nothing to connect: with none, the form
 * shows the defaults it runs on. The skip lists and the docs pattern stay
 * hand-edited, and the panel of reviewers is `models.json`'s `reviewers`.
 */
import { useEffect, useRef, useState } from "react";
import { CircleAlert, ExternalLink, Info, RotateCcw } from "lucide-react";

import { REVIEWER_RULE_DEFAULTS, type ProposeReviewerResult, type ReviewerMode } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  fieldProblems,
  formFromView,
  formProblems,
  reviewerChangedCount,
  rulesFromForm,
  saveNotice,
  switchRules,
  type ReviewerForm,
  type SaveNotice,
} from "./reviewer-form-model";
import { agentSwitch, killSwitchCopy, rulesSaveCopy, switchNotice } from "./rules-save-model";
import { DirtyNote, FixNote, KillSwitch, ModeCards, RulesLoading, SaveBanner, UnitField, UnitFieldLoading, type ModeOption } from "./rules-ui";
import { CommandNotice, LocalOnlyNote, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { useReviewer, useRulesOnlyRefresh } from "./use-reads";
import { DisabledTip } from "./tip";

const MODES: readonly ModeOption[] = [
  { value: "observe", label: "Observe", hint: "Runs the panel on each pull request and records what it would post. Writes nothing to GitHub." },
  { value: "comment", label: "Comment", hint: "Posts the merged findings as one advisory review with inline P1–P3 comments.", danger: true },
];

const DAILY_CAP = {
  label: "Daily cap",
  unit: "reviews / day",
  hint: "Pull request heads handed to the panel in a day (UTC); each one spends every reviewer's usage.",
  fallback: `${REVIEWER_RULE_DEFAULTS.maxPerDay}`,
} as const;

const SETTLE = {
  label: "Settle time",
  unit: "minutes",
  hint: "A head is reviewed once it has not moved for this long, so a burst of pushes is reviewed once.",
  fallback: `${REVIEWER_RULE_DEFAULTS.settleMinutes}`,
} as const;

const ROUTE = "/api/agents/reviewer";

type Result = { kind: "none" } | { kind: "notice"; notice: SaveNotice } | { kind: "refused"; verb: string; error: CommandError };

export function ReviewerSettings({ onDirtyChange }: { onDirtyChange?: (dirty: number) => void } = {}) {
  const reviewer = useReviewer();
  const refreshCard = useRulesOnlyRefresh("reviewer");
  const read = reviewer.read.state === "loading" ? null : reviewer.read.data;
  const loadError = reviewer.read.state === "error" && reviewer.read.data === null ? reviewer.read.message : null;
  const [draft, setDraft] = useState<ReviewerForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [result, setResult] = useState<Result>({ kind: "none" });
  const proposing = useCommand(ROUTE);

  // The draft follows a new read only where that loses nothing, as the sentinel's sheet does.
  const lastBase = useRef<ReviewerForm | null>(null);
  const sentDraft = useRef<ReviewerForm | null>(null);
  useEffect(() => {
    if (!read) return;
    const next = formFromView(read.rules);
    const before = lastBase.current;
    const saved = sentDraft.current;
    setDraft((prev) =>
      prev === null || (before !== null && reviewerChangedCount(prev, before) === 0) || (saved !== null && reviewerChangedCount(prev, saved) === 0)
        ? next
        : { ...prev, enabled: next.enabled },
    );
    lastBase.current = next;
    sentDraft.current = null;
  }, [read]);

  const base = read ? formFromView(read.rules) : null;
  const dirty = draft && base ? reviewerChangedCount(draft, base) : 0;
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  if (loadError) {
    return (
      <Alert variant="destructive" className="bg-transparent">
        <CircleAlert />
        <AlertTitle>The reviewer's rules could not be read</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap">{loadError}</p>
        </AlertDescription>
      </Alert>
    );
  }

  if (!read || !draft || !base) {
    return (
      <RulesLoading label="Loading the reviewer's rules…">
        <ModeCards id="reviewer-mode" label="What it may do" value="" options={MODES} onChange={() => {}} />
        <UnitFieldLoading {...DAILY_CAP} wide />
        <UnitFieldLoading {...SETTLE} wide />
      </RulesLoading>
    );
  }

  const problems = fieldProblems(draft);
  const problemCount = Object.keys(problems).length;
  const copy = rulesSaveCopy(read.configChanges, read.baseBranch, "reviewer");
  const power = agentSwitch(read.rules, "reviewer", read.configChanges, read.baseBranch);
  const edit = (next: ReviewerForm) => {
    setDraft(next);
    if (!saving && !switching) setResult({ kind: "none" });
  };
  const reread = () => {
    reviewer.reload();
    refreshCard();
  };

  const save = async (rules: unknown, verb: "saved" | "switched", notice: (body: ProposeReviewerResult) => SaveNotice): Promise<boolean> => {
    const sent = await proposing.send<Partial<ProposeReviewerResult>>({ rules });
    if (!sent.ok) {
      setResult(sent.error.kind === "Aborted" ? { kind: "none" } : { kind: "refused", verb, error: sent.error });
      return false;
    }
    const body = sent.value;
    if (body === null || body.outcome === undefined) {
      setResult({ kind: "notice", notice: { tone: "bad", text: `Not ${verb}: the save answered nothing` } });
      return false;
    }
    setResult({ kind: "notice", notice: notice(body as ProposeReviewerResult) });
    return body.outcome !== "refused";
  };

  const commit = async () => {
    const rules = rulesFromForm(draft);
    if (rules === null) {
      setResult({ kind: "notice", notice: { tone: "bad", text: `Not saved: ${formProblems(draft).join("; ")}` } });
      return;
    }
    const submitted = draft;
    setSaving(true);
    const landed = await save(rules, "saved", saveNotice);
    setSaving(false);
    if (landed) {
      sentDraft.current = submitted;
      reread();
    }
  };

  const flip = async (enabled: boolean) => {
    const rules = switchRules(read.rules, enabled);
    if (rules === null) {
      setResult({ kind: "notice", notice: { tone: "bad", text: `Not switched: the reviewer rules on ${read.baseBranch} would be refused; fix them first` } });
      return;
    }
    setSwitching(true);
    const landed = await save(rules, "switched", (body) => switchNotice(body, "reviewer", enabled));
    setSwitching(false);
    if (landed) reread();
  };

  const busy = saving || switching;
  return (
    <div className="space-y-6">
      {result.kind === "notice" && <SaveBanner notice={result.notice} />}
      {result.kind === "refused" && (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>Not {result.verb}</AlertTitle>
          <AlertDescription>
            <CommandNotice error={result.error} />
          </AlertDescription>
        </Alert>
      )}

      {read.pending && (
        <Alert className="bg-transparent">
          <Info />
          <AlertTitle>A rules PR is already open</AlertTitle>
          <AlertDescription>
            <a className="inline-flex items-center gap-1 underline" href={read.pending.url} target="_blank" rel="noreferrer">
              {read.pending.url}
              <ExternalLink className="size-3" />
            </a>
            <p>The form shows the rules on {read.baseBranch}, not the PR's.</p>
          </AlertDescription>
        </Alert>
      )}

      <KillSwitch
        on={power.on}
        copy={killSwitchCopy(power.on, read.configChanges, read.baseBranch)}
        detail={power.on ? `${read.rules?.mode ?? REVIEWER_RULE_DEFAULTS.mode} mode` : undefined}
        busy={switching}
        disabled={saving || proposing.disabled}
        why={proposing.why ?? undefined}
        onSwitch={flip}
      />

      <div className="border-t pt-4 text-xs font-medium text-muted-foreground">Rules · saved with the button below</div>

      <ModeCards
        id="reviewer-mode"
        label="What it may do"
        value={draft.mode}
        options={MODES}
        error={problems.mode}
        onChange={(mode) => edit({ ...draft, mode: mode as ReviewerMode })}
      />

      <UnitField id="reviewer-max-per-day" {...DAILY_CAP} wide value={draft.maxPerDay} error={problems.maxPerDay} onChange={(maxPerDay) => edit({ ...draft, maxPerDay })} />

      <UnitField
        id="reviewer-settle"
        {...SETTLE}
        wide
        value={draft.settleMinutes}
        error={problems.settleMinutes}
        onChange={(settleMinutes) => edit({ ...draft, settleMinutes })}
      />

      <div className="flex gap-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <p>
          {copy.hint} Which models review is the <code>reviewers</code> list in <code>models.json</code>; drafts, Renovate and Dependabot bumps
          and docs-only diffs are skipped.
        </p>
      </div>

      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
        <DisabledTip why={proposing.why} disabled={dirty === 0 || problemCount > 0 || busy || proposing.disabled}>
          <Button size="sm" disabled={dirty === 0 || problemCount > 0 || busy || proposing.disabled} onClick={commit}>
            {saving ? copy.busy : copy.button}
          </Button>
        </DisabledTip>
        <LocalOnlyNote route={ROUTE} />
        <Button
          size="sm"
          variant="ghost"
          disabled={dirty === 0 || busy}
          onClick={() => {
            setDraft(base);
            setResult({ kind: "none" });
          }}
        >
          <RotateCcw />
          Reset
        </Button>
        <FixNote count={problemCount} />
        <DirtyNote dirty={dirty} />
      </div>
    </div>
  );
}
