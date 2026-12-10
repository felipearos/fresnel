/**
 * The sentinel's rules: how far back it looks, how loud a production error
 * must be before it counts, how many tickets it may file a day, and whether it
 * files them at all.
 *
 * A form over `GET /api/agents/sentinel` and `POST /api/agents/sentinel`, the
 * latter sent through the command module. A save never writes a working
 * tree: the config is edited by `project-config.ts --set-sentinel` and
 * committed onto the base branch, where the sentinel reads it on its next
 * poll — or, when the project asks for PRs (`configChanges: "pr"`) or that
 * push is refused, opened as a PR that applies once merged (#787). The form's
 * checks are `sentinel-form-model.ts`'s copy of the harness's, so Save is only
 * offered for rules the save would accept.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, CircleAlert, ExternalLink, Info, RotateCcw } from "lucide-react";

import { SENTINEL_RULE_DEFAULTS, type ProposeSentinelResult, type SentinelMode } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
  SENTINEL_PRESETS,
  applySentinelPreset,
  fieldProblems,
  formFromView,
  formProblems,
  rulesFromForm,
  saveNotice,
  sentinelChangedCount,
  sentinelPresetOf,
  sentinelPresetSummary,
  switchRules,
  type SaveNotice,
  type SentinelForm,
} from "./sentinel-form-model";
import { agentSwitch, killSwitchCopy, rulesSaveCopy, switchNotice } from "./rules-save-model";
import { DirtyNote, FixNote, KillSwitch, ModeCards, RulesLoading, SaveBanner, SensitivityControl, SensitivityLoading, UnitField, UnitFieldLoading, type ModeOption } from "./rules-ui";
import { ConnectPanel } from "./connect-panel";
import { CommandNotice, LocalOnlyNote, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { useSentinel, useRulesOnlyRefresh } from "./use-reads";
import { DisabledTip } from "./tip";

const MODES: readonly ModeOption[] = [
  { value: "observe", label: "Observe", hint: "Drafts a ticket for each issue over the bar and files nothing." },
  { value: "file", label: "File", hint: "Files ready-for-human tickets, up to the daily cap.", danger: true },
];

/** The daily cap's words, the same before the rules are read as after. */
const DAILY_CAP = {
  label: "Daily cap",
  unit: "tickets / day",
  hint: "It files up to this many in a day (UTC), then stops and alerts.",
  fallback: `${SENTINEL_RULE_DEFAULTS.maxPerDay}`,
} as const;

type Result = { kind: "none" } | { kind: "notice"; notice: SaveNotice } | { kind: "refused"; verb: string; error: CommandError };

