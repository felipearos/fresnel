/**
 * The verifier's rules: how long it watches a merge, when it checks in, what
 * counts as a regression and what it may do about one.
 *
 * A form over `GET /api/agents/verifier` and `POST /api/agents/verifier`, the
 * latter sent through the command module. A save never writes a working
 * tree: the config is edited by `project-config.ts --set-verifier` and
 * committed onto the base branch, where the verifier reads it on its next
 * poll — or, when the project asks for PRs (`configChanges: "pr"`) or that
 * push is refused, opened as a PR that applies once merged (#787). The form's
 * checks are `verifier-model.ts`'s copy of the harness's, so Save is only
 * offered for rules the save would accept.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, CircleAlert, ExternalLink, Info, RotateCcw } from "lucide-react";

import { VERIFIER_RULE_DEFAULTS, type ProposeVerifierResult, type VerifierMode } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  VERIFIER_PRESETS,
  applyVerifierPreset,
  fieldProblems,
  formFromView,
  formProblems,
  rulesFromForm,
  saveNotice,
  switchRules,
  verifierChangedCount,
  verifierPresetOf,
  verifierPresetSummary,
  type SaveNotice,
  type VerifierForm,
} from "./verifier-model";
import { agentSwitch, killSwitchCopy, rulesSaveCopy, switchNotice } from "./rules-save-model";
import { DirtyNote, FixNote, KillSwitch, ModeCards, RulesLoading, SaveBanner, SensitivityControl, SensitivityLoading, UnitField, type ModeOption } from "./rules-ui";
import { ConnectPanel } from "./connect-panel";
import { CommandNotice, LocalOnlyNote, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { useVerifier, useRulesOnlyRefresh } from "./use-reads";
import { DisabledTip } from "./tip";

const MODES: readonly ModeOption[] = [
  { value: "observe", label: "Observe", hint: "Records each verdict and acts on none of them." },
  { value: "report", label: "Report", hint: "Files tickets; a revert verdict becomes a high-priority ticket." },
  { value: "act", label: "Act", hint: "Acts on verdicts, including reverting a merge that broke production.", danger: true },
];

/** What the banner at the top shows: the last save's or switch's answer. */
type Result = { kind: "none" } | { kind: "notice"; notice: SaveNotice } | { kind: "refused"; verb: string; error: CommandError };

