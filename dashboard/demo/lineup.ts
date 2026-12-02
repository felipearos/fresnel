/**
 * The lineup resolver, ported for the browser-only demo (#105).
 *
 * Live, the lineup editor's routes shell out to `models.ts` (validate, resolve)
 * and read `lineup-editor.ts` (`projectView`, `mergeProjectView`); neither can
 * run in a visitor's browser. This is a port of the parts the editor needs,
 * reading its rules from `lineup-rules.ts`. Each function names the one it
 * mirrors, and `lineup.test.ts` pins the problems, the resolved lineups and
 * the project views to the live ones over a corpus of configs, so a change in
 * models.ts that is not repeated here fails that test.
 *
 * Left out, because the demo has none: the environment overrides
 * (`RALPH_MODEL_<STAGE>`, `RALPH_RUNNER_<STAGE>`) and the on-disk migration of
 * a pre-project file (`loadConfig`).
 *
 * Browser-safe: it imports only `../contracts`, erased types and `./lineup-rules`;
 * `lineupIssues` is ported (`demoLineupIssues`) rather than imported for that reason.
 */
import { LOOP_ROLES, type LoopRole } from "../contracts";
import type { JsonObject, LineupIssue, ResolvedLineup, ResolvedStage } from "../../lineup/contracts";
import { ALL_STAGES, BUILT_IN_STAGES, DEFAULT_ROLE, EFFORT_RUNNERS_FOR_ALL, LEGACY_PROJECT, LINEUP_SCHEMAS, PROJECT_ID, RUNNERS_FOR_ALL } from "./lineup-rules";

type Role = LoopRole;

const RULES = LINEUP_SCHEMAS.coder;
const RUNNERS = RULES.runners;
const ALIASES = RULES.aliasTargets;
const AGENT_TOOL_STAGES = new Set(RULES.agentToolStages);
const DEFAULT_FALLBACKS = RULES.defaultFallbacks;
const CLAUDE_ID_PREFIX = RULES.claudeIdPrefix ?? "claude-";
const MODEL_ID = new RegExp(RULES.modelId.pattern);
const PROVIDER_PREFIX = RULES.modelId.providerPrefix;

const stagesFor = (role: Role): readonly string[] => LINEUP_SCHEMAS[role].stages;
const isRole = (value: string): value is Role => (LOOP_ROLES as readonly string[]).includes(value);
// `in`, not `hasOwn`, as models.ts tests it.
const isAlias = (model: string): boolean => model in ALIASES;

const isPlainObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `fallbackRunner` in models.ts. */
function fallbackRunner(model: string): string {
  if (isAlias(model) || model.startsWith("claude-")) return "claude";
  return model.includes("/") ? "opencode" : "codex";
}

const isAgentToolCall = (stage: string, runner: string): boolean => runner === "claude" && AGENT_TOOL_STAGES.has(stage);
const isClaudeId = (model: string): boolean => model.startsWith(CLAUDE_ID_PREFIX) && !model.includes("/");
const takesEffort = (stage: string, runner: string): boolean => (EFFORT_RUNNERS_FOR_ALL[stage] ?? []).includes(runner);

