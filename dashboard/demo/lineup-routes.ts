/**
 * The demo's lineup editor (#105, #311): read, preview and save, over
 * `DEMO_MODELS_JSON` judged by the browser-safe ports in `./lineup` (pinned to
 * models.ts by `lineup.test.ts`). One handler per route-table row, typed by
 * that row (`RouteHandler<Id, DemoContext>`), as `edits.ts`'s `DEMO_EDITS`. A
 * saved view is one more `DemoEdit`, appended through `DemoContext.log`, the
 * router's simulated store; the crew ignores it. The editor's catalogue and
 * model updates are reads in `world-reads.ts`.
 *
 * A refused request answers in the live lineup server's `{ error, message }`
 * shape, as a `RouteRefusal`. A save the resolver refuses answers its
 * `LineupSave` beside the error, which a `RouteRefusal` has no room for: it
 * throws `LineupInvalid`, and the router answers it with `lineupInvalidOf`,
 * as it answers an onboarding `Refusal`.
 *
 * Browser-safe: no Node or Bun module, directly or through what it imports.
 * It imports `decisions.ts` for types only, since `decisions.ts` imports this
 * module.
 */
import { json } from "../command-requests";
import { LOOP_ROLES, type LoopRole } from "../contracts";
import type { RouteRefusal } from "../route-table";
import type { JsonObject, LineupPreview, LineupRead, LineupSave, ResolvedLineup } from "../../lineup/contracts";
import { DEMO_MAX_EDITS, EDITS_FULL } from "./controls";
import type { DemoHandlers, DemoLog } from "./decisions";
import { isObject } from "./edits";
import { demoLineupIssues, demoLineupProblems, demoMergeProjectView, demoProjectView, demoReadsBlock, demoResolveLineup } from "./lineup";
import { LINEUP_SCHEMAS } from "./lineup-rules";
import type { DemoEdit, DemoProjectFacts } from "./world";
import { DEMO_LINEUP_ROOT } from "./world-reads";

/**
 * The demo's `models.json` (#105), what every project reads until the visitor
 * saves a lineup: a complete coder `default` on Claude and no project blocks.
 * A save merges the project's view under its own key, as the live save does;
 * `router-lineup.test.ts` pins that this seed is valid.
 */
export const DEMO_MODELS_JSON: JsonObject = {
  $comment: "The demo's model lineup: every project reads 'default' until its own lineup is saved.",
  default: {
    orchestrator: { runner: "claude", model: "claude-opus-5-6", effort: "medium" },
    executor: { runner: "claude", model: "claude-sonnet-5-6" },
    mapper: { runner: "claude", model: "sonnet" },
    review: {
      standards: { runner: "claude", model: "sonnet", effort: "high" },
      spec: { runner: "claude", model: "opus", effort: "high" },
      correctness: { runner: "claude", model: "claude-opus-5-6", effort: "high" },
    },
  },
};

/** A lineup request refused, in the live lineup server's `{ error, message }` shape. */
class LineupRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly error = "LineupRequestError",
  ) {
    super(message);
  }
}

/** A save the resolver refused: the live 400 says the `LineupSave` beside its error. */
export class LineupInvalid extends Error {
  constructor(readonly saved: LineupSave) {
    super("the resolver refused the lineup");
  }
}

export const lineupInvalidOf = (refusal: LineupInvalid): Response =>
  json({ error: "LineupInvalid", message: refusal.message, ...refusal.saved }, 400);