export function VerifierSettings({ loop = null, onDirtyChange }: { loop?: string | null; onDirtyChange?: (dirty: number) => void } = {}) {
  // The read goes through the store (#614); the proposal goes through the command module (#621).
  const verifier = useVerifier();
  // The agent card's Off line reads the rules alone (#65); a save re-reads it too.
  const refreshCard = useRulesOnlyRefresh("verifier");
  const read = verifier.read.state === "loading" ? null : verifier.read.data;
  // Only a read that never landed replaces the form: a failed re-read after a save keeps it.
  const loadError = verifier.read.state === "error" && verifier.read.data === null ? verifier.read.message : null;
  const [draft, setDraft] = useState<VerifierForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [result, setResult] = useState<Result>({ kind: "none" });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const proposing = useCommand("/api/agents/verifier");

  // The draft follows each new read only where that loses nothing: a draft
  // still equal to the last read, or to the rules a save just sent, is
  // replaced; one with edits since keeps them and takes only `enabled` from
  // the read, so a kill switch flipped meanwhile neither wipes the edits nor is
  // undone by their later Save. Judged against what was sent, not a flag, so
  // a re-read that fails (and never fires this) cannot leave a later read
  // free to replace edits made after it.
  const lastBase = useRef<VerifierForm | null>(null);
  const sentDraft = useRef<VerifierForm | null>(null);
  useEffect(() => {
    if (!read) return;
    const next = formFromView(read.rules);
    const before = lastBase.current;
    const saved = sentDraft.current;
    setDraft((prev) =>
      prev === null || (before !== null && verifierChangedCount(prev, before) === 0) || (saved !== null && verifierChangedCount(prev, saved) === 0)
        ? next
        : { ...prev, enabled: next.enabled },
    );
    lastBase.current = next;
    sentDraft.current = null;
  }, [read]);

  const base = read ? formFromView(read.rules) : null;
  const dirty = draft && base && read?.configured ? verifierChangedCount(draft, base) : 0;
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  if (loadError) {
    return (
      <Alert variant="destructive" className="bg-transparent">
        <CircleAlert />
        <AlertTitle>The verifier's rules could not be read</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap">{loadError}</p>
        </AlertDescription>
      </Alert>
    );
  }

  // The form's own fields at once, disabled; only what the read says is a placeholder.
  if (!read || !draft || !base) {
    return (
      <RulesLoading label="Loading the verifier's rules…">
        <ModeCards id="verifier-mode" label="What it may do" value="" options={MODES} onChange={() => {}} />
        <SensitivityLoading />
        <section className="space-y-2">
          <h3 className="text-sm font-medium">What it follows</h3>
          {["Follow loop PRs", "Follow human PRs"].map((label) => (
            <div key={label} className="flex items-center gap-3">
              <Skeleton className="size-4 shrink-0 rounded-[4px]" />
              <span className="text-sm">{label}</span>
            </div>
          ))}
        </section>
      </RulesLoading>
    );
  }

  if (!read.configured) {
    return (
      <ConnectPanel
        owner="verifier"
        loop={loop}
        baseBranch={read.baseBranch}
        pending={read.pending}
        command={proposing}
        route="/api/agents/verifier"
        onDirtyChange={onDirtyChange}
        onSent={() => {
          verifier.reload();
          refreshCard();
        }}
      />
    );
  }

  const problems = fieldProblems(draft);
  const problemCount = Object.keys(problems).length;
  const copy = rulesSaveCopy(read.configChanges, read.baseBranch, "verifier");
  const power = agentSwitch(read.rules, "verifier", read.configChanges, read.baseBranch);
  const preset = verifierPresetOf(draft);
  // A problem in a folded field opens the fold: an error nobody can see is no help.
  const advancedProblem = ["windowHours", "checkIns", "rateFactor", "minEvents", "minUsers"].some((key) => key in problems);
  const edit = (next: VerifierForm) => {
    setDraft(next);
    if (!saving && !switching) setResult({ kind: "none" });
  };
  const editRevert = (patch: Partial<VerifierForm["revert"]>) => edit({ ...draft, revert: { ...draft.revert, ...patch } });
  const editFollow = (patch: Partial<VerifierForm["follow"]>) => edit({ ...draft, follow: { ...draft.follow, ...patch } });
  const reread = () => {
    verifier.reload();
    refreshCard();
  };

  const commit = async () => {
    const rules = rulesFromForm(draft);
    if (rules === null) {
      // Save is offered only without field problems; should the two checks ever part, say so rather than do nothing.
      setResult({ kind: "notice", notice: { tone: "bad", text: `Not saved: ${formProblems(draft).join("; ")}` } });
      return;
    }
    const submitted = draft;
    setSaving(true);
    const sent = await proposing.send<Partial<ProposeVerifierResult>>({ rules });
    setSaving(false);
    if (!sent.ok) {
      setResult(sent.error.kind === "Aborted" ? { kind: "none" } : { kind: "refused", verb: "saved", error: sent.error });
      return;
    }
    const body = sent.value;
    if (body === null || body.outcome === undefined) {
      setResult({ kind: "notice", notice: { tone: "bad", text: "Not saved: the save answered nothing" } });
      return;
    }
    setResult({ kind: "notice", notice: saveNotice(body as ProposeVerifierResult) });
    // Re-read, so committed rules show as the base branch's, and a PR just
    // opened shows as pending so the next save is not offered as if none were.
    // The saved draft is done with: the read replaces it.
    if (body.outcome !== "refused") {
      sentDraft.current = submitted;
      reread();
    }
  };

  // The switch saves at once (#789), through the same route as the rules: the
  // base branch's rules with only `enabled` changed, never the form's draft.
  const flip = async (enabled: boolean) => {
    const rules = switchRules(read.rules, enabled);
    if (rules === null) {
      setResult({ kind: "notice", notice: { tone: "bad", text: "Not switched: the verifier rules on " + read.baseBranch + " would be refused; fix them first" } });
      return;
    }
    setSwitching(true);
    const sent = await proposing.send<Partial<ProposeVerifierResult>>({ rules });
    setSwitching(false);
    if (!sent.ok) {
      setResult(sent.error.kind === "Aborted" ? { kind: "none" } : { kind: "refused", verb: "switched", error: sent.error });
      return;
    }
    const body = sent.value;
    if (body === null || body.outcome === undefined) {
      setResult({ kind: "notice", notice: { tone: "bad", text: "Not switched: the save answered nothing" } });
      return;
    }
    setResult({ kind: "notice", notice: switchNotice(body as ProposeVerifierResult, "verifier", enabled) });
    if (body.outcome !== "refused") reread();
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
        detail={power.on ? `${read.rules?.mode ?? VERIFIER_RULE_DEFAULTS.mode} mode` : undefined}
        busy={switching}
        disabled={saving || proposing.disabled}
        why={proposing.why ?? undefined}
        onSwitch={flip}
      />

      <div className="border-t pt-4 text-xs font-medium text-muted-foreground">Rules · saved with the button below</div>

      <ModeCards
        id="verifier-mode"
        label="What it may do"
        value={draft.mode}
        options={MODES}
        error={problems.mode}
        onChange={(mode) => edit({ ...draft, mode: mode as VerifierMode })}
      />

      <SensitivityControl
        id="verifier-sensitivity"
        value={preset}
        summary={`Calls a merge a regression at ${verifierPresetSummary(preset === "custom" ? draft.revert : VERIFIER_PRESETS[preset])}.`}
        onPick={(next) => edit(applyVerifierPreset(draft, next))}
      />

      <section className="space-y-2">
        <h3 className="text-sm font-medium">What it follows</h3>
        <label className="flex cursor-pointer items-center gap-3">
          <Checkbox checked={draft.follow.loopPrs} onCheckedChange={(checked) => editFollow({ loopPrs: checked === true })} />
          <span className="text-sm">Follow loop PRs</span>
        </label>
        <label className="flex cursor-pointer items-center gap-3">
          <Checkbox checked={draft.follow.humanPrs} onCheckedChange={(checked) => editFollow({ humanPrs: checked === true })} />
          <span className="text-sm">Follow human PRs</span>
        </label>
        {problems.follow && <p className="text-xs text-status-bad">{problems.follow}</p>}
      </section>

      <Collapsible open={advancedOpen || advancedProblem} onOpenChange={setAdvancedOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="-ml-2">
            Advanced
            <ChevronDown className={cn("transition-transform", (advancedOpen || advancedProblem) && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-5 pt-3">
          <div className="grid gap-4 sm:grid-cols-2">
            <UnitField
              id="verifier-window"
              label="Watch window"
              unit="hours"
              hint="How long it watches a merge after the deploy."
              fallback={`${VERIFIER_RULE_DEFAULTS.windowHours}`}
              value={draft.windowHours}
              error={problems.windowHours}
              onChange={(windowHours) => edit({ ...draft, windowHours })}
            />
            <UnitField
              id="verifier-check-ins"
              label="Check-ins"
              unit="hours"
              hint="After the deploy, comma-separated, within the window."
              fallback={VERIFIER_RULE_DEFAULTS.checkIns.join(", ")}
              placeholder="1, 6, 24"
              wide
              value={draft.checkIns}
              error={problems.checkIns}
              onChange={(checkIns) => edit({ ...draft, checkIns })}
            />
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-medium">When a merge is a regression</h3>
            <div className="grid items-start gap-4 sm:grid-cols-[1fr_1fr_auto_1fr]">
              <UnitField
                id="verifier-rate-factor"
                label="Rate jump"
                unit="× usual"
                hint="A new issue's rate must rise this much, above 1."
                fallback={`${VERIFIER_RULE_DEFAULTS.revert.rateFactor}`}
                value={draft.revert.rateFactor}
                error={problems.rateFactor}
                onChange={(rateFactor) => editRevert({ rateFactor })}
              />
              <UnitField
                id="verifier-min-events"
                label="And reach"
                unit="events"
                hint="Events that put it over the revert bar…"
                fallback={`${VERIFIER_RULE_DEFAULTS.revert.minEvents}`}
                value={draft.revert.minEvents}
                error={problems.minEvents}
                onChange={(minEvents) => editRevert({ minEvents })}
              />
              <span className="pt-8 text-xs font-semibold text-muted-foreground">or</span>
              <UnitField
                id="verifier-min-users"
                label="Or reach"
                unit="users"
                hint="…or users, whichever comes first."
                fallback={`${VERIFIER_RULE_DEFAULTS.revert.minUsers}`}
                value={draft.revert.minUsers}
                error={problems.minUsers}
                onChange={(minUsers) => editRevert({ minUsers })}
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-3">
            <Checkbox className="mt-0.5" checked={draft.trafficFloor} onCheckedChange={(checked) => edit({ ...draft, trafficFloor: checked === true })} />
            <span className="space-y-1">
              <span className="block text-sm">Traffic floor</span>
              <span className="block text-xs text-muted-foreground">A merge nobody exercised ends unexercised, not verified.</span>
            </span>
          </label>
        </CollapsibleContent>
      </Collapsible>

      <div className="flex gap-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <p>{copy.hint}</p>
      </div>

      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
        <DisabledTip why={proposing.why} disabled={dirty === 0 || problemCount > 0 || busy || proposing.disabled}>
          <Button size="sm" disabled={dirty === 0 || problemCount > 0 || busy || proposing.disabled} onClick={commit}>
            {saving ? copy.busy : copy.button}
          </Button>
        </DisabledTip>
        <LocalOnlyNote route="/api/agents/verifier" />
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