/** `whyNotAModelFor` in models.ts, word for word. */
function whyNotAModelFor(stage: string, model: string, runner: string, route: "primary" | "fallback" = "primary"): string | null {
  if (!MODEL_ID.test(model)) {
    return `has characters a model id cannot: ${JSON.stringify(model)}.`;
  }
  if (isAgentToolCall(stage, runner) && route === "fallback" && !isAlias(model)) {
    return (
      `is '${model}', but a Claude fallback is an Agent call, whose model is one of: ` +
      `${Object.keys(ALIASES).join(", ")}. A full id is refused there — name it as the stage's own model instead.`
    );
  }
  if (isAgentToolCall(stage, runner) && !isAlias(model) && !isClaudeId(model)) {
    return (
      `is '${model}', but on the 'claude' runner that stage is a named Claude agent, whose model is one of: ` +
      `${Object.keys(ALIASES).join(", ")}, or a full 'claude-…' id.`
    );
  }
  if (stage === "executor" && runner === "claude" && isAlias(model)) {
    return (
      `is '${model}', an Agent-tool alias, but the executor on the 'claude' runner is a ` +
      `\`claude -p\` process the usage ledger attributes by full id. Name it: ` +
      `${ALIASES[model]}.`
    );
  }
  if (runner !== "claude" && isAlias(model)) {
    return (
      `is '${model}', which is one of the Agent tool's aliases — it means nothing to the ` +
      `'${runner}' runner. Name a model that runner has.`
    );
  }
  if (PROVIDER_PREFIX[runner] === "required" && !model.includes("/")) {
    return `is '${model}', but ${runner} names a model 'provider/model'. Run \`opencode models\` for the list.`;
  }
  if (PROVIDER_PREFIX[runner] === "forbidden" && model.includes("/")) {
    return `is '${model}', but ${runner} names a model without a provider prefix.`;
  }
  return null;
}

/** `whyNotARunnerFor` in models.ts. */
function whyNotARunnerFor(stage: string, runner: string): string | null {
  if (!RUNNERS.includes(runner)) {
    return `is '${runner}', which is not a harness this loop knows: ${RUNNERS.join(", ")}.`;
  }
  const runners = RUNNERS_FOR_ALL[stage] ?? [];
  if (!runners.includes(runner)) {
    return `is '${runner}', which cannot run '${stage}'. That stage runs on: ${runners.join(", ")}.`;
  }
  return null;
}

interface Configured {
  model: string;
  runner: string;
  effort?: string;
  fallback?: string[];
  fallbackEfforts?: Record<string, string>;
}