/** A lineup selector, as the live server's `optionalSelector` reads one: absent, or text. */
function lineupSelector(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new LineupRefusal(400, `'${name}' must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * The asked role, as the live server's `roleSelector` judges its shape; a
 * well-formed role the runtime does not know is the CLI's refusal live, a 400
 * as well.
 */
function lineupRole(value: unknown): LoopRole | undefined {
  const named = lineupSelector(value, "role");
  if (named === undefined) return undefined;
  if (!/^[a-z][a-z-]{0,23}$/.test(named)) throw new LineupRefusal(400, `'role' must be a role name, not '${named}'`);
  if (!(LOOP_ROLES as readonly string[]).includes(named)) throw new LineupRefusal(400, `unknown role '${named}'; one of ${LOOP_ROLES.join(", ")}`);
  return named as LoopRole;
}

/**
 * The asked root, as the live adapter's `resolveRoot` judges it: absent, the
 * demo's one root by its path, or its index `0`. Anything else is the live
 * 400, so a save never lands on a root the live editor would refuse.
 */
function lineupRoot(value: unknown): void {
  const named = lineupSelector(value, "root");
  if (named === undefined || named === "0" || named.replace(/\/+$/, "") === DEMO_LINEUP_ROOT) return;
  throw new LineupRefusal(400, `unknown root '${named}'; configured roots: ${DEMO_LINEUP_ROOT}`);
}

/** A lineup POST's body, as the live server's `parseBody` reads it: JSON, and an object. */
async function lineupBody(request: Request): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    throw new LineupRefusal(400, "could not read the request body");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LineupRefusal(400, "the request body is not valid JSON");
  }
  if (!isObject(parsed)) throw new LineupRefusal(400, "the request body must be a JSON object");
  return parsed;
}

/** Each roster loop's role, keyed by project as `collectProblems` takes it, with the asked loop's role over the roster's. */
const rolesOf = (facts: DemoProjectFacts, loop: string, role: LoopRole): Record<string, Record<string, LoopRole>> => ({
  [facts.project.id]: { ...Object.fromEntries(facts.snapshot.roster.map((entry) => [entry.name, entry.role])), [loop]: role },
});

/**
 * The demo's `models.json` as `project` reads it: the seed with that
 * project's saved views merged in, oldest first, so the newest stands. Other
 * projects' views are left out: a save writes only its own project's key, so
 * they change nothing this project reads or is judged on. A stored view the
 * demo would refuse (a hand-edited store) is skipped, so a read degrades to the
 * lineup before it rather than failing.
 */
function lineupFileOf(edits: readonly DemoEdit[], project: string, roles: Record<string, Record<string, LoopRole>>): JsonObject {
  let file = DEMO_MODELS_JSON;
  for (const edit of edits) {
    if (edit.kind !== "lineup" || edit.project !== project) continue;
    const next = demoMergeProjectView(file, project, edit.view);
    if (demoLineupProblems(next, roles).length === 0) file = next;
  }
  return file;
}

/**
 * A candidate file judged as the live preview judges it (`previewCandidate`):
 * the validator's problems, else the resolver's, which may still refuse.
 */
function judgeLineup(file: JsonObject, project: string, loop: string, role: LoopRole, roles: Record<string, Record<string, LoopRole>>): { problems: string[]; resolved: ResolvedLineup | null } {
  const problems = demoLineupProblems(file, roles);
  if (problems.length > 0) return { problems, resolved: null };
  try {
    return { problems: [], resolved: demoResolveLineup(file, { project, loop, role }) };
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)], resolved: null };
  }
}

/**
 * The lineup editor's loop (#105): the one asked for, else `ralph` as the
 * live adapter's `resolveLoop` defaults, and the role it is edited as. A
 * loop not on the roster is a 404. The role the request names wins, as the
 * live adapter's `roleOf` lets the caller's role win; absent, the roster's.
 */
const lineupLoopOf = (facts: DemoProjectFacts, asked: string | undefined, askedRole: LoopRole | undefined): { loop: string; role: LoopRole } => {
  const loop = asked ?? "ralph";
  const entry = facts.snapshot.roster.find((candidate) => candidate.name === loop);
  if (entry === undefined) throw new LineupRefusal(404, `no loop '${loop}' in the roster`);
  return { loop, role: askedRole ?? entry.role };
};

/**
 * `GET /api/lineup` (#105): the project's view of the demo's models.json and
 * the loop's resolved lineup, as `LineupRead`. As the live read, a role the
 * file cannot resolve under falls back to the role-less resolution.
 */
const lineupReadRow = (facts: DemoProjectFacts, edits: readonly DemoEdit[], search: URLSearchParams): LineupRead => {
  lineupRoot(search.get("root"));
  const asked = lineupSelector(search.get("loop"), "loop");
  const { loop, role } = lineupLoopOf(facts, asked, lineupRole(search.get("role")));
  const project = facts.project.id;
  const file = lineupFileOf(edits, project, rolesOf(facts, loop, role));
  let resolved: ResolvedLineup;
  try {
    resolved = demoResolveLineup(file, { project, loop, role });
  } catch {
    resolved = demoResolveLineup(file, { project, loop });
  }
  return {
    root: DEMO_LINEUP_ROOT,
    project,
    loop,
    config: demoProjectView(file, project),
    resolved,
    schema: LINEUP_SCHEMAS[resolved.role as LoopRole] ?? LINEUP_SCHEMAS.coder,
    shadows: [],
  };
};

/**
 * What a write judges: the body as the live server reads it, the view merged
 * into the file as it stands. Synchronous on purpose: a save calls it after
 * its only await, so the reload, the judgement and the append run as one step
 * and another save in the same tab can never land between them.
 */
function lineupWriteOf(facts: DemoProjectFacts, log: DemoLog, body: Record<string, unknown>, nowMs: number) {
  lineupRoot(body.root);
  const asked = lineupSelector(body.loop, "loop");
  const askedRole = lineupRole(body.role);
  if (!isObject(body.config)) throw new LineupRefusal(400, "'config' must be a JSON object");
  const view = body.config;
  const { loop, role } = lineupLoopOf(facts, asked, askedRole);
  // Reading the body yielded: judge against the store as it stands now, as Mark read (`controls.ts`) does.
  log.reload(nowMs);
  const project = facts.project.id;
  const roles = rolesOf(facts, loop, role);
  const file = demoMergeProjectView(lineupFileOf(log.edits(), project, roles), project, view);
  const { problems, resolved } = judgeLineup(file, project, loop, role, roles);
  return { project, loop, role, roles, view, file, problems, resolved, valid: problems.length === 0 };
}

/**
 * `POST /api/lineup/save` (#105): a valid save is kept as a `lineup` edit, so
 * it survives a reload and Reset clears it; a refused one is the live 400 and
 * nothing is kept.
 */
async function lineupSaveRow(facts: DemoProjectFacts, log: DemoLog, request: Request, nowMs: number): Promise<LineupSave> {
  const { project, loop, roles, view, file, problems, valid } = lineupWriteOf(facts, log, await lineupBody(request), nowMs);
  const saved: LineupSave = { root: DEMO_LINEUP_ROOT, project, loop, valid, problems };
  if (!valid) throw new LineupInvalid(saved);
  // A save replaces the project's newest saved view in its slot when the file
  // reads the same either way, so re-saving does not fill the log every other
  // write shares. Only then: a view merges into the file before it
  // (`demoMergeProjectView` keeps `default` by presence), so dropping an
  // older one can change what a newer one means.
  const edits = log.edits();
  const newest = edits.reduce((found, edit, at) => (edit.kind === "lineup" && edit.project === project ? at : found), -1);
  if (newest >= 0) {
    const candidate = edits.map((edit, at): DemoEdit => (at === newest ? { kind: "lineup", at: edit.at, project, view } : edit));
    if (JSON.stringify(lineupFileOf(candidate, project, roles)) === JSON.stringify(file)) {
      log.replaceEdit(newest, candidate[newest]!);
      return saved;
    }
  }
  if (edits.length >= DEMO_MAX_EDITS) throw new LineupRefusal(409, EDITS_FULL, "DemoLogFull");
  log.appendEdit({ kind: "lineup", at: log.editAt(nowMs), project, view });
  return saved;
}

/** A row's answer, or its `LineupRefusal` as the live lineup server's `{ error, message }`. */
async function answered<Body>(answer: () => Body | Promise<Body>): Promise<{ body: Body } | RouteRefusal> {
  try {
    return { body: await answer() };
  } catch (error) {
    if (error instanceof LineupRefusal) return { status: error.status, error: error.error, message: error.message };
    throw error;
  }
}

export const DEMO_LINEUP_ROUTES = {
  "GET /api/lineup": ({ search, context }) => answered(() => lineupReadRow(context.project(), context.log.edits(), search)),

  /** `POST /api/lineup/preview` (#105): judged as the live preview judges it; nothing is kept. */
  "POST /api/lineup/preview": ({ context }) =>
    answered(async (): Promise<LineupPreview> => {
      const { project, loop, role, file, problems, resolved, valid } = lineupWriteOf(context.project(), context.log, await lineupBody(context.request), context.nowMs);
      const schema = LINEUP_SCHEMAS[(resolved?.role as LoopRole | undefined) ?? role] ?? LINEUP_SCHEMAS.coder;
      return {
        root: DEMO_LINEUP_ROOT,
        project,
        loop,
        valid,
        problems,
        issues: valid ? [] : demoLineupIssues(problems, schema.stages, { reads: demoReadsBlock(file, project, loop, role) }),
        resolved,
        schema,
        shadows: [],
      };
    }),

  "POST /api/lineup/save": ({ context }) => answered(() => lineupSaveRow(context.project(), context.log, context.request, context.nowMs)),
} satisfies DemoHandlers;
