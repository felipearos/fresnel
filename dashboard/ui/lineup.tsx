/**
 * The lineup editor: which model runs which stage of one loop, on which harness.
 *
 * It is a form over `GET /api/lineup`, `POST /api/lineup/preview` and
 * `POST /api/lineup/save`; both writes go through the command module, so
 * whether the remote page may send them is the route's, not this view's. The
 * form constrains its choices from the runtime schema the read returns —
 * per-stage runner set, the Agent-tool alias set —
 * rather than a copy that could drift, and every candidate is judged by the
 * resolver through preview before the operator is offered a save.
 *
 * The lineup is keyed by project, and the API serves this project's view of
 * `models.json`: its loop blocks and the `default` they fall back to. A save
 * writes back that project's keys and nothing else.
 *
 * Edits are made to a client-side copy of that view the same way the
 * server's edit layer does them: a named loop's block is created from
 * `default`, complete, before a stage in it is changed, so a partial block
 * can never be written.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, ChevronDown, CircleAlert, CircleCheck, Loader2, Plus, RefreshCw, RotateCcw, RotateCw, TriangleAlert, X } from "lucide-react";

import {
  unplacedIssue,
  type HarnessCatalogView,
  type JsonObject,
  type LineupIssue,
  type LineupPreview,
  type LineupRead,
  type LineupSave,
  type RunnerCatalogView,
  type RuntimeSchema,
  type Shadow,
} from "../../lineup/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { HarnessMark, harnessName } from "./harness-marks";
import { HelpTip, TapTooltip } from "./help-tip";
import { DisabledTip, Tip } from "./tip";
import { changedCount, changedFields, discardQuestion, effortName, harnessVersion, stageGroups, stageLine, type ChangedFields, type StageValues } from "./lineup-model";
import { groupModels, modelName } from "./model-groups";
import { isRemote } from "./api";
import { CommandNotice, LocalOnlyNote, send, useCommand, useCommandAvailability } from "./command";
import { noticeText } from "./command-model";
import { useFormDraft } from "./form-draft";
import { settleAnswer, type FormFields } from "./form-draft-session";
import { useLineup, useLineupCatalog, useTimeFormat } from "./use-reads";
import { keepLineupDraft, lineupDraft, lineupDraftKey } from "./lineup-drafts";
import { rebaseLineupDraft } from "./lineup-form-model";
import { PRESS } from "./phone-parts";
import { LineupLoading } from "./split-loading";
import { ReviewersSection } from "./lineup-reviewers";
import { changedPanels, isReviewersProblem, withReviewers, type ReviewerEntry } from "./lineup-reviewers-model";

/* ------------------------------------------------------------ config edits */

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function readStageNode(block: JsonObject, stage: string): JsonObject | undefined {
  let node: unknown = block;
  for (const part of stage.split(".")) {
    if (!isObject(node)) return undefined;
    node = node[part];
  }
  return isObject(node) ? node : undefined;
}

function ensureStageNode(block: JsonObject, stage: string): JsonObject {
  let node = block;
  for (const part of stage.split(".")) {
    const next = node[part];
    if (isObject(next)) {
      node = next;
    } else {
      const created: JsonObject = {};
      node[part] = created;
      node = created;
    }
  }
  return node;
}

/** A named loop's block, created complete from `default` when it is missing. */
function ensureLoopBlock(config: JsonObject, loop: string, stages: readonly string[]): JsonObject {
  if (loop === "default") return isObject(config.default) ? config.default : (config.default = {});
  const base = isObject(config.default) ? config.default : {};
  const existing = config[loop];
  const block = isObject(existing) ? existing : (config[loop] = {});
  for (const stage of stages) {
    if (readStageNode(block, stage) === undefined) {
      const source = readStageNode(base, stage);
      if (source) Object.assign(ensureStageNode(block, stage), clone(source));
    }
  }
  return block;
}

export interface StageChange {
  runner?: string;
  model?: string;
  effort?: string | null;
  fallback?: string[] | null;
  fallbackEfforts?: Record<string, string> | null;
}

/**
 * `seed` is what the stage resolves to today, written first when neither the
 * loop's block nor `default` names the stage: a stage with a built-in default
 * (the clerk's `code-context`) is absent from both, and a change to its model
 * alone would otherwise write a node with no runner, which the resolver refuses.
 */
export function setStage(
  config: JsonObject,
  loop: string,
  stage: string,
  change: StageChange,
  stages: readonly string[],
  seed?: { runner: string; model: string; effort?: string },
): JsonObject {
  const next = clone(config);
  const block = ensureLoopBlock(next, loop, stages);
  const unnamed = readStageNode(block, stage) === undefined;
  const node = ensureStageNode(block, stage);
  if (unnamed && seed) {
    node.runner = seed.runner;
    node.model = seed.model;
    if (seed.effort !== undefined) node.effort = seed.effort;
  }
  if (change.runner !== undefined) node.runner = change.runner;
  if (change.model !== undefined) node.model = change.model;
  if (change.effort !== undefined) {
    if (change.effort === null) delete node.effort;
    else node.effort = change.effort;
  }
  if (change.fallbackEfforts !== undefined) {
    if (change.fallbackEfforts === null) delete node.fallbackEfforts;
    else node.fallbackEfforts = { ...change.fallbackEfforts };
  }
  if (change.fallback !== undefined) {
    if (change.fallback === null) delete node.fallback;
    else node.fallback = change.fallback;
    if (isObject(node.fallbackEfforts)) {
      const kept = Object.fromEntries(Object.entries(node.fallbackEfforts)
        .filter(([id]) => change.fallback?.includes(id)));
      if (Object.keys(kept).length) node.fallbackEfforts = kept;
      else delete node.fallbackEfforts;
    }
  }
  return next;
}

/** The stage as written in the block the loop resolves from, if any. */
function configuredStage(config: JsonObject, loop: string, stage: string): JsonObject | undefined {
  const block = isObject(config[loop]) ? config[loop] : isObject(config.default) ? config.default : undefined;
  return block ? readStageNode(block, stage) : undefined;
}

/** Every model id the file already names for a runner, as typing suggestions. */
function knownModels(config: JsonObject, runner: string): string[] {
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (!isObject(node)) return;
    if (node.runner === runner && typeof node.model === "string") found.add(node.model);
    for (const value of Object.values(node)) walk(value);
  };
  walk(config);
  return [...found].sort();
}

const STAGE_HELP: Record<string, string> = {
  orchestrator: "Claude Code or Codex running the iteration prompt; takes an effort.",
  executor: "Writes the code. A process delegate.sh starts on the stage's runner.",
  mapper: "Maps the relevant code before implementation. Read-only.",
  "review.standards": "Pre-PR review against the repo's coding standards. Read-only.",
  "review.spec": "Pre-PR review against the issue's requirements. Read-only.",
  "review.correctness": "Pre-PR bug hunt over the diff: races, failure paths, missing checks. Read-only; defaults to Opus at high effort.",
  "code-context": "The clerk's read of the code behind a filed ticket, one session per ticket. Claude only; defaults to Opus at high effort.",
};

/** What a stage is called in the table; its group heading carries any `review.` prefix. */
const STAGE_NAMES: Record<string, string> = {
  orchestrator: "Orchestrator",
  executor: "Executor",
  mapper: "Mapper",
  "review.standards": "Standards",
  "review.spec": "Spec",
  "review.correctness": "Correctness",
  "code-context": "Code context",
};

/** The one line under a stage's name; the full sentence (STAGE_HELP) is its tooltip. */
const STAGE_BRIEF: Record<string, string> = {
  orchestrator: "Runs the iteration prompt",
  executor: "Writes the code",
  mapper: "Maps the relevant code first · read-only",
  "review.standards": "Against the repo's coding standards · read-only",
  "review.spec": "Against the issue's requirements · read-only",
  "review.correctness": "Bug hunt over the diff · read-only",
  "code-context": "Reads the code behind a filed ticket",
};