/** `readStage` in models.ts: one stage of a block, every problem collected. */
function readStage(block: JsonObject, stage: string, where: string, problems: string[], stages: readonly string[]): Configured | null {
  const [head, tail] = stage.split(".");
  let node: unknown = block[head!];
  if (tail) {
    if (!isPlainObject(node)) {
      problems.push(`${where} is missing '${stage}' (there is no '${head}' section).`);
      return null;
    }
    node = node[tail];
  }
  // Absent with a built-in default is not a problem: the stage runs that.
  if (node === undefined && BUILT_IN_STAGES[stage] !== undefined) return null;
  if (!isPlainObject(node)) {
    problems.push(`${where} is missing '${stage}'. A block is a complete lineup — name all ${stages.length} stages.`);
    return null;
  }
  const runner = node.runner;
  if (typeof runner !== "string" || runner.trim() === "") {
    problems.push(
      `${where} '${stage}.runner' must be a non-empty string — the harness that runs it: ` +
        `${(RUNNERS_FOR_ALL[stage] ?? []).join(", ")}.`,
    );
    return null;
  }
  const badRunner = whyNotARunnerFor(stage, runner.trim());
  if (badRunner) {
    problems.push(`${where} '${stage}.runner' ${badRunner}`);
    return null;
  }
  const model = node.model;
  if (typeof model !== "string" || model.trim() === "") {
    problems.push(`${where} '${stage}.model' must be a non-empty string.`);
    return null;
  }
  const wrong = whyNotAModelFor(stage, model.trim(), runner.trim());
  if (wrong) {
    problems.push(`${where} '${stage}.model' ${wrong}`);
    return null;
  }
  const effort = node.effort;
  if (effort !== undefined) {
    if (!takesEffort(stage, runner.trim())) {
      problems.push(
        `${where} sets 'effort' on '${stage}', but nothing passes an effort to it on '${runner.trim()}'. ` +
          `That stage takes one on: ${(EFFORT_RUNNERS_FOR_ALL[stage] ?? []).join(", ")}.`,
      );
    } else if (typeof effort !== "string" || effort.trim() === "") {
      problems.push(`${where} '${stage}.effort' must be a non-empty string.`);
    }
  }
  const fallback = node.fallback;
  let fallbacks: string[] | undefined;
  if (fallback !== undefined) {
    if (!AGENT_TOOL_STAGES.has(stage)) {
      problems.push(
        `${where} sets 'fallback' on '${stage}'. Ordered fallback routes belong only to ` +
          `${[...AGENT_TOOL_STAGES].join(", ")}.`,
      );
    } else if (runner.trim() === "claude") {
      problems.push(
        `${where} sets 'fallback' on '${stage}', whose runner is already 'claude'. ` +
          `That stage IS the in-session Agent call — there is nothing to fall back from.`,
      );
    } else {
      // A scalar is still accepted, as models.ts accepts it.
      const raw = typeof fallback === "string" ? [fallback] : fallback;
      if (!Array.isArray(raw) || raw.length === 0 || raw.some((value) => typeof value !== "string" || value.trim() === "")) {
        problems.push(`${where} '${stage}.fallback' must be a non-empty model id or an ordered, non-empty array of model ids.`);
      } else {
        fallbacks = raw.map((value) => (value as string).trim());
        const seen = new Set<string>();
        for (const candidate of fallbacks) {
          if (seen.has(candidate)) {
            problems.push(`${where} '${stage}.fallback' repeats '${candidate}'. Each fallback route must be unique.`);
            continue;
          }
          seen.add(candidate);
          const fallbackRoute = fallbackRunner(candidate);
          const wrongFallback = whyNotAModelFor(stage, candidate, fallbackRoute, "fallback");
          if (wrongFallback) problems.push(`${where} '${stage}.fallback' entry '${candidate}' ${wrongFallback}`);
          if (candidate === model.trim() && fallbackRoute === runner.trim()) {
            problems.push(`${where} '${stage}.fallback' repeats its primary route '${candidate}' on '${fallbackRoute}'.`);
          }
        }
      }
    }
  }
  let fallbackEfforts: Record<string, string> | undefined;
  if (node.fallbackEfforts !== undefined) {
    if (!isPlainObject(node.fallbackEfforts)) {
      problems.push(`${where} '${stage}.fallbackEfforts' must map Codex fallback model ids to non-empty efforts.`);
    } else {
      fallbackEfforts = {};
      for (const [id, value] of Object.entries(node.fallbackEfforts)) {
        if (!fallbacks?.includes(id) || fallbackRunner(id) !== "codex") {
          problems.push(`${where} '${stage}.fallbackEfforts' names '${id}', which is not a configured Codex fallback.`);
        } else if (typeof value !== "string" || !/^[a-z]+$/.test(value.trim())) {
          problems.push(`${where} '${stage}.fallbackEfforts' for '${id}' must be a non-empty effort name.`);
        } else {
          fallbackEfforts[id] = value.trim();
        }
      }
    }
  }
  return {
    model: model.trim(),
    runner: runner.trim(),
    effort: typeof effort === "string" ? effort.trim() : undefined,
    fallback: fallbacks,
    fallbackEfforts,
  };
}

/** `namesStage` in models.ts: presence, not shape. */
function namesStage(block: JsonObject, stage: string): boolean {
  const [head, tail] = stage.split(".");
  if (!tail) return head! in block;
  const node = block[head!];
  return isPlainObject(node) && tail in node;
}

/** `readBlock` in models.ts: the role's stages, and (unless shared) none it does not run. */
function readBlock(block: JsonObject, where: string, role: Role, problems: string[], shared = false): Map<string, Configured | null> {
  const stages = stagesFor(role);
  const read = new Map<string, Configured | null>();
  for (const stage of stages) read.set(stage, readStage(block, stage, where, problems, stages));
  if (shared) return read;
  for (const stage of ALL_STAGES) {
    if (stages.includes(stage) || !namesStage(block, stage)) continue;
    problems.push(`${where} names '${stage}', which a ${role} loop does not run. Its stages are: ${stages.join(", ")}.`);
  }
  return read;
}

