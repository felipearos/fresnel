/**
 * The reviewer's rules (loggd#3618): whether the panel's findings are posted
 * on pull requests or only recorded, how long a head must sit still before it
 * is reviewed, how many heads it may review a day, and which pull requests it
 * skips (authors, head branch prefixes, docs-only diffs, #293, and tests-only
 * ones, #1425).
 *
 * A form over `GET /api/agents/reviewer` and `POST /api/agents/reviewer`, the
 * sentinel's sheet with less in it: the config is edited by
 * `project-config.ts --set-reviewer` and committed onto the base branch, where
 * the reviewer's gate reads it on its next poll, or opened as a PR (#787). A
 * reviewer needs no block, so there is nothing to connect: with none, the form
 * shows the defaults it runs on. The panel of reviewers is `models.json`'s
 * `reviewers`.
 */
import { useEffect } from "react";
import { CircleAlert, ExternalLink, Info, RotateCcw } from "lucide-react";

import { REVIEWER_RULE_DEFAULTS, type ReviewerMode } from "../../loop/reviewer-rules";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { fieldProblems, reviewerFields, reviewerSwitchSettle, switchRules, type ReviewerForm } from "./reviewer-form-model";
import { agentSwitch, killSwitchCopy, rulesSaveCopy } from "./rules-save-model";
import { DirtyNote, FixNote, KillSwitch, ModeCards, RulesLoading, SaveBanner, UnitField, UnitFieldLoading, type ModeOption } from "./rules-ui";
import { CommandNotice, LocalOnlyNote, useCommand } from "./command";
import { useFormDraft } from "./form-draft";
import { useReviewer, useRulesOnlyRefresh } from "./use-reads";
import { DisabledTip } from "./tip";

const MODES: readonly ModeOption[] = [
  { value: "observe", label: "Observe", hint: "Runs the panel on each pull request and records what it would post. Writes nothing to GitHub." },
  { value: "comment", label: "Comment", hint: "Posts the merged findings as one advisory review. Files a ticket for a P1, unless OpenCode alone reported it, and for a P2 two reviewers agree on.", danger: true },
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

const SKIP_AUTHORS = {
  label: "Skipped authors",
  hint: "Pull requests by these authors are never reviewed. One per line.",
} as const;

const SKIP_PREFIXES = {
  label: "Skipped branch prefixes",
  hint: "Pull requests whose head branch starts with one of these are never reviewed. One per line.",
} as const;

const DOCS_PATTERN = {
  label: "Docs pattern",
  hint: "A regular expression over a changed path: a diff that changes only matching paths is skipped.",
} as const;

const TESTS_PATTERN = {
  label: "Tests pattern",
  hint: "A regular expression over a changed path: a diff that changes only matching paths, or those and docs, is skipped.",
} as const;

const ROUTE = "/api/agents/reviewer";

/** A one-entry-per-line list, its own problem under it in place of the hint, as `UnitField` does. */
function ListField({ id, label, hint, value, error, onChange }: { id: string; label: string; hint: string; value: string; error?: string; onChange: (value: string) => void }) {
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        rows={4}
        className="max-w-md font-mono text-xs"
        value={value}
        aria-invalid={error !== undefined}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={hintId} className={cn("text-xs", error ? "text-status-bad" : "text-muted-foreground")}>
        {error ?? hint}
      </p>
    </div>
  );
}

/** The docs or tests pattern: a text input, since a regular expression is no number. */
function PatternField({ id, label, hint, value, error, onChange }: { id: string; label: string; hint: string; value: string; error?: string; onChange: (value: string) => void }) {
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        className="max-w-md font-mono text-xs"
        spellCheck={false}
        value={value}
        aria-invalid={error !== undefined}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={hintId} className={cn("text-xs", error ? "text-status-bad" : "text-muted-foreground")}>
        {error ?? hint}
      </p>
    </div>
  );
}

export function ReviewerSettings({ onDirtyChange }: { onDirtyChange?: (dirty: number) => void } = {}) {
  const reviewer = useReviewer();
  const refreshCard = useRulesOnlyRefresh("reviewer");
  const read = reviewer.read.state === "loading" ? null : reviewer.read.data;
  const loadError = reviewer.read.state === "error" && reviewer.read.data === null ? reviewer.read.message : null;
  const proposing = useCommand(ROUTE);
  // A save can change both the sheet's read and the agent card's rules-only read.
  const reread = () => {
    reviewer.reload();
    refreshCard();
  };
  // The draft's life (seed, rebase, dirty count, save, settle) is the session's.
  const { state, session } = useFormDraft(reviewerFields, reviewer.read, proposing, reread);
  const { draft, base, dirty, outcome } = state;
  const saving = state.busy === "save";
  const switching = state.busy === "switched";
  const busy = state.busy !== null;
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
  const edit = (next: ReviewerForm) => session.edit(next);

  const flip = async (enabled: boolean) => {
    const rules = switchRules(read.rules, enabled);
    if (rules === null) {
      session.refused("switched", { tone: "bad", text: `Not switched: the reviewer rules on ${read.baseBranch} would be refused; fix them first` });
      return;
    }
    await session.sendOther("switched", { rules }, reviewerSwitchSettle(enabled));
  };

  return (
    <div className="space-y-6">
      {outcome?.kind === "notice" && <SaveBanner notice={outcome.notice} />}
      {outcome?.kind === "refused" && (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>Not {outcome.verb}</AlertTitle>
          <AlertDescription>
            <CommandNotice error={outcome.error} />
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

      <ListField
        id="reviewer-skip-authors"
        {...SKIP_AUTHORS}
        value={draft.skipAuthors}
        error={problems.skipAuthors}
        onChange={(skipAuthors) => edit({ ...draft, skipAuthors })}
      />

      <ListField
        id="reviewer-skip-prefixes"
        {...SKIP_PREFIXES}
        value={draft.skipBranchPrefixes}
        error={problems.skipBranchPrefixes}
        onChange={(skipBranchPrefixes) => edit({ ...draft, skipBranchPrefixes })}
      />

      <PatternField
        id="reviewer-docs-pattern"
        {...DOCS_PATTERN}
        value={draft.docsPattern}
        error={problems.docsPattern}
        onChange={(docsPattern) => edit({ ...draft, docsPattern })}
      />

      <PatternField
        id="reviewer-tests-pattern"
        {...TESTS_PATTERN}
        value={draft.testsPattern}
        error={problems.testsPattern}
        onChange={(testsPattern) => edit({ ...draft, testsPattern })}
      />

      <div className="flex gap-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <p>
          {copy.hint} Which models review is the <code>reviewers</code> list in <code>models.json</code>; drafts are always skipped.
        </p>
      </div>

      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
        <DisabledTip why={proposing.why} disabled={dirty === 0 || problemCount > 0 || busy || proposing.disabled}>
          <Button size="sm" disabled={dirty === 0 || problemCount > 0 || busy || proposing.disabled} onClick={() => void session.save()}>
            {saving ? copy.busy : copy.button}
          </Button>
        </DisabledTip>
        <LocalOnlyNote route={ROUTE} />
        <Button
          size="sm"
          variant="ghost"
          disabled={dirty === 0 || busy}
          onClick={() => session.reset()}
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