function stageValues(
  config: JsonObject,
  loop: string,
  stage: string,
  resolved: LineupRead["resolved"]["stages"][string] | undefined,
  schema: RuntimeSchema,
): StageValues {
  const node = configuredStage(config, loop, stage) ?? {};
  return {
    runner: typeof node.runner === "string" ? node.runner : (resolved?.runner ?? schema.runners[0] ?? "claude"),
    model: typeof node.model === "string" ? node.model : (resolved?.model ?? ""),
    effort: typeof node.effort === "string" ? node.effort : "",
    fallback: Array.isArray(node.fallback)
      ? node.fallback.filter((value): value is string => typeof value === "string")
      : typeof node.fallback === "string"
        ? [node.fallback]
        : [],
    fallbackEfforts: isObject(node.fallbackEfforts)
      ? Object.fromEntries(Object.entries(node.fallbackEfforts).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {},
  };
}

/** Which of a stage's cells a config changes against the file, as the row marks them. */
function stageChanges(
  config: JsonObject,
  original: StageValues,
  loop: string,
  stage: string,
  resolved: LineupRead["resolved"]["stages"][string] | undefined,
  schema: RuntimeSchema,
): ChangedFields {
  const now = stageValues(config, loop, stage, resolved, schema);
  return changedFields(now, original, {
    effort: takesEffort(schema, stage, now.runner),
    fallback: schema.agentToolStages.includes(stage) && now.runner !== "claude",
  });
}

/** What `claude --help` printed last time; used only until the catalogue answers. */
const FALLBACK_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const CUSTOM = "__custom";

/**
 * The ids the picker offers for one stage on one runner, from the harness's
 * catalogue and the resolver's rules together:
 *
 *   claude + Agent-tool stage   a named agent: full ids and the aliases; an
 *                               older resolver's ad-hoc call: aliases only
 *   claude + executor           full ids only; an alias is refused there
 *   claude + orchestrator       full ids, and the aliases `claude -p` accepts
 *   opencode / codex            whatever that harness listed
 */
function choicesFor(
  stage: string,
  runner: string,
  schema: RuntimeSchema,
  runnerCatalog: RunnerCatalogView | undefined,
): { id: string; label?: string }[] {
  const agentTool = schema.agentToolStages.includes(stage);
  // An ad-hoc Agent call takes an alias and nothing else, so the value stays
  // the alias; the label says which full model the harness resolves it to today.
  if (runner === "claude" && agentTool && !isNamedAgent(schema, stage, runner)) {
    // The harness's own alias map wins over the resolver's copy of it.
    return schema.aliases.map((id) => {
      const target = runnerCatalog?.aliases[id] ?? schema.aliasTargets[id];
      return { id, label: target ?? id };
    });
  }
  const listed = (runnerCatalog?.available ? runnerCatalog.models : []).map((model) => ({
    id: model.id,
    label: runner === "opencode"
      ? model.id.slice(model.id.indexOf("/") + 1)
      : runner !== "claude" && model.label && model.label.toLowerCase() !== model.id.toLowerCase() ? `${model.id}  — ${model.label}` : model.id,
  }));
  if (runner !== "claude") return listed;
  const isAlias = (id: string) => !id.startsWith("claude-");
  const full = listed.filter((model) => !isAlias(model.id));
  if (stage === "executor") return full;
  return [...full, ...listed.filter((model) => isAlias(model.id))];
}

/** Whether the resolver runs this stage as a named agent, which carries a full id and an effort. */
function isNamedAgent(schema: RuntimeSchema, stage: string, runner: string): boolean {
  return runner === "claude" && schema.agentNames?.[stage] !== undefined && schema.claudeIdPrefix !== undefined;
}

/** Whether the resolver passes an effort to this stage on this runner. */
function takesEffort(schema: RuntimeSchema, stage: string, runner: string): boolean {
  return schema.effortRunnersFor?.[stage]?.includes(runner) ?? (stage === "orchestrator" || runner === "codex");
}

function fallbackRunnerFor(model: string, schema: RuntimeSchema): string {
  if (schema.aliases.includes(model) || model.startsWith("claude-")) return "claude";
  return model.includes("/") ? "opencode" : "codex";
}

/** Every route a read-only stage can fall through to, grouped by harness. */
function fallbackChoicesFor(
  stage: string,
  primaryRunner: string,
  primaryModel: string,
  schema: RuntimeSchema,
  catalog: HarnessCatalogView | null,
  config: JsonObject,
): { id: string; runner: string; label: string }[] {
  const choices: { id: string; runner: string; label: string }[] = [];
  const runners = [...(schema.runnersFor[stage] ?? [])].sort((left, right) => {
    if (left === primaryRunner) return -1;
    if (right === primaryRunner) return 1;
    if (left === "claude") return 1;
    if (right === "claude") return -1;
    return 0;
  });
  for (const runner of runners) {
    if (runner === "claude") {
      for (const id of schema.aliases) {
        const target = catalog?.runners.claude?.aliases[id] ?? schema.aliasTargets[id];
        choices.push({ id, runner, label: target ?? id });
      }
      continue;
    }
    const listed = choicesFor(stage, runner, schema, catalog?.runners[runner]);
    if (runner === primaryRunner && primaryModel.includes("/")) {
      const provider = primaryModel.split("/", 1)[0] + "/";
      listed.sort((left, right) => Number(right.id.startsWith(provider)) - Number(left.id.startsWith(provider)));
    }
    const ids: { id: string; label?: string }[] = listed.length
      ? listed
      : knownModels(config, runner).map((id) => ({ id }));
    for (const choice of ids) choices.push({ id: choice.id, runner, label: choice.label ?? choice.id });
  }
  return choices;
}

/* -------------------------------------------------------------- component */

/** What `/api/lineup/save` is sent. */
interface LineupBody {
  loop: string;
  role?: string;
  config: JsonObject;
}

/** A resolver answer the editor can read: an object with a boolean `valid`. */
const resolverAnswer = <T,>(value: unknown): T | null =>
  isObject(value) && typeof value.valid === "boolean" ? (value as unknown as T) : null;

/**
 * The lineup's fields for the form draft session (#333). `who` is read at
 * call time: the session is built once per mount, and a changed loop or role
 * prop must still reach the body and the kept-draft key.
 */
function lineupFields(who: { current: { loop: string; role?: string } }): FormFields<LineupRead, JsonObject, LineupBody, LineupSave> {
  return {
    fromView: (view) => clone(view.config),
    changedCount: (a, b) => (JSON.stringify(a) === JSON.stringify(b) ? 0 : 1),
    // Validity comes from the preview: Save is disabled while it says the draft is invalid.
    problems: () => [],
    body: (form) => ({ loop: who.current.loop, role: who.current.role, config: form }),
    notSaved: () => ({ tone: "bad", text: "Not saved: the lineup could not be sent." }),
    answer: (value) => resolverAnswer<LineupSave>(value),
    settle: (answer) => ({
      landed: answer.valid,
      notice: answer.valid
        ? { tone: "good", text: "Saved." }
        : { tone: "bad", text: answer.problems.length > 0 ? answer.problems.join("\n") : "The resolver refused this lineup." },
    }),
    // A newer read of the file (another writer's save, the re-read after any save) reaches every block the draft did not edit.
    rebase: (draft, from, to) => rebaseLineupDraft(draft, from.config, to.config),
    // A draft kept from an earlier visit to the sheet, over the file it was edited from.
    kept: () => {
      const kept = lineupDraft(lineupDraftKey(who.current.loop));
      if (kept === undefined) return null;
      try {
        const from: unknown = JSON.parse(kept.base);
        return isObject(from) ? { draft: clone(kept.config), from } : null;
      } catch {
        return null;
      }
    },
  };
}

/** The DOM id of a stage's row, so the save bar's problem link can scroll to it. */
const rowId = (stage: string) => `lineup-stage-${stage.replace(/\./g, "-")}`;

/**
 * `role` is the loop's role from the dashboard's roster read.
 *
 * It is passed because the resolver cannot work it out from here: the lineup
 * adapter edits HARNESS checkouts, and a loop's role is declared in the
 * PROJECT's `.ralph/config.json`. Without it a triager's form offers five
 * stages, three of which it never runs — and the resolver then refuses the
 * block the form just helped write.
 *
 * `onRestart`, when the loop can be restarted, is offered for a draft or a
 * save that changes the orchestrator, which only reads the lineup when the
 * loop starts: "Save & restart" saves and then asks to restart in one go.
 * `onOrchestratorSaved` hears of such a save, so the page can say the running
 * loop is still on the previous lineup.
 */
export function LineupEditor({
  loop,
  role,
  onRestart,
  onOrchestratorSaved,
}: {
  loop: string;
  role?: string;
  onRestart?: () => void;
  onOrchestratorSaved?: () => void;
}) {
  const tf = useTimeFormat();
  const phone = usePhone();
  // The one stage a phone has open; the table on a wider screen shows them all.
  const [openStage, setOpenStage] = useState<string | null>(null);
  // The reads go through the store (#614); the POSTs below go through the command module (#621).
  const lineup = useLineup(loop, role);
  const [fresh, setFresh] = useState(false);
  const catalogRead = useLineupCatalog(fresh);
  const read = lineup.read.state === "loading" ? null : lineup.read.data;
  // Only a read that never landed replaces the editor: a failed re-read after a save keeps the form.
  const loadError = lineup.read.state === "error" && lineup.read.data === null ? lineup.read.message : null;
  const [preview, setPreview] = useState<LineupPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // Discard asks first, as the dashboard's other destructive buttons do: the first click arms it.
  const [discardArmed, setDiscardArmed] = useState(false);
  const previewRoute = useCommandAvailability("/api/lineup/preview");
  const saving = useCommand("/api/lineup/save");
  const draftKey = lineupDraftKey(loop);
  const who = useRef({ loop, role });
  who.current = { loop, role };
  // The form draft session (#333) seeds the draft from the first read (or a
  // kept draft over that same file), keeps edits through later reads, and
  // settles a save into the one outcome the bar shows.
  const [fields] = useState(() => lineupFields(who));
  const { state, session } = useFormDraft(fields, lineup.read, saving, lineup.reload);
  const draft = state.draft;
  const busy = state.busy === "save";
  // What the last save sent, for its "Saved N changes" line; read only while its outcome stands.
  const [lastSave, setLastSave] = useState<{ count: number; orchestrator: boolean; landed: boolean } | null>(null);
  // Each preview request's number: an answer that is not the newest one's is dropped.
  const previewSeq = useRef(0);

  // Asking the harnesses is local only; the remote page shows the lineup as read.
  const catalogState: "loading" | "ready" | "failed" = isRemote()
    ? "failed"
    : catalogRead.busy || catalogRead.read.state === "loading"
      ? "loading"
      : catalogRead.read.state === "error"
        ? "failed"
        : "ready";
  // The last catalogue the harnesses gave stays on screen while a Refresh
  // asks again and after one fails: the first Refresh moves to a new URL,
  // whose entry starts empty, and the model pickers would drop to free text.
  const [lastCatalog, setLastCatalog] = useState<HarnessCatalogView | null>(null);
  const catalogData = catalogRead.read.state === "loading" ? null : catalogRead.read.data;
  useEffect(() => {
    if (catalogData !== null) setLastCatalog(catalogData);
  }, [catalogData]);
  const catalog = catalogData ?? lastCatalog;
  // The first Refresh moves to the `?refresh=1` read, which fetches on subscribe; later ones re-read it.
  const refreshCatalog = () => {
    if (fresh) catalogRead.reload();
    else setFresh(true);
  };

  const dirty = state.dirty > 0;

  // Every edit is judged by the resolver before a save is offered.
  useEffect(() => {
    // Any answer still on its way is for an older draft now.
    const request = ++previewSeq.current;
    // The resolver runs on the machine only: where the route is not offered the
    // page cannot judge an edit, or save one.
    if (!read || !draft || !dirty || previewRoute.disabled) {
      setPreview(null);
      setPreviewing(false);
      return;
    }
    // One controller per preview: an edit that supersedes it aborts it.
    const controller = new AbortController();
    setPreviewing(true);
    const timer = setTimeout(async () => {
      const result = await send<LineupPreview>("/api/lineup/preview", { loop, role, config: draft }, { signal: controller.signal });
      if (request !== previewSeq.current) return;
      // A preview is not a save: the session's settle step only reads the answer.
      const answered: { preview: LineupPreview | null } = { preview: null };
      const settled = settleAnswer(
        result,
        "previewed",
        (value) => resolverAnswer<LineupPreview>(value),
        (answer) => {
          answered.preview = answer;
          return { landed: true, notice: { tone: "good", text: "Previewed." } };
        },
        Date.now(),
      );
      // A cancelled preview shows nothing.
      if (settled.outcome === null) return;
      if (settled.outcome.kind === "notice" && answered.preview !== null) {
        setPreview(answered.preview);
      } else if (settled.outcome.kind === "refused") {
        const { error } = settled.outcome;
        const problems = error.problems !== undefined && error.problems.length > 0 ? error.problems : [noticeText(error)];
        // A refusal the route could not tie to a stage is shown whole, under the table.
        const issues = problems.map(unplacedIssue);
        setPreview({ root: read.root, project: read.project, loop, valid: false, problems, issues, resolved: null, schema: read.schema, shadows: [] });
      }
      setPreviewing(false);
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [draft, dirty, loop, role, read, previewRoute.disabled]);

  // Counted per cell, the way the table marks them, so the bar, the blue cells
  // and the Models button's badge agree.
  const changedCells = useMemo(() => {
    if (!read || !draft) return 0;
    const live = (preview?.resolved ?? read.resolved).stages;
    return read.schema.stages.reduce((count, stage) => {
      const original = stageValues(read.config, loop, stage, read.resolved.stages[stage], read.schema);
      return count + changedCount(stageChanges(draft, original, loop, stage, live[stage], read.schema));
    }, 0);
  }, [read, draft, preview, loop]);

  // A reviewers panel edited is one change per block, alongside the cells.
  const changedReviewers = useMemo(() => (read && draft ? changedPanels(draft, read.config) : 0), [read, draft]);

  // A dirty draft with no changed cell is one that only dropped this loop's
  // own block ("Go back to shared"); it is still one change to save.
  const changeCount = Math.max(1, changedCells + changedReviewers);

  // The orchestrator reads the lineup only when the loop starts, so a change
  // to it is the one a save cannot apply on its own.
  const orchestratorChanged = useMemo(() => {
    if (!read || !draft || !read.schema.stages.includes("orchestrator")) return false;
    return changedCount(stageChanges(
      draft,
      stageValues(read.config, loop, "orchestrator", read.resolved.stages.orchestrator, read.schema),
      loop,
      "orchestrator",
      (preview?.resolved ?? read.resolved).stages.orchestrator,
      read.schema,
    )) > 0;
  }, [read, draft, preview, loop]);

  // A draft outlives the sheet: closing it keeps the edits for the next open.
  useEffect(() => {
    if (!read || !draft) return;
    if (dirty) keepLineupDraft(draftKey, { base: JSON.stringify(read.config), config: draft, changes: changeCount });
    else keepLineupDraft(draftKey, null);
  }, [read, draft, dirty, changeCount, draftKey]);

  const change = (stage: string, edit: StageChange) => {
    const draft = session.snapshot().draft;
    if (!read || !draft) return;
    setDiscardArmed(false);
    // Seeded only from the resolver's own default, never from an environment
    // one-off, which belongs to this run and not in the file.
    const current = (preview?.resolved ?? read.resolved).stages[stage];
    const seed = current?.source === "default" ? current : undefined;
    const next = setStage(draft, loop, stage, edit, read.schema.stages, seed);
    // Putting every cell back leaves the block the first edit copied in; drop
    // it, so a fully reverted lineup is the file again and there is nothing to save.
    const live = (preview?.resolved ?? read.resolved).stages;
    // A reviewers panel edited alongside is a change too, and must survive.
    const unchanged = changedPanels(next, read.config) === 0 && read.schema.stages.every((name) => {
      const saved = stageValues(read.config, loop, name, read.resolved.stages[name], read.schema);
      return changedCount(stageChanges(next, saved, loop, name, live[name], read.schema)) === 0;
    });
    session.edit(unchanged ? clone(read.config) : next);
  };

  /** Set or remove (`null`) one block's `reviewers` panel. */
  const changeReviewers = (blockKey: string, entries: ReviewerEntry[] | null) => {
    const draft = session.snapshot().draft;
    if (!read || !draft) return;
    setDiscardArmed(false);
    let next = withReviewers(draft, blockKey, entries, read.schema.stages);
    // Removing the panel of a loop whose block only the panel's add created
    // leaves a copy of the default's stages: drop it, as a reverted stage
    // edit does, so undoing the only change leaves nothing to save.
    if (entries === null && blockKey === loop && !isObject(read.config[loop]) && isObject(next[loop])) {
      const live = (preview?.resolved ?? read.resolved).stages;
      const cellsUnchanged = read.schema.stages.every((name) => {
        const saved = stageValues(read.config, loop, name, read.resolved.stages[name], read.schema);
        return changedCount(stageChanges(next, saved, loop, name, live[name], read.schema)) === 0;
      });
      if (cellsUnchanged) {
        next = { ...next };
        delete next[loop];
      }
    }
    session.edit(JSON.stringify(next) === JSON.stringify(read.config) ? clone(read.config) : next);
  };

  /** Drop this loop's own block, so it runs the project's shared lineup again once saved. */
  const backToShared = () => {
    const draft = session.snapshot().draft;
    if (!read || !draft) return;
    setDiscardArmed(false);
    const next = clone(draft);
    delete next[loop];
    session.edit(JSON.stringify(next) === JSON.stringify(read.config) ? clone(read.config) : next);
  };

  /** `restart`: ask to restart the loop once the save lands ("Save & restart"). */
  const commit = async (restart = false) => {
    if (!draft || !read || busy) return;
    setDiscardArmed(false);
    const orchestrator = orchestratorChanged;
    const count = changeCount;
    const submitted = JSON.stringify(draft);
    setLastSave(null);
    const landed = await session.save();
    setLastSave({ count, orchestrator, landed });
    if (!landed) return;
    // Only the draft this save sent is now on disk: an edit made while it was
    // in flight (and kept by closing the sheet) is newer, and stays.
    if (JSON.stringify(lineupDraft(draftKey)?.config) === submitted) keepLineupDraft(draftKey, null);
    if (orchestrator) onOrchestratorSaved?.();
    if (orchestrator && restart) onRestart?.();
  };

  const reset = () => {
    if (!read) return;
    if (!discardArmed) {
      setDiscardArmed(true);
      return;
    }
    setDiscardArmed(false);
    session.reset();
    keepLineupDraft(draftKey, null);
  };

  // The last save's answer: a landed one is the "Saved" line, any other the "Not saved" panel.
  const outcome = state.outcome;
  // The tone says whether the answer landed; `lastSave`, set once the save resolves, carries the count and the orchestrator flag.
  const saved = outcome !== null && outcome.kind === "notice" && outcome.notice.tone === "good" && lastSave !== null && lastSave.landed
    ? { at: new Date(outcome.at), count: lastSave.count, orchestrator: lastSave.orchestrator }
    : null;
  const failed = outcome !== null && (outcome.kind === "refused" || outcome.notice.tone === "bad") ? outcome : null;

  if (loadError) {
    return (
      <BadPanel title="The lineup could not be read">
        <p className="whitespace-pre-wrap">{loadError}</p>
      </BadPanel>
    );
  }

  // The editor's own frame with placeholder rows, the shape the sheet drew while this chunk loaded.
  if (!read || !draft) return <LineupLoading />;

  const { schema } = read;
  // Worded from the draft, so "Go back to shared" reads as done before it is saved.
  const ownBlock = isObject(draft[loop]);
  const resolved = (preview?.resolved ?? read.resolved).stages;
  const issues: LineupIssue[] = dirty ? (preview?.issues ?? []) : [];
  const valid = preview ? preview.valid : true;
  const placed = issues.filter((issue) => issue.stage !== null && schema.stages.includes(issue.stage));
  // A panel's problems are shown in the Reviewers section, not under the table.
  const reviewerIssues = issues.filter((issue) => !placed.includes(issue) && isReviewersProblem(issue.problem));
  const unplaced = issues.filter((issue) => !placed.includes(issue) && !reviewerIssues.includes(issue));
  const firstProblemStage = placed[0]?.stage ?? null;
  const originals = Object.fromEntries(
    schema.stages.map((stage) => [stage, stageValues(read.config, loop, stage, read.resolved.stages[stage], schema)]),
  );
  const groups = stageGroups(schema.stages);
  const problemCount = issues.length;
  const changedTotal = changedCells + changedReviewers;
  const changesLabel = changedTotal === 0
    ? isObject(read.config[loop]) && !ownBlock ? "Unsaved: back to the shared lineup" : "Unsaved changes"
    : changedTotal === 1 ? "1 unsaved change" : `${changedTotal} unsaved changes`;
  const hasOrchestrator = schema.stages.includes("orchestrator");
  const scrollToStage = (stage: string) => {
    // Opened before it is scrolled to: opening it closes another, which moves every row under that one.
    if (phone) flushSync(() => setOpenStage(stage));
    const row = document.getElementById(rowId(stage));
    row?.scrollIntoView({ block: phone ? "start" : "center", behavior: "smooth" });
    row?.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
  };

  // What both widths say, each in its own place: a phone moves the harnesses
  // and what a save reaches under the form, so its bar is one line and its buttons.
  const owner = ownBlock ? (
    <>
      <span className="font-medium text-foreground">Only this loop</span>
      {` · overrides ${read.project}'s shared lineup · `}
      <button
        type="button"
        className="text-foreground underline underline-offset-2 outline-none hover:text-status-info focus-visible:text-status-info max-md:min-h-8"
        onClick={backToShared}
      >
        Go back to shared
      </button>
    </>
  ) : (
    <>
      <span className="font-medium text-foreground">Shared with all {read.project} loops.</span>
      {` Editing makes a copy for ${loop} only.`}
    </>
  );
  const ownerHelp = ownBlock ? `${read.project} → ${loop} in models.json.` : `${read.project}'s default in models.json; the first edit copies it into ${loop}'s own block.`;
  const harnesses = (
    <>
      {catalog ? (
        Object.entries(catalog.runners).map(([name, runner]) => {
          const line = (
            <span key={name} className="inline-flex items-center gap-1.5">
              <span className={cn("size-1.5 rounded-full", runner.available ? "bg-status-good" : "bg-status-bad", phone && "shrink-0")} />
              {harnessName(name)}
              {runner.available && harnessVersion(runner.version) !== null && ` ${harnessVersion(runner.version)}`}
              {!runner.available && " unavailable"}
              {/* A line of text is no target for a thumb, so a phone reads the reason where it stands. */}
              {phone && !runner.available && runner.reason ? `: ${runner.reason}` : null}
            </span>
          );
          if (phone) return line;
          return (
            <TapTooltip key={name} content={runner.available ? runner.version : (runner.reason ?? "unavailable")} className="max-w-80 whitespace-pre-line">
              {line}
            </TapTooltip>
          );
        })
      ) : (
        <span>
          {catalogState === "failed"
            ? "The harnesses could not be asked; type model ids."
            : "Asking the harnesses what they can run…"}
        </span>
      )}
      {!isRemote() && (
        <Tip content="Ask the harnesses again which models they offer">
          <Button
            variant="outline"
            size="sm"
            className="h-6 gap-1.5 px-2 text-xs max-md:h-8"
            disabled={catalogState === "loading"}
            onClick={refreshCatalog}
          >
            <RefreshCw className={cn("size-3", catalogState === "loading" && "animate-spin")} />
            Refresh models
          </Button>
        </Tip>
      )}
    </>
  );
  const verdict = previewing ? (
    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      <Loader2 aria-hidden className="size-3.5 animate-spin" />
      Checking…
    </span>
  ) : valid ? (
    <span className="inline-flex items-center gap-1.5 text-status-good">
      <CircleCheck aria-hidden className="size-3.5" />
      Valid
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-status-bad">
      <CircleAlert aria-hidden className="size-3.5" />
      {problemCount === 1 ? "1 problem" : `${problemCount} problems`}
      {firstProblemStage !== null && (
        <>
          <span aria-hidden>·</span>
          <button
            type="button"
            className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:text-foreground max-md:min-h-8 max-md:min-w-8"
            onClick={() => scrollToStage(firstProblemStage)}
          >
            {STAGE_NAMES[firstProblemStage] ?? firstProblemStage}
          </button>
        </>
      )}
    </span>
  );
  const savedLine = saved !== null && (
    <span className="inline-flex items-center gap-1.5 text-status-good">
      <CircleCheck aria-hidden className="size-3.5" />
      Saved {saved.count === 1 ? "1 change" : `${saved.count} changes`} at{" "}
      {tf.time(saved.at)}
    </span>
  );
  const applies = (
    <>
      {!dirty && saved !== null
        ? saved.orchestrator
          ? onRestart
            ? "The orchestrator change needs a restart to apply."
            : "The orchestrator picks it up when the loop next starts."
          : "Each stage uses it from its next call."
        : hasOrchestrator
          ? "Saved changes reach the executor and reviewers on their next call. The orchestrator needs a restart."
          : "Saved changes are used from each stage's next call."}
      <HelpTip label="Where the lineup is saved" className="ml-1.5 align-[-2px]">
        Saving rewrites {read.root}/models/models.json atomically, and only this project's keys.
      </HelpTip>
    </>
  );
  const twoSaves = dirty && orchestratorChanged && onRestart !== undefined;
  // A phone's buttons share the row's width; two ways to save fit 360px only in smaller type.
  const wide = phone ? "h-9 flex-1" : undefined;
  const half = phone ? "h-9 flex-1 px-1.5 text-xs" : undefined;
  const buttons = !dirty && saved !== null && saved.orchestrator && onRestart ? (
    <Button size="sm" className={wide} onClick={onRestart}>
      <RotateCw />
      Restart loop
    </Button>
  ) : discardArmed && dirty ? (
    <>
      {/* A phone asks it on the bar's line. */}
      {!phone && (
        <span className="text-sm font-medium">
          Discard {changeCount === 1 ? "this change" : `${changeCount} changes`}?
        </span>
      )}
      <Button size="sm" variant="ghost" className={wide} onClick={() => setDiscardArmed(false)}>
        Cancel
      </Button>
      <Button size="sm" variant="destructive" className={wide} onClick={reset}>
        Discard
      </Button>
    </>
  ) : (
    <>
      {phone && twoSaves ? (
        // The two ways to save need the row's width, so Discard is its icon.
        <Button size="icon" variant="ghost" aria-label="Discard" disabled={busy} onClick={reset}>
          <RotateCcw />
        </Button>
      ) : (
        <Button size="sm" variant="ghost" className={wide} disabled={!dirty || busy} onClick={reset}>
          <RotateCcw />
          Discard
        </Button>
      )}
      {/* An orchestrator change only applies from the next start: offer both. */}
      {twoSaves ? (
        <>
          <DisabledTip why={saving.why ?? (!valid ? "Fix the problems marked in the table first" : undefined)} className={wide} disabled={!valid || previewing || busy || saving.disabled}>
            <Button
              size="sm"
              variant="outline"
              className={half}
              disabled={!valid || previewing || busy || saving.disabled}
              onClick={() => void commit()}
            >
              Save for next start
            </Button>
          </DisabledTip>
          <DisabledTip why={saving.why ?? (!valid ? "Fix the problems marked in the table first" : undefined)} className={wide} disabled={!valid || previewing || busy || saving.disabled}>
            <Button
              size="sm"
              className={half}
              disabled={!valid || previewing || busy || saving.disabled}
              onClick={() => void commit(true)}
            >
              {!phone && <RotateCw />}
              {busy ? "Saving…" : "Save & restart now"}
            </Button>
          </DisabledTip>
        </>
      ) : (
        <DisabledTip why={saving.why ?? (!valid && dirty ? "Fix the problems marked in the table first" : undefined)} className={wide} disabled={!dirty || !valid || previewing || busy || saving.disabled}>
          <Button
            size="sm"
            className={wide}
            disabled={!dirty || !valid || previewing || busy || saving.disabled}
            onClick={() => void commit()}
          >
            {busy ? "Saving…" : "Save lineup"}
          </Button>
        </DisabledTip>
      )}
    </>
  );

  return (
    // On a phone a column as tall as the sheet, so the bar is at its foot even under a short form.
    <div className={phone ? "flex flex-1 flex-col gap-3" : "space-y-5"}>
      {phone ? (
        <div className="flex items-start gap-3 text-xs text-muted-foreground">
          <p className="min-w-0 flex-1">{owner}</p>
          {/* Beside the text, not in it: what a thumb hits around it would cover the button there. */}
          <HelpTip label="Where this lineup lives" className="mt-px">{ownerHelp}</HelpTip>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border px-3 py-2.5 text-xs">
          <p className="min-w-0 text-muted-foreground">
            {owner}
            <HelpTip label="Where this lineup lives" className="ml-1.5 align-[-2px]">
              {ownerHelp}
            </HelpTip>
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {harnesses}
          </div>
        </div>
      )}

        {read.shadows.length > 0 && (
          <div role="status" className="flex items-start gap-2.5 border border-l-2 border-status-warn/35 border-l-status-warn bg-status-warn/[0.05] px-3 py-2 text-sm">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-warn" />
            <p>
              {read.shadows.length === 1 ? "1 setting is" : `${read.shadows.length} settings are`} overridden on this machine
              and won't apply until {read.shadows.length === 1 ? "it's" : "they're"} unset.{" "}
              {phone ? "Open a stage marked ⚠ to see which." : "Hover the ⚠ for which."}
            </p>
          </div>
        )}

        <div className="border" role="group" aria-label="Stages">
          <div className="hidden grid-cols-[minmax(0,1fr)_9.5rem_9.5rem_6.5rem] gap-x-2 border-b py-2 pr-2.5 pl-3 text-xs font-semibold text-muted-foreground md:grid">
            <span>Stage</span>
            <span className="px-2">Harness</span>
            <span className="px-2">Model</span>
            <span className="px-2">Effort</span>
          </div>
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={groups.length > 1 ? group.label : undefined}>
              {groups.length > 1 && (
                <p className="px-3 pt-3 pb-0.5 text-xs font-semibold text-muted-foreground max-md:pt-2">
                  {group.label}
                </p>
              )}
              {group.stages.map((stage) => (
                <StageRow
                  key={stage}
                  phone={phone}
                  open={openStage === stage}
                  onToggle={() => {
                    if (openStage === stage) return setOpenStage(null);
                    // The stage that closes above may have pushed this one off the top.
                    flushSync(() => setOpenStage(stage));
                    document.getElementById(rowId(stage))?.scrollIntoView({ block: "nearest" });
                  }}
                  stage={stage}
                  schema={schema}
                  config={draft}
                  loop={loop}
                  resolved={resolved[stage]}
                  original={originals[stage]!}
                  overrides={read.shadows.filter((shadow) => shadow.stage === stage)}
                  catalog={catalog}
                  catalogLoading={catalogState === "loading"}
                  issues={placed.filter((issue) => issue.stage === stage)}
                  onChange={(edit) => change(stage, edit)}
                />
              ))}
            </div>
          ))}
        </div>

        <ReviewersSection
          blocks={[
            // The reviewer resolves its panel from the loop's block, then the
            // project's `@reviewer` (not shown here), then the default the page
            // shows, then the file's default, then the built-in panel.
            ...(loop === "default" ? [] : [{ key: loop, title: "This loop", inherits: "it uses the project's @reviewer panel if one is set, else the default's" }]),
            { key: "default", title: "Default", inherits: "the file's default panel runs if it names one, else the built-in panel" },
          ]}
          draft={draft}
          schema={schema}
          efforts={(runner) => {
            if (!takesEffort(schema, "review.correctness", runner)) return [];
            const known = catalog?.runners[runner]?.efforts;
            return known && known.length > 0 ? known : FALLBACK_EFFORTS;
          }}
          problems={reviewerIssues.map((issue) => issue.message)}
          onChange={changeReviewers}
        />

        {phone && (
          <div className="space-y-3 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 [overflow-wrap:anywhere]">{harnesses}</div>
            {/* Whole here: the bar's one line may cut it. */}
            {saving.why !== null && <p className="text-status-warn">{saving.why}</p>}
            <p>{applies}</p>
          </div>
        )}

        {unplaced.length > 0 && (
          <BadPanel title="This lineup can't be saved yet">
            <ul className="list-disc space-y-1 pl-4">
              {unplaced.map((issue) => (
                <li key={issue.problem}>{issue.message}</li>
              ))}
            </ul>
          </BadPanel>
        )}

        {failed !== null && (
          <BadPanel title="Not saved">
            <div className="whitespace-pre-wrap">
              {failed.kind === "refused" ? <CommandNotice error={failed.error} /> : failed.notice.text}
            </div>
          </BadPanel>
        )}

        {phone ? (
          <div className="sticky bottom-0 -mx-4 mt-auto -mb-4 border-t bg-background px-4 pt-1 pb-3">
            <div aria-live="polite">
              <p className="flex h-8 items-center gap-x-1.5 text-sm whitespace-nowrap">
                {dirty && discardArmed ? (
                  <span className="truncate font-medium">{discardQuestion(changeCount)}</span>
                ) : dirty ? (
                  <>
                    <span className="size-1.5 shrink-0 rounded-full bg-status-info" aria-hidden />
                    {/* The count gives way before the verdict: the rows are marked too. */}
                    <span className="min-w-0 truncate font-semibold">{changesLabel}</span>
                    <span className="text-muted-foreground/50" aria-hidden>·</span>
                    {/* Where a save is not offered nothing judged the draft either, so the reason stands for the verdict. */}
                    {saving.why === null ? <span className="shrink-0">{verdict}</span> : <span className="min-w-0 truncate text-muted-foreground">{saving.why}</span>}
                  </>
                ) : saved !== null ? (
                  savedLine
                ) : (
                  <span className="truncate text-muted-foreground">{saving.why ?? "No unsaved changes"}</span>
                )}
              </p>
            </div>
            <div className="flex items-center gap-1.5">{buttons}</div>
          </div>
        ) : (
          <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t bg-background px-4 py-3 sm:flex-nowrap">
            <div className="min-w-0 basis-full sm:basis-auto sm:flex-1" aria-live="polite">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                {dirty ? (
                  <>
                    <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
                    <span className="font-semibold">{changesLabel}</span>
                    <span className="text-muted-foreground/50" aria-hidden>·</span>
                    {verdict}
                  </>
                ) : saved !== null ? (
                  savedLine
                ) : (
                  <span className="text-muted-foreground">No unsaved changes</span>
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {applies}
              </p>
              <LocalOnlyNote route="/api/lineup/save" className="mt-0.5 block" />
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {buttons}
            </div>
          </div>
        )}

    </div>
  );
}

/** A refusal, in the square red-edged panel the dashboard's other notices use. */
function BadPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2.5 border border-l-2 border-status-bad/35 border-l-status-bad bg-status-bad/[0.05] px-3 py-2.5 text-sm">
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-bad" />
      <div className="min-w-0 space-y-1">
        <p className="font-semibold text-status-bad">{title}</p>
        <div className="break-words text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- one stage */

/**
 * A table cell is always drawn as a box with its caret: a cell that only
 * showed it was editable on hover read as plain text, and was missed.
 */
function cellTrigger(changed: boolean, problem = false): string {
  return cn(
    "h-8 w-full min-w-0 border border-border px-2 py-0 text-sm",
    changed && "text-status-info",
    problem && "border-status-bad",
  );
}

/** What a stage takes no effort for, said in the cell rather than as a bare dash. */
function NoEffort({ runner, phone }: { runner: string; phone: boolean }) {
  // No column head says "Effort" above it on a phone, so the whole sentence is there.
  if (phone) return <p className="text-xs text-muted-foreground">{harnessName(runner)} takes no effort setting for this stage.</p>;
  return (
    <TapTooltip content={<>{harnessName(runner)} takes no effort setting for this stage.</>} className="max-w-64">
      <button type="button" className="px-2 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground max-md:min-h-8">
        Not used
      </button>
    </TapTooltip>
  );
}

/** A model picker while the harnesses are first being asked: the current value, and why it cannot open yet. */
function LoadingModel({ label, name }: { label: string; name: string }) {
  return (
    <Tip content="Asking the harnesses which models they offer…">
      <div
        role="status"
        aria-label={label}
        className={cn(cellTrigger(false), "flex items-center gap-1.5 text-muted-foreground")}
      >
        <span className="min-w-0 flex-1 truncate">{name || "Loading models…"}</span>
        <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
      </div>
    </Tip>
  );
}

/** One editable value, with a button that puts just this cell back while it differs from the file. */
function Cell({
  changed,
  revertTo,
  onRevert,
  override,
  children,
}: {
  changed: boolean;
  revertTo: string;
  onRevert: () => void;
  /** Set when an environment variable makes the stage run something else, so this value will not apply. */
  override?: { variable: string; actual: string };
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div
        className={cn(
          "min-w-0 flex-1",
          override &&
            "[&_[data-slot=select-value]]:text-status-warn [&_[data-slot=select-value]]:line-through [&_[data-slot=select-value]]:decoration-status-warn/50 [&_input]:text-status-warn [&_input]:line-through [&_input]:decoration-status-warn/50",
        )}
      >
        {children}
      </div>
      {override && (
        <TapTooltip
          className="max-w-72"
          content={
            <>
              <span className="font-semibold">Overridden on this machine.</span> {override.variable} makes it run{" "}
              {override.actual || "something else"}. Unset it for this setting to apply.
            </>
          }
        >
          <button
            type="button"
            aria-label={`Overridden by ${override.variable}`}
            className="inline-flex size-6 shrink-0 items-center justify-center text-status-warn outline-none max-md:size-8"
          >
            <TriangleAlert aria-hidden className="size-3.5" />
          </button>
        </TapTooltip>
      )}
      {changed && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onRevert}
              aria-label={`Back to ${revertTo}`}
              className="inline-flex size-6 shrink-0 items-center justify-center text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground max-md:size-8"
            >
              <RotateCcw aria-hidden className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            Back to {revertTo}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

/** A stage on a phone: what it runs, in a row that opens its fields under it. */
function StageHead({
  name,
  line,
  edited,
  problem,
  overridden,
  open,
  onToggle,
}: {
  name: string;
  line: string;
  edited: boolean;
  problem: boolean;
  overridden: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={cn(PRESS, "flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left")}>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          {name}
          {edited && (
            <>
              <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
              <span className="sr-only">unsaved</span>
            </>
          )}
          {problem && (
            <>
              <CircleAlert aria-hidden className="size-3.5 shrink-0 text-status-bad" />
              <span className="sr-only">has a problem</span>
            </>
          )}
          {overridden && (
            <>
              <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-warn" />
              <span className="sr-only">overridden on this machine</span>
            </>
          )}
        </span>
        <span className="block text-xs [overflow-wrap:anywhere] text-muted-foreground">{line}</span>
      </span>
      <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
    </button>
  );
}

function StageRow({
  phone,
  open,
  onToggle,
  stage,
  schema,
  config,
  loop,
  resolved,
  original,
  overrides,
  catalog,
  catalogLoading,
  issues,
  onChange,
}: {
  /** Drawn as one row that opens, not as a line of the table. */
  phone: boolean;
  /** Its fields are shown; read on a phone only. */
  open: boolean;
  onToggle: () => void;
  stage: string;
  schema: RuntimeSchema;
  config: JsonObject;
  loop: string;
  resolved: LineupRead["resolved"]["stages"][string] | undefined;
  /** The stage as last read, so an unsaved edit can be marked and put back cell by cell. */
  original: StageValues;
  /** Environment variables that win over this stage's fields while the supervisor runs. */
  overrides: readonly Shadow[];
  catalog: HarnessCatalogView | null;
  /** The harnesses are being asked for the first time: no catalogue to pick from yet. */
  catalogLoading: boolean;
  /** The resolver's problems with this stage, shown on the row they are about. */
  issues: readonly LineupIssue[];
  onChange: (edit: StageChange) => void;
}) {
  const { runner, model, effort, fallback, fallbackEfforts } = stageValues(config, loop, stage, resolved, schema);
  // What the last harness switch changed besides the harness, with the values
  // to put back. Shown only while the row still holds what the switch made of
  // it, against the same saved stage: a Discard, a Go back to shared or a save
  // in between makes its Undo mean something else, so it goes.
  const [switched, setSwitched] = useState<{ key: string; text: string; undo: StageChange } | null>(null);
  const ownBlock = isObject(config[loop]);
  const switchKey = JSON.stringify([runner, model, effort, fallback, original, ownBlock]);
  const note = switched !== null && switched.key === switchKey ? switched : null;
  const edit = (change: StageChange) => {
    setSwitched(null);
    onChange(change);
  };
  const runners = schema.runnersFor[stage] ?? schema.runners;
  const agentTool = schema.agentToolStages.includes(stage);
  const runnerCatalog = catalog?.runners[runner];
  const choices = choicesFor(stage, runner, schema, runnerCatalog);
  // A model the catalogue does not list is still shown and kept: the harness
  // may know it, or the operator may be ahead of the catalogue.
  const listed = choices.some((choice) => choice.id === model);
  const [custom, setCustom] = useState(false);
  const suggestions = knownModels(config, runner);
  const listId = `models-${stage.replace(/\./g, "-")}-${runner}`;
  // The chosen model's own effort levels when the harness reports them per
  // model (Opus 4.6 has no xhigh, for example), else what the CLI accepts.
  const effortCatalog = catalog?.runners[runner];
  const modelEfforts = effortCatalog?.models.find((entry) => entry.id === model)?.efforts;
  const efforts = modelEfforts?.length ? modelEfforts : effortCatalog?.efforts.length ? effortCatalog.efforts : FALLBACK_EFFORTS;
  const pickerChoices = [...choices, ...(model !== "" && !listed ? [{ id: model, label: `${model} (not in catalogue)` }] : [])];
  const useSelect = choices.length > 0 && !custom;
  // Until the harnesses first answer there is nothing to pick from; say so
  // rather than dropping the picker to a free-text box.
  const loadingModels = catalogLoading && runnerCatalog === undefined && !custom && choices.length === 0;
  const problemField = (field: string) => issues.some((issue) => issue.field === field);
  const aliasOnly = agentTool && runner === "claude" && !isNamedAgent(schema, stage, runner);
  const fallbackChoices = fallbackChoicesFor(stage, runner, model, schema, catalog, config);

  // The chain as it runs: the stage's own, else the resolver's default route.
  const chain = fallback.length ? fallback : schema.defaultFallbacks;
  const addable = fallbackChoices.filter((choice) => !chain.includes(choice.id) && !(choice.id === model && choice.runner === runner));
  // A pick goes ahead of the default route rather than replacing it: the
  // default (Opus) stays the last resort unless the operator removes it.
  const addFallback = (id: string) => {
    const base = [...chain];
    let at = base.length;
    while (at > 0 && schema.defaultFallbacks.includes(base[at - 1]!)) at -= 1;
    edit({ fallback: [...base.slice(0, at), id, ...base.slice(at)] });
  };
  const setFallbackAt = (index: number, value: string) => {
    const next = [...fallback];
    next[index] = value;
    // Effort belongs to the selected model; a replacement starts at its default.
    const efforts = { ...fallbackEfforts };
    delete efforts[fallback[index]!];
    edit({ fallback: next, fallbackEfforts: Object.keys(efforts).length ? efforts : null });
  };
  const moveFallback = (index: number, direction: -1 | 1) => {
    const next = [...fallback];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    edit({ fallback: next });
  };

  const changed = stageChanges(config, original, loop, stage, resolved, schema);
  const edited = changed.runner || changed.model || changed.effort || changed.fallback;
  const name = STAGE_NAMES[stage] ?? stage;
  // What the environment makes this stage run instead, cell by cell: the
  // resolver reports the stage as it runs, so its value is the variable's.
  const override = (field: Shadow["field"]): { variable: string; actual: string } | undefined => {
    const shadow = overrides.find((entry) => entry.field === field);
    if (shadow === undefined) return undefined;
    const actual =
      field === "runner"
        ? harnessName(resolved?.runner ?? "")
        : field === "model"
          ? modelName(resolved?.model ?? "", resolved?.runner ?? runner, catalog?.runners[resolved?.runner ?? runner], schema.aliasTargets)
          : effortName(resolved?.effort ?? "");
    return { variable: shadow.variable, actual };
  };
  // The harness is put back with its model, effort and fallbacks: they were chosen for it.
  const revertHarness = () =>
    edit({
      runner: original.runner,
      model: original.model,
      effort: original.effort === "" ? null : original.effort,
      fallback: original.fallback.length ? original.fallback : null,
      fallbackEfforts: Object.keys(original.fallbackEfforts).length ? original.fallbackEfforts : null,
    });

  const frame = {
    id: rowId(stage),
    "data-edited": edited || undefined,
    className: cn(
      "group/row scroll-mt-4 border-b border-border/50 last:border-b-0",
      edited && "bg-status-info/[0.06] shadow-[inset_2px_0_0_var(--color-status-info)]",
      issues.length > 0 && "bg-status-bad/[0.06] shadow-[inset_2px_0_0_var(--color-status-bad)]",
    ),
  };
  const head = phone ? (
    <StageHead
      name={name}
      line={stageLine(harnessName(runner), modelName(model, runner, runnerCatalog, schema.aliasTargets))}
      edited={edited}
      problem={issues.length > 0}
      overridden={overrides.length > 0}
      open={open}
      onToggle={onToggle}
    />
  ) : null;
  const issueText = issues.map((issue) =>
    phone ? (
      <p key={issue.problem} className="text-xs [overflow-wrap:anywhere] text-status-bad">{issue.message}</p>
    ) : (
      <TapTooltip key={issue.problem} content={issue.problem} className="max-w-80 whitespace-pre-line">
        <p className="text-xs text-status-bad">{issue.message}</p>
      </TapTooltip>
    ),
  );

  // Closed, only the fields are left out: the row stays mounted, so a custom id
  // being typed and the note of the last switch are there when it opens again.
  if (phone && !open) {
    return (
      <div {...frame}>
        {head}
        {issues.length > 0 && <div className="space-y-1 px-3 pb-2">{issueText}</div>}
      </div>
    );
  }

  return (
    <div {...frame}>
      {head}
      <div className="grid grid-cols-1 items-center gap-x-2 gap-y-1.5 py-2 pr-2.5 pl-3 max-md:pt-0.5 max-md:pr-3 md:grid-cols-[minmax(0,1fr)_9.5rem_9.5rem_6.5rem]">
        <div className="min-w-0 py-0.5">
          {!phone && (
            <p className="flex items-center gap-1.5 text-sm font-medium">
              {name}
              {edited && (
                <>
                  <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
                  <span className="sr-only">unsaved</span>
                </>
              )}
            </p>
          )}
          {STAGE_BRIEF[stage] !== undefined &&
            (phone ? (
              <p className="text-xs text-muted-foreground">{STAGE_HELP[stage] ?? STAGE_BRIEF[stage]}</p>
            ) : STAGE_HELP[stage] !== undefined ? (
              // Focusable, so the full sentence reaches keyboard users too, not only a hover.
              <TapTooltip content={STAGE_HELP[stage]} className="max-w-72">
                <button type="button" className="block text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground max-md:min-h-8">
                  {STAGE_BRIEF[stage]}
                </button>
              </TapTooltip>
            ) : (
              <p className="text-xs text-muted-foreground">{STAGE_BRIEF[stage]}</p>
            ))}
        </div>

        <Cell changed={changed.runner} revertTo={harnessName(original.runner)} onRevert={revertHarness} override={override("runner")}>
          <Select
            value={runner}
            onValueChange={(next) => {
              // A runner change arrives with a model that runner accepts, so
              // the resolver is not asked to judge an opencode id on claude.
              const nextChoices = choicesFor(stage, next, schema, catalog?.runners[next]);
              const nextModel = nextChoices.some((choice) => choice.id === model)
                ? model
                : (nextChoices[0]?.id ?? knownModels(config, next)[0] ?? "");
              setCustom(false);
              const dropsEffort = !takesEffort(schema, stage, next);
              const dropsFallbacks = agentTool && next === "claude";
              // Straight to onChange, not `edit`: `edit` clears the note this
              // switch is about to set.
              onChange({
                runner: next,
                ...(dropsEffort ? { effort: null } : {}),
                model: nextModel,
                ...(dropsFallbacks ? { fallback: null, fallbackEfforts: null } : {}),
              });
              // Say what the switch changed besides the harness, so a model,
              // an effort or a fallback chain is never replaced unseen.
              const said: string[] = [];
              if (nextModel !== model) said.push(`Model set to ${modelName(nextModel, next, catalog?.runners[next], schema.aliasTargets) || "none"}`);
              if (dropsEffort && effort !== "") said.push("effort cleared");
              if (dropsFallbacks && fallback.length > 0) {
                said.push(fallback.length === 1 ? "its fallback removed" : `its ${fallback.length} fallbacks removed`);
              }
              const after = stageValues(
                setStage(config, loop, stage, { runner: next, model: nextModel, ...(dropsEffort ? { effort: null } : {}), ...(dropsFallbacks ? { fallback: null, fallbackEfforts: null } : {}) }, schema.stages),
                loop, stage, resolved, schema,
              );
              setSwitched(said.length === 0 ? null : {
                // A switch always leaves the loop with its own block (the edit copies it in).
                key: JSON.stringify([after.runner, after.model, after.effort, after.fallback, original, true]),
                text: `${said.join("; ")}.`.replace(/^./, (first) => first.toUpperCase()),
                undo: {
                  runner,
                  model,
                  effort: effort === "" ? null : effort,
                  fallback: fallback.length ? fallback : null,
                  fallbackEfforts: Object.keys(fallbackEfforts).length ? fallbackEfforts : null,
                },
              });
            }}
          >
            <SelectTrigger id={`${stage}-runner`} aria-label={`${name} harness`} className={cellTrigger(changed.runner, problemField("runner"))}>
              <SelectValue>
                <HarnessMark runner={runner} className="size-3.5" />
                {harnessName(runner)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {runners.map((option) => (
                <SelectItem key={option} value={option}>
                  <HarnessMark runner={option} className="size-3.5" />
                  {harnessName(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Cell>

        <Cell
          changed={changed.model}
          revertTo={modelName(original.model, original.runner, catalog?.runners[original.runner], schema.aliasTargets)}
          onRevert={() => edit({ model: original.model })}
          override={override("model")}
        >
          {loadingModels ? (
            <LoadingModel label={`${name} model`} name={modelName(model, runner, runnerCatalog, schema.aliasTargets)} />
          ) : useSelect ? (
            <Select
              value={model}
              onValueChange={(next) => {
                if (next === CUSTOM) {
                  setCustom(true);
                  return;
                }
                edit({ model: next });
              }}
            >
              <SelectTrigger id={`${stage}-model`} aria-label={`${name} model`} className={cellTrigger(changed.model, problemField("model"))}>
                <SelectValue placeholder="Pick a model">
                  {model === "" ? undefined : modelName(model, runner, runnerCatalog, schema.aliasTargets)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {groupModels(pickerChoices, runner, runnerCatalog, schema.aliasTargets).map(group => (
                  <SelectGroup key={group.label}>
                    <SelectLabel>{group.label}</SelectLabel>
                    {group.choices.map(choice => {
                      const shown = modelName(choice.id, runner, runnerCatalog, schema.aliasTargets);
                      return (
                        <SelectItem key={choice.id} value={choice.id}>
                          {shown}
                          {!shown.includes(choice.id) && <span className="text-xs text-muted-foreground">{choice.id}</span>}
                          {!listed && choice.id === model && <span className="text-xs text-muted-foreground">not in catalogue</span>}
                        </SelectItem>
                      );
                    })}
                  </SelectGroup>
                ))}
                {!aliasOnly && (
                  <SelectGroup>
                    <SelectLabel>Custom model</SelectLabel>
                    <SelectItem value={CUSTOM}>Other id…</SelectItem>
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id={`${stage}-model`}
              aria-label={`${name} model`}
              list={listId}
              value={model}
              spellCheck={false}
              autoComplete="off"
              placeholder={runner === "opencode" ? "provider/model" : "model id"}
              onChange={(event) => edit({ model: event.target.value })}
              className={cellTrigger(changed.model, problemField("model"))}
            />
          )}
        </Cell>

        {takesEffort(schema, stage, runner) ? (
          <Cell
            changed={changed.effort}
            revertTo={effortName(original.effort)}
            onRevert={() => edit({ effort: original.effort === "" ? null : original.effort })}
            override={override("effort")}
          >
            <Select
              value={effort === "" ? "__none" : effort}
              onValueChange={(next) => edit({ effort: next === "__none" ? null : next })}
            >
              <SelectTrigger id={`${stage}-effort`} aria-label={`${name} effort`} className={cellTrigger(changed.effort, problemField("effort"))}>
                <SelectValue>{effortName(effort)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">Default</SelectItem>
                {[...new Set([...efforts, ...(effort ? [effort] : [])])].map((option) => (
                  <SelectItem key={option} value={option}>
                    {effortName(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Cell>
        ) : (
          <NoEffort runner={runner} phone={phone} />
        )}
      </div>

      {(note !== null || issues.length > 0) && (
        <div className="space-y-1 px-3 pb-2">
          {issueText}
          {note !== null && (
            <p role="status" className="border-l-2 border-status-info bg-status-info/[0.08] px-2 py-1 text-xs">
              {note.text}{" "}
              <button
                type="button"
                className="underline underline-offset-2 outline-none hover:text-status-info focus-visible:text-status-info max-md:min-h-8"
                onClick={() => edit(note.undo)}
              >
                Undo
              </button>
            </p>
          )}
        </div>
      )}

      {!useSelect && !loadingModels && (
        <>
          <datalist id={listId}>
            {[...new Set([...choices.map((choice) => choice.id), ...suggestions])].map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          {custom && choices.length > 0 ? (
            <p className="-mt-1 pb-2 pl-3 text-xs md:pl-[calc(50%+1rem)]">
              <button type="button" className="text-muted-foreground hover:text-foreground max-md:min-h-8" onClick={() => setCustom(false)}>
                Back to the catalogue
              </button>
            </p>
          ) : runnerCatalog && !runnerCatalog.available && phone ? (
            <p className="-mt-1 px-3 pb-2 text-xs [overflow-wrap:anywhere] text-status-warn">
              {harnessName(runner)} could not be asked for its models; type the id.{runnerCatalog.reason ? ` ${runnerCatalog.reason}` : null}
            </p>
          ) : runnerCatalog && !runnerCatalog.available ? (
            <TapTooltip content={runnerCatalog.reason} className="max-w-80 whitespace-pre-line">
              <p className="-mt-1 pb-2 pl-3 text-xs text-status-warn">{harnessName(runner)} could not be asked for its models; type the id.</p>
            </TapTooltip>
          ) : null}
        </>
      )}
      {useSelect && aliasOnly && (
        <p className="-mt-1 pb-2 pl-3 text-xs text-muted-foreground">Agent-tool call on Claude Code: takes an alias, not a full id.</p>
      )}

      {agentTool && runner !== "claude" && (
        <div className="mr-2.5 mb-2 ml-6 border-t border-border/50 pt-2.5 max-md:mx-3">
          <div className="mb-1.5 flex items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                Fallback order
                {changed.fallback && (
                  <>
                    <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
                    <span className="sr-only">unsaved</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label="Back to the saved fallback order"
                          onClick={() =>
                            edit({
                              fallback: original.fallback.length ? original.fallback : null,
                              fallbackEfforts: Object.keys(original.fallbackEfforts).length ? original.fallbackEfforts : null,
                            })
                          }
                          className="inline-flex size-5 items-center justify-center text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground max-md:size-8"
                        >
                          <RotateCcw aria-hidden className="size-3" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>Back to the saved fallback order</TooltipContent>
                    </Tooltip>
                  </>
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Tried top to bottom when {modelName(model, runner, runnerCatalog, schema.aliasTargets) || "the primary model"} fails.
              </p>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" disabled={addable.length === 0}>
                  <Plus className="size-3" /> Add fallback <ChevronDown className="size-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-80 min-w-72 overflow-y-auto">
                {[...new Set(addable.map((choice) => choice.runner))].map((group) => (
                  <DropdownMenuGroup key={group}>
                    <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <HarnessMark runner={group} className="size-3.5" />
                      {harnessName(group)}
                    </DropdownMenuLabel>
                    {addable.filter((choice) => choice.runner === group).map((choice) => {
                      const shown = modelName(choice.id, choice.runner, catalog?.runners[choice.runner], schema.aliasTargets);
                      return (
                        <DropdownMenuItem key={`${choice.runner}-${choice.id}`} onSelect={() => addFallback(choice.id)}>
                          {shown}
                          {!shown.includes(choice.id) && <span className="ml-auto pl-3 text-xs text-muted-foreground">{choice.id}</span>}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuGroup>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {fallback.length === 0 ? (
            <ol className="border-l" aria-label={`Default fallback route for ${name}`}>
              {schema.defaultFallbacks.map((id, index) => {
                const routeRunner = fallbackRunnerFor(id, schema);
                return (
                  <li key={id} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 py-1 pl-2.5 text-sm max-md:min-h-9">
                    <span className="text-right text-xs text-muted-foreground">{index + 1}</span>
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      <HarnessMark runner={routeRunner} className="size-3.5" />
                      {modelName(id, routeRunner, catalog?.runners[routeRunner], schema.aliasTargets)}
                    </span>
                    <TapTooltip className="max-w-80" content="Used while this stage names no fallbacks of its own; one you add goes ahead of it">
                      <span className="border px-1.5 text-[10px] text-muted-foreground max-md:relative max-md:after:absolute max-md:after:-inset-x-1 max-md:after:-inset-y-2.5">default</span>
                    </TapTooltip>
                  </li>
                );
              })}
            </ol>
          ) : (
            <ol className="border-l">
              {fallback.map((value, index) => {
                const routeRunner = fallbackRunnerFor(value, schema);
                const available = fallbackChoices.filter(
                  (choice) => choice.id === value || (!fallback.includes(choice.id) && !(choice.id === model && choice.runner === runner)),
                );
                const options = fallbackChoices.filter((choice) => choice.runner === routeRunner);
                if (!options.some((choice) => choice.id === value)) {
                  options.push({ id: value, runner: routeRunner, label: value });
                }
                const routeCatalog = catalog?.runners[routeRunner];
                const modelEfforts = routeCatalog?.models.find((entry) => entry.id === value)?.efforts;
                const routeEfforts = modelEfforts?.length ? modelEfforts : routeCatalog?.efforts.length ? routeCatalog.efforts : FALLBACK_EFFORTS;
                const routeEffort = fallbackEfforts[value] ?? "";
                const position = `Fallback ${index + 1}`;
                return (
                  <li key={`${value}-${index}`} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 py-0.5 pl-2.5 sm:grid-cols-[1.25rem_9.5rem_minmax(0,1fr)_6.5rem_auto]">
                    <span className="text-right text-xs text-muted-foreground">{index + 1}</span>
                    <Select
                      value={routeRunner}
                      onValueChange={(runner) => {
                        const choice = available.find((entry) => entry.runner === runner);
                        if (choice) setFallbackAt(index, choice.id);
                      }}
                    >
                      <SelectTrigger aria-label={`${position} harness for ${name}`} className={cellTrigger(false)}>
                        <SelectValue>
                          <HarnessMark runner={routeRunner} className="size-3.5" />
                          {harnessName(routeRunner)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {runners.map((option) => (
                          <SelectItem key={option} value={option} disabled={option !== routeRunner && !available.some((choice) => choice.runner === option)}>
                            <HarnessMark runner={option} className="size-3.5" />
                            {harnessName(option)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={value} onValueChange={(value) => setFallbackAt(index, value)}>
                      <SelectTrigger aria-label={`${position} model for ${name}`} className={cn(cellTrigger(false), "max-sm:col-start-2")}>
                        <SelectValue>{modelName(value, routeRunner, routeCatalog, schema.aliasTargets)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {groupModels(options, routeRunner, routeCatalog, schema.aliasTargets).map(group => (
                          <SelectGroup key={group.label}>
                            <SelectLabel>{group.label}</SelectLabel>
                            {group.choices.map(choice => {
                              const shown = modelName(choice.id, routeRunner, routeCatalog, schema.aliasTargets);
                              return (
                                <SelectItem key={choice.id} value={choice.id} disabled={!available.some((entry) => entry.id === choice.id && entry.runner === routeRunner) && choice.id !== value}>
                                  {shown}
                                  {!shown.includes(choice.id) && <span className="text-xs text-muted-foreground">{choice.id}</span>}
                                  {choice.id !== value && fallback.includes(choice.id) && <span className="text-xs text-muted-foreground">already in the chain</span>}
                                  {choice.id !== value && choice.id === model && routeRunner === runner && <span className="text-xs text-muted-foreground">primary model</span>}
                                </SelectItem>
                              );
                            })}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                    {/* Only Codex takes an effort per fallback; elsewhere the column holds a dash, as the table does. */}
                    {routeRunner === "codex" ? (
                      <Select
                        value={routeEffort || "__none"}
                        onValueChange={(effort) => {
                          const efforts = { ...fallbackEfforts };
                          if (effort === "__none") delete efforts[value];
                          else efforts[value] = effort;
                          edit({ fallbackEfforts: Object.keys(efforts).length ? efforts : null });
                        }}
                      >
                        <SelectTrigger aria-label={`${position} effort for ${name}`} className={cn(cellTrigger(false), "max-sm:col-start-2")}>
                          <SelectValue>{effortName(routeEffort)}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none">Default</SelectItem>
                          {[...new Set([...routeEfforts, ...(routeEffort ? [routeEffort] : [])])].map((effort) => (
                            <SelectItem key={effort} value={effort}>{effortName(effort)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Tip content="Only Codex takes an effort per fallback">
                        <span className="hidden px-2 text-sm text-muted-foreground/50 sm:block">—</span>
                      </Tip>
                    )}
                    <div className="col-start-3 row-start-1 flex shrink-0 sm:col-start-auto sm:row-start-auto">
                      <Button type="button" variant="ghost" size="icon" className="size-7 max-md:size-8" disabled={index === 0} onClick={() => moveFallback(index, -1)}>
                        <ArrowUp className="size-3" /><span className="sr-only">Move fallback up</span>
                      </Button>
                      <Button type="button" variant="ghost" size="icon" className="size-7 max-md:size-8" disabled={index === fallback.length - 1} onClick={() => moveFallback(index, 1)}>
                        <ArrowDown className="size-3" /><span className="sr-only">Move fallback down</span>
                      </Button>
                      <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-destructive max-md:size-8" onClick={() => {
                        const next = fallback.filter((_, candidate) => candidate !== index);
                        const efforts = { ...fallbackEfforts };
                        delete efforts[value];
                        edit({ fallback: next.length ? next : null, fallbackEfforts: Object.keys(efforts).length ? efforts : null });
                      }}>
                        <X className="size-3" /><span className="sr-only">Remove fallback</span>
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