/** `roleKey` in models.ts: `@triager` is a role default; `@nobody` a problem. */
function roleKey(key: string): { role: Role } | { problem: string } | null {
  if (!key.startsWith("@")) return null;
  const named = key.slice(1);
  if (isRole(named)) return { role: named };
  return { problem: `names no role. A role default is one of: ${LOOP_ROLES.map((role) => `@${role}`).join(", ")}.` };
}

/** `STAGE_HEADS` and `isBareLoopBlock` in models.ts. */
const STAGE_HEADS = [...new Set(ALL_STAGES.map((stage) => stage.split(".")[0]!))];
const isBareLoopBlock = (value: unknown): boolean => isPlainObject(value) && STAGE_HEADS.some((head) => head in value);

/** `namedKeys` in models.ts: neither commentary nor `default`. */
const namedKeys = (config: JsonObject): string[] => Object.keys(config).filter((key) => !key.startsWith("$") && key !== "default");

/** `collectProblems` in models.ts: every problem in a candidate `models.json`, or `[]`. */
export function demoLineupProblems(config: unknown, roles?: Record<string, Record<string, Role>>): string[] {
  if (!isPlainObject(config)) {
    return [`models.json must be a JSON object keyed by project id, with a 'default' block.`];
  }
  const problems: string[] = [];
  const defaultBlock = config.default;
  if (!isPlainObject(defaultBlock)) {
    problems.push(`models.json has no 'default' block. Every loop falls back to it.`);
  } else {
    readBlock(defaultBlock, "models.json 'default'", DEFAULT_ROLE, problems);
  }
  for (const project of namedKeys(config)) {
    const block = config[project];
    if (isBareLoopBlock(block)) {
      problems.push(
        `models.json '${project}' is a loop block outside any project. Loop blocks nest under ` +
          `their project's id: { "${LEGACY_PROJECT}": { "${project}": {…} } }.`,
      );
      continue;
    }
    if (!PROJECT_ID.test(project)) {
      problems.push(`models.json '${project}' is not a project id (lowercase, a-z0-9 . _ -).`);
      continue;
    }
    if (!isPlainObject(block)) {
      problems.push(`models.json '${project}' must be an object of loop blocks.`);
      continue;
    }
    for (const loop of Object.keys(block)) {
      if (loop.startsWith("$")) continue;
      const keyed = roleKey(loop);
      if (keyed !== null && "problem" in keyed) {
        problems.push(`models.json '${project}.${loop}' ${keyed.problem}`);
        continue;
      }
      const loopBlock = block[loop];
      if (!isPlainObject(loopBlock)) {
        problems.push(`models.json '${project}.${loop}' must be an object holding a complete lineup.`);
        continue;
      }
      // Unknown loops are judged as coders, as models.ts judges them.
      const role = keyed !== null && "role" in keyed
        ? keyed.role
        : (loop === "default" ? DEFAULT_ROLE : roles?.[project]?.[loop] ?? DEFAULT_ROLE);
      readBlock(loopBlock, `models.json '${project}.${loop}'`, role, problems);
    }
  }
  return problems;
}

/**
 * `lineupJson(resolveLineup({ config, env: {}, loopName, project, role }), …)`
 * in models.ts: one loop's lineup with no environment overrides, throwing the
 * same message where the resolver throws.
 */
