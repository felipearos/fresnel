/**
 * The plugin doctor, from the page's side of the process boundary.
 *
 * The page never talks to a plugin's backend, and never runs a plugin: it
 * runs the harness's `plugins/plugin-doctor.ts`, which runs each enabled plugin's own
 * `doctor` command and holds it to that plugin's allowlist. So this module
 * names one script and its flags, and knows nothing about what any plugin
 * checks or repairs — the checks, their words and their repairs all arrive in
 * the answer.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects, so the
 * route asks for one run and reads a view: a timeout or a missing `bun` is a
 * failed view with a `problem`, never a 500.
 *
 * The doctor runs with `RALPH_PLUGINS` and `RALPH_PROJECT_PLUGINS` removed, so
 * the project's own config and the host's list say which plugins are enabled:
 * a page is not a run, and one started from a loop's shell must not inherit
 * that run's override, nor the list that loop's project had when it started.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import { DOCTOR_DISABLE_REPAIR, DOCTOR_HISTORY_KINDS } from "./contracts";
import type {
  DoctorAction,
  DoctorCheckStatus,
  DoctorCheckView,
  DoctorHistoryEntry,
  DoctorHistoryKind,
  DoctorPluginView,
  DoctorStepResult,
  DoctorStepView,
  DoctorView,
} from "./contracts";

export interface DoctorRequest {
  action: DoctorAction;
  plugin: string | null;
  check: string | null;
  repair: string | null;
}

export interface DoctorAdapter {
  run(loop: string, request: DoctorRequest): Promise<DoctorView>;
}

export interface DoctorAdapterConfig {
  harness: Harness;
  /** The loop's worktree: the doctor's folder and its state root. */
  root: string;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const failed = (problem: string): Omit<DoctorView, "loop"> => ({ plugins: [], steps: [], stopped: null, history: [], problem });

const CHECK_STATUSES: readonly DoctorCheckStatus[] = ["pass", "fail", "skipped"];
const STEP_RESULTS: readonly DoctorStepResult[] = ["repaired", "failed", "not-repairable"];

function narrowCheck(value: unknown): DoctorCheckView | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const status = text(value.status) as DoctorCheckStatus | null;
  if (id === null || status === null || !CHECK_STATUSES.includes(status)) return null;
  return {
    id,
    label: text(value.label) ?? id,
    status,
    detail: text(value.detail) ?? "",
    repairs: Array.isArray(value.repairs)
      ? value.repairs.filter(isRecord).flatMap((row) => {
          const repairId = text(row.id);
          return repairId === null ? [] : [{ id: repairId, label: text(row.label) ?? repairId, default: row.default === true }];
        })
      : [],
  };
}

function narrowStep(value: unknown): DoctorStepView | null {
  if (!isRecord(value)) return null;
  const check = text(value.check);
  const result = text(value.result) as DoctorStepResult | null;
  if (check === null || result === null || !STEP_RESULTS.includes(result)) return null;
  return { check, action: text(value.action), result, why: text(value.why) ?? "" };
}

function narrowHistory(value: unknown): DoctorHistoryEntry | null {
  if (!isRecord(value)) return null;
  const plugin = text(value.plugin);
  const kind = text(value.kind) as DoctorHistoryKind | null;
  if (plugin === null || kind === null || !DOCTOR_HISTORY_KINDS.includes(kind)) return null;
  return {
    at: text(value.at) ?? "",
    plugin,
    run: text(value.run),
    kind,
    via: value.via === "operator" || value.via === "fix-all" ? value.via : null,
    check: text(value.check),
    action: text(value.action),
    result: text(value.result) ?? "",
    why: text(value.why) ?? "",
  };
}

/**
 * Narrow the doctor's JSON. A doctor that failed prints its reason as an
 * `error` in place of a diagnosis, and that is the view's problem.
 */
function narrowDoctor(value: unknown): Omit<DoctorView, "loop"> {
  if (!isRecord(value) || value.version !== 1) throw new Error("printed an answer that is not version 1");
  const error = text(value.error);
  if (error !== null) return failed(error);
  const plugins: DoctorPluginView[] = (Array.isArray(value.plugins) ? value.plugins : [])
    .filter(isRecord)
    // A plugin without a doctor has no panel: it has nothing to diagnose.
    .filter((row) => row.supported !== false)
    .flatMap((row): DoctorPluginView[] => {
      const plugin = text(row.plugin);
      if (plugin === null) return [];
      const report = isRecord(row.report) ? row.report : null;
      const checks = Array.isArray(report?.checks) ? report.checks.map(narrowCheck) : [];
      if (report === null || checks.length === 0 || checks.some((check) => check === null)) {
        return [{ plugin, title: plugin, checks: [], problem: text(row.why) ?? "the plugin's doctor did not answer" }];
      }
      return [{ plugin, title: text(report.title) ?? plugin, checks: checks as DoctorCheckView[], problem: null }];
    });
  return {
    plugins,
    steps: (Array.isArray(value.steps) ? value.steps : []).map(narrowStep).filter((step): step is DoctorStepView => step !== null),
    stopped: text(value.stopped),
    history: (Array.isArray(value.history) ? value.history : [])
      .map(narrowHistory)
      .filter((entry): entry is DoctorHistoryEntry => entry !== null),
    problem: null,
  };
}

/** The doctor's command surface: one script, and the one repair it carries out itself. */
export const DOCTOR_SURFACE = {
  script: "plugins/plugin-doctor.ts",
  args: [],
  flags: { plugin: "--plugin", repair: "--repair", fixAll: "--fix-all" },
  // A Fix all can wait on a runtime starting and several bounded plugin calls;
  // it stays under `server.ts`'s `idleTimeout`.
  timeoutMs: 240_000,
  /** Removed, never set: the lists on disk decide, not an inherited run. */
  without: ["RALPH_PLUGINS", "RALPH_PROJECT_PLUGINS"],
  answersOnFailure: true,
  narrow: narrowDoctor,
  /** Turns the plugin off for the project, so the page asks for confirmation. */
  disableRepair: DOCTOR_DISABLE_REPAIR,
} as const satisfies HarnessSurface<Omit<DoctorView, "loop">> & Record<string, unknown>;

export function createDoctorAdapter(config: DoctorAdapterConfig): DoctorAdapter {
  const at = config.harness.at({ root: config.root });
  const { flags } = DOCTOR_SURFACE;
  return {
    run: async (loop, request) => {
      const args: string[] = [];
      if (request.plugin !== null) args.push(flags.plugin, request.plugin);
      if (request.action === "repair") args.push(flags.repair, `${request.check ?? ""}:${request.repair ?? ""}`);
      if (request.action === "fix-all") args.push(flags.fixAll);
      const answer = await at.ask(DOCTOR_SURFACE, { args });
      return { loop, ...(answer.ok ? answer.value : failed(answer.why)) };
    },
  };
}