export function SentinelSettings({ loop = null, onDirtyChange }: { loop?: string | null; onDirtyChange?: (dirty: number) => void } = {}) {
  // The read goes through the store; the proposal goes through the command module, as the verifier's form does.
  const sentinel = useSentinel();
  // The agent card's Off line reads the rules alone (#65); a save re-reads it too.
  const refreshCard = useRulesOnlyRefresh("sentinel");
  const read = sentinel.read.state === "loading" ? null : sentinel.read.data;
  // Only a read that never landed replaces the form: a failed re-read after a save keeps it.
  const loadError = sentinel.read.state === "error" && sentinel.read.data === null ? sentinel.read.message : null;
  const [draft, setDraft] = useState<SentinelForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [result, setResult] = useState<Result>({ kind: "none" });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const proposing = useCommand("/api/agents/sentinel");

  // The draft follows each new read only where that loses nothing: a draft
  // still equal to the last read, or to the rules a save just sent, is
  // replaced; one with edits since keeps them and takes only `enabled` from
  // the read, so a kill switch flipped meanwhile neither wipes the edits nor is
  // undone by their later Save. Judged against what was sent, not a flag, so
  // a re-read that fails (and never fires this) cannot leave a later read
  // free to replace edits made after it.
  const lastBase = useRef<SentinelForm | null>(null);
  const sentDraft = useRef<SentinelForm | null>(null);
  useEffect(() => {
    if (!read) return;
    const next = formFromView(read.rules);
    const before = lastBase.current;
    const saved = sentDraft.current;
    setDraft((prev) =>
      prev === null || (before !== null && sentinelChangedCount(prev, before) === 0) || (saved !== null && sentinelChangedCount(prev, saved) === 0)
        ? next
        : { ...prev, enabled: next.enabled },
    );
    lastBase.current = next;
    sentDraft.current = null;
  }, [read]);

  const base = read ? formFromView(read.rules) : null;
  const dirty = draft && base && read?.configured ? sentinelChangedCount(draft, base) : 0;
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  if (loadError) {
    return (
      <Alert variant="destructive" className="bg-transparent">
        <CircleAlert />
        <AlertTitle>The sentinel's rules could not be read</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap">{loadError}</p>
        </AlertDescription>
      </Alert>
    );
  }

  // The form's own fields at once, disabled; only what the read says is a placeholder.
  if (!read || !draft || !base) {
    return (
      <RulesLoading label="Loading the sentinel's rules…">
        <ModeCards id="sentinel-mode" label="What it may do" value="" options={MODES} onChange={() => {}} />
        <UnitFieldLoading {...DAILY_CAP} wide />
        <SensitivityLoading />
      </RulesLoading>
    );
  }

  if (!read.configured) {
    return (
      <ConnectPanel
        owner="sentinel"
        loop={loop}
        baseBranch={read.baseBranch}
        pending={read.pending}
        command={proposing}
        route="/api/agents/sentinel"
        onDirtyChange={onDirtyChange}
        onSent={() => {
          sentinel.reload();
          refreshCard();
        }}
      />
    );
  }

  const problems = fieldProblems(draft);
  const problemCount = Object.keys(problems).length;
  const copy = rulesSaveCopy(read.configChanges, read.baseBranch, "sentinel");
  const power = agentSwitch(read.rules, "sentinel", read.configChanges, read.baseBranch);
  const preset = sentinelPresetOf(draft);
  const advancedProblem = ["lookbackHours", "minEvents", "minUsers"].some((key) => key in problems);
  const edit = (next: SentinelForm) => {
    setDraft(next);
    if (!saving && !switching) setResult({ kind: "none" });
  };
  const reread = () => {
    sentinel.reload();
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
    const sent = await proposing.send<Partial<ProposeSentinelResult>>({ rules });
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
    setResult({ kind: "notice", notice: saveNotice(body as ProposeSentinelResult) });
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
      setResult({ kind: "notice", notice: { tone: "bad", text: "Not switched: the sentinel rules on " + read.baseBranch + " would be refused; fix them first" } });
      return;
    }
    setSwitching(true);
    const sent = await proposing.send<Partial<ProposeSentinelResult>>({ rules });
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
    setResult({ kind: "notice", notice: switchNotice(body as ProposeSentinelResult, "sentinel", enabled) });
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
        detail={power.on ? `${read.rules?.mode ?? SENTINEL_RULE_DEFAULTS.mode} mode` : undefined}
        busy={switching}
        disabled={saving || proposing.disabled}
        why={proposing.why ?? undefined}
        onSwitch={flip}
      />

      <div className="border-t pt-4 text-xs font-medium text-muted-foreground">Rules · saved with the button below</div>

      <ModeCards
        id="sentinel-mode"
        label="What it may do"
        value={draft.mode}
        options={MODES}
        error={problems.mode}
        onChange={(mode) => edit({ ...draft, mode: mode as SentinelMode })}
      />

      <UnitField
        id="sentinel-max-per-day"
        {...DAILY_CAP}
        wide
        value={draft.maxPerDay}
        error={problems.maxPerDay}
        onChange={(maxPerDay) => edit({ ...draft, maxPerDay })}
      />

      <SensitivityControl
        id="sentinel-sensitivity"
        value={preset}
        summary={`An error counts as an incident at ${sentinelPresetSummary(preset === "custom" ? draft : SENTINEL_PRESETS[preset])} within the lookback.`}
        onPick={(next) => edit(applySentinelPreset(draft, next))}
      />

      <Collapsible open={advancedOpen || advancedProblem} onOpenChange={setAdvancedOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="-ml-2">
            Advanced
            <ChevronDown className={cn("transition-transform", (advancedOpen || advancedProblem) && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-3">
          <UnitField
            id="sentinel-lookback"
            label="Lookback"
            unit="hours"
            hint="How far back it reads the reporter's issues."
            fallback={`${SENTINEL_RULE_DEFAULTS.lookbackHours}`}
            value={draft.lookbackHours}
            error={problems.lookbackHours}
            onChange={(lookbackHours) => edit({ ...draft, lookbackHours })}
          />
          <div className="space-y-2">
            <h3 className="text-sm font-medium">What counts as an incident</h3>
            <div className="grid items-start gap-4 sm:grid-cols-[1fr_auto_1fr]">
              <UnitField
                id="sentinel-min-events"
                label="At least"
                unit="events"
                hint="Events in the lookback…"
                fallback={`${SENTINEL_RULE_DEFAULTS.minEvents}`}
                value={draft.minEvents}
                error={problems.minEvents}
                onChange={(minEvents) => edit({ ...draft, minEvents })}
              />
              <span className="pt-8 text-xs font-semibold text-muted-foreground">or</span>
              <UnitField
                id="sentinel-min-users"
                label="Or at least"
                unit="users"
                hint="…or users it reached, whichever comes first."
                fallback={`${SENTINEL_RULE_DEFAULTS.minUsers}`}
                value={draft.minUsers}
                error={problems.minUsers}
                onChange={(minUsers) => edit({ ...draft, minUsers })}
              />
            </div>
          </div>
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
        <LocalOnlyNote route="/api/agents/sentinel" />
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