export function demoResolveLineup(config: JsonObject, options: { project?: string; loop: string; role?: Role }): ResolvedLineup {
  const { project, loop: loopName } = options;
  const role = options.role ?? DEFAULT_ROLE;
  const stages = stagesFor(role);
  const problems: string[] = [];

  const defaultBlock = config.default;
  if (!isPlainObject(defaultBlock)) {
    throw new Error(`models.json has no 'default' block. Every loop falls back to it.`);
  }
  const bare = namedKeys(config).filter((key) => isBareLoopBlock(config[key]));
  if (bare.length > 0) {
    throw new Error(
      `models.json has loop blocks outside any project: ${bare.join(", ")}. ` +
        `Loop blocks nest under their project's id, e.g. { "${LEGACY_PROJECT}": { "${bare[0]}": {…} } }.`,
    );
  }
  const projectBlock = project === undefined || project.startsWith("$") ? undefined : config[project];
  if (projectBlock !== undefined && !isPlainObject(projectBlock)) {
    throw new Error(`models.json '${project}' must be an object of loop blocks.`);
  }
  const pick = (key: string): { block: JsonObject; where: string } | undefined => {
    if (projectBlock === undefined || key.startsWith("$")) return undefined;
    const block = projectBlock[key];
    if (block === undefined) return undefined;
    if (!isPlainObject(block)) {
      throw new Error(`models.json '${project}.${key}' must be an object holding a complete lineup.`);
    }
    return { block, where: `models.json '${project}.${key}'` };
  };
  if (projectBlock !== undefined) {
    for (const key of Object.keys(projectBlock)) {
      const keyed = roleKey(key);
      if (keyed !== null && "problem" in keyed) throw new Error(`models.json '${project}.${key}' ${keyed.problem}`);
    }
  }
  // The loop's own block, then `@<role>`, then the project's `default`, then the file's.
  const own = pick(loopName);
  const roleDefault = own === undefined ? pick(`@${role}`) : undefined;
  const projectDefault = own === undefined && roleDefault === undefined ? pick("default") : undefined;
  const named = own ?? roleDefault ?? projectDefault;
  const namedSource: ResolvedStage["source"] = own !== undefined ? "loop" : roleDefault !== undefined ? "role" : "project";

  const fromDefault = new Map<string, Configured | null>();
  const fromNamed = new Map<string, Configured | null>();
  for (const stage of stages) {
    fromDefault.set(stage, readStage(defaultBlock, stage, "models.json 'default'", problems, stages));
  }
  if (named) {
    const shared = named === projectDefault;
    for (const [stage, configured] of readBlock(named.block, named.where, role, problems, shared)) fromNamed.set(stage, configured);
  }
  if (problems.length > 0) throw new Error(problems.join("\n       "));

  // Shaped as `lineupJson` writes it: a field only when the stage has it.
  const out: Record<string, ResolvedStage> = {};
  for (const stage of stages) {
    const fromBlock = named ? fromNamed.get(stage) : fromDefault.get(stage);
    const builtIn = fromBlock === null || fromBlock === undefined;
    const configured: Configured = builtIn ? { ...BUILT_IN_STAGES[stage]! } : fromBlock;
    const { runner } = configured;
    const effort = takesEffort(stage, runner) ? configured.effort : undefined;
    const fallbackEfforts = runner !== "claude" ? configured.fallbackEfforts : undefined;
    const fallback = AGENT_TOOL_STAGES.has(stage) && runner !== "claude" ? (configured.fallback ?? [...DEFAULT_FALLBACKS]) : undefined;
    out[stage] = {
      model: configured.model.trim(),
      runner,
      ...(effort !== undefined ? { effort } : {}),
      ...(fallback !== undefined ? { fallback } : {}),
      ...(fallbackEfforts !== undefined ? { fallbackEfforts } : {}),
      source: named && !builtIn ? namedSource : "default",
    };
  }
  return { ...(project === undefined ? {} : { project }), loop: loopName, role, stages: out };
}

/** `projectView` in lineup-editor.ts: one project's blocks over its `default`. */
export function demoProjectView(config: JsonObject, project: string): JsonObject {
  const block = isPlainObject(config[project]) ? config[project] : {};
  const view: JsonObject = { default: isPlainObject(block.default) ? block.default : config.default };
  for (const [loop, value] of Object.entries(block)) {
    // `@<role>` defaults are not loops; `demoMergeProjectView` carries them through.
    if (loop !== "default" && !loop.startsWith("@")) view[loop] = value;
  }
  return structuredClone(view);
}

/**
 * `mergeProjectView` in lineup-editor.ts: an edited view written back under
 * the project's key and nowhere else, as the live save's `fileFor` does.
 */
export function demoMergeProjectView(file: JsonObject, project: string, view: JsonObject): JsonObject {
  const next = structuredClone(file);
  const current = isPlainObject(file[project]) ? file[project] : {};
  const wanted: JsonObject = {};
  const inherited = JSON.stringify(view.default) === JSON.stringify(file.default);
  if ("default" in current || !inherited) wanted.default = view.default;
  for (const [loop, value] of Object.entries(view)) {
    if (loop !== "default" && !loop.startsWith("$") && !loop.startsWith("@")) wanted[loop] = value;
  }
  const block: JsonObject = {};
  for (const [key, value] of Object.entries(current)) {
    if (key.startsWith("$") || key.startsWith("@")) block[key] = value;
    else if (key in wanted) block[key] = wanted[key];
  }
  for (const [key, value] of Object.entries(wanted)) if (!(key in block)) block[key] = value;
  if (Object.keys(block).length === 0) delete next[project];
  else next[project] = block;
  return next;
}

/**
 * `readsBlock` in lineup/adapter.ts: the block a loop resolves from in `file`,
 * named as the resolver's problems name it — its own, else its role's
 * `@<role>`, else the project's `default`, else the file's.
 */
export function demoReadsBlock(file: JsonObject, project: string, loop: string, role?: string): string {
  const block = isPlainObject(file[project]) ? file[project] : {};
  if (isPlainObject(block[loop])) return `${project}.${loop}`;
  if (role !== undefined && isPlainObject(block[`@${role}`])) return `${project}.@${role}`;
  if (isPlainObject(block.default)) return `${project}.default`;
  return "default";
}

const ISSUE_FIELDS: Record<string, string> = {
  runner: "Harness",
  model: "Model",
  effort: "Effort",
  fallback: "Fallback",
  fallbackEfforts: "Fallback effort",
};

/**
 * `lineupIssues` in lineup/contracts.ts, which the demo cannot import (it is
 * outside `dashboard/`): each problem tied to one of `stages` when it is about
 * the block the loop reads, else left whole and unplaced.
 */
export function demoLineupIssues(problems: readonly string[], stages: readonly string[], scope: { reads: string }): LineupIssue[] {
  // Longest first, so `fallbackEfforts` is not read as `fallback` plus a stray suffix.
  const fields = Object.keys(ISSUE_FIELDS).sort((left, right) => right.length - left.length).join("|");
  const fieldPattern = new RegExp(`^'([^']+)\\.(${fields})' (.*)$`, "s");
  return problems.map((problem): LineupIssue => {
    const unplaced: LineupIssue = { stage: null, field: null, message: problem, problem };
    const block = /^models\.json '([^']+)' (.*)$/s.exec(problem);
    if (!block || block[1] !== scope.reads) return unplaced;
    const rest = block[2]!;
    const field = fieldPattern.exec(rest);
    if (field && stages.includes(field[1]!)) {
      return { stage: field[1]!, field: field[2]!, message: `${ISSUE_FIELDS[field[2]!]} ${field[3]!}`, problem };
    }
    const sets = /^sets '([A-Za-z]+)' on '([^']+)'/.exec(rest);
    if (sets && sets[1]! in ISSUE_FIELDS && stages.includes(sets[2]!)) {
      return { stage: sets[2]!, field: sets[1]!, message: rest.replace(/^s/, "S"), problem };
    }
    const missing = /^is missing '([^']+)'/.exec(rest);
    if (missing && stages.includes(missing[1]!)) {
      return { stage: missing[1]!, field: null, message: "This stage is not set in the lineup.", problem };
    }
    const extra = /^names '([^']+)', which an? ([\w-]+) loop does not run/.exec(rest);
    if (extra && stages.includes(extra[1]!)) {
      return { stage: extra[1]!, field: null, message: `A ${extra[2]!} loop does not run this stage.`, problem };
    }
    return unplaced;
  });
}
