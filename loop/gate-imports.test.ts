/**
 * No role's gate borrows from another role's gate (#314), and every role's
 * gate waits through the gate runner (#326), pinned statically in the manner
 * of `dashboard/read-only.test.ts`.
 *
 * A helper one gate takes from another ties the two together: changing either
 * then has to move the other's code too, and two such changes in flight
 * collide. Shared helpers live in a module that is not a gate
 * (`loop/gate-runner.ts` for the wait, `frontier/pull-requests.ts`,
 * `frontier/plan.ts`, `tracker/command.ts`, `ci-doctor/gh.ts`,
 * `ci-doctor/wait-policy.ts`, `ci-doctor/retry-wiring.ts`).
 *
 * One exception: the triager's gate wraps the coder's gate (#323), so it, and
 * only it, imports `frontier/frontier-gate.ts`. Every other module takes the
 * wait helpers from the runner, where they live; the coder's gate no longer
 * re-exports them (#326).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { ROLE_DESCRIPTORS, ROLES } from "../roles/roles";

const ROOT = resolve(__dirname, "..");

/** The coder's gate: the one gate module whose name is not `<role>/gate.ts`. */
const CODER_GATE = "frontier/frontier-gate.ts";

/** The triager's gate, the one module allowed to import the coder's gate: it wraps it (#323). */
const TRIAGE_GATE = "triage/gate.ts";

const GATE_RUNNER = "loop/gate-runner.ts";

/**
 * The runner's wait helpers. A gate that imports or defines one carries a wait
 * of its own beside the runner's. `pollSeconds` is not here: it is how a gate
 * reads its interval from argv. `parseInterval` is the strict reading of the
 * same argv (the coder's gate uses it), so any gate may import it, but not
 * define its own.
 */
const WAIT_HELPERS = [
  "sleepInSlices",
  "supervisorGone",
  "supervisorPidFrom",
  "gateResume",
  "secretRereadDue",
  "secretRereadPoll",
  "secretRereadLine",
  "SECRET_REREAD_PHRASE",
  "controlSliceSeconds",
  "parseInterval",
  "hasPendingControl",
] as const;

/** Argv readers a gate may import from the runner, though it must not define one. */
const ARGV_READERS: readonly string[] = ["parseInterval"];

/** Every role's gate: `<role>/gate.ts` at the top level, and the coder's. */
function gateModules(): string[] {
  const roles = readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
    .map((entry) => `${entry.name}/gate.ts`)
    .filter((path) => existsSync(join(ROOT, path)));
  return [CODER_GATE, ...roles].sort();
}

/** Every role's declared intake gate, read from the roles table so a role added later is covered. */
function intakeGates(): string[] {
  return [...new Set(ROLES.map((role) => ROLE_DESCRIPTORS[role].intakeGate))].sort();
}

/** Every non-test TypeScript source in the repo, as repo paths. */
function sourceModules(dir = ROOT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceModules(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [relative(ROOT, path)];
  });
}

/** The relative modules a source imports, statically or dynamically, as repo paths. */
function importedModules(from: string, source: string): string[] {
  const specifiers = [
    ...source.matchAll(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']/g),
    ...source.matchAll(/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g),
    ...source.matchAll(/^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm),
  ].map((match) => match[1] ?? "");
  return specifiers.map((specifier) => {
    const path = relative(ROOT, resolve(ROOT, dirname(from), specifier)).replace(/\.js$/, "");
    return path.endsWith(".ts") || path.endsWith(".tsx") ? path : `${path}.ts`;
  });
}

/** The names a source imports from one module, statically (`import { a, type B as C } from "…"`). */
function namesImportedFrom(from: string, source: string, module: string): string[] {
  return [...source.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s+["'](\.{1,2}\/[^"']+)["']/g)]
    .filter((match) => importedModules(from, `from "${match[2] ?? ""}"`)[0] === module)
    .flatMap((match) =>
      (match[1] ?? "")
        .split(",")
        .map((name) => name.replace(/\btype\b/, "").trim().split(/\s+as\s+/)[0] ?? "")
        .filter(Boolean),
    );
}

/** The local names a source binds a whole module to (`import * as runner from "…"`). */
function namespacesOf(from: string, source: string, module: string): string[] {
  return [...source.matchAll(/\bimport\s+\*\s+as\s+(\w+)\s+from\s+["'](\.{1,2}\/[^"']+)["']/g)]
    .filter((match) => importedModules(from, `from "${match[2] ?? ""}"`)[0] === module)
    .map((match) => match[1] ?? "");
}

/** The names a source reaches in one module: imported by name, or used through a namespace import of it. */
function namesUsedFrom(from: string, source: string, module: string): string[] {
  const viaNamespace = namespacesOf(from, source, module).flatMap((ns) =>
    [...source.matchAll(new RegExp(`\\b${ns}\\.(\\w+)`, "g"))].map((match) => match[1] ?? ""),
  );
  return [...namesImportedFrom(from, source, module), ...viaNamespace];
}

/** The top-level-style declarations a source makes: functions, consts, lets, classes. */
function declaredNames(source: string): string[] {
  return [
    ...source.matchAll(/^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/gm),
    ...source.matchAll(/^\s*(?:export\s+)?(?:const|let|var|class)\s+(\w+)/gm),
  ].map((match) => match[1] ?? "");
}

/** The names a module exports, directly or by re-export. */
function exportedNames(source: string): string[] {
  const exported = [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|interface|type|class)\s+(\w+)/gm)].map((match) => match[1] ?? "");
  const reexported = [...source.matchAll(/^export\s*(?:type\s*)?\{([^}]*)\}/gm)].flatMap((match) =>
    (match[1] ?? "").split(",").map((name) => name.replace(/\btype\b/, "").trim().split(/\s+as\s+/).pop() ?? ""),
  );
  // `export * from "../loop/gate-runner"` hands out every wait helper at once.
  const starred = [...source.matchAll(/^export\s*\*\s*from\s+["'](\.{1,2}\/[^"']+)["']/gm)].some(
    (match) => importedModules(CODER_GATE, `from "${match[1] ?? ""}"`)[0] === GATE_RUNNER,
  );
  return [...exported, ...reexported, ...(starred ? [...WAIT_HELPERS, "formatDuration"] : [])];
}

/** May gate `from` import gate `to`? Only the triager's gate, and only the coder's. */
function allowed(from: string, to: string): boolean {
  return from === TRIAGE_GATE && to === CODER_GATE;
}

/** Every import of one gate module by another that the exception does not cover. */
function violations(gates: readonly string[], read: (path: string) => string): string[] {
  const set = new Set(gates);
  return gates.flatMap((from) =>
    importedModules(from, read(from))
      .filter((to) => to !== from && set.has(to) && !allowed(from, to))
      .map((to) => `${from} imports ${to}`),
  );
}

/** Every module but the triager's gate (and the coder's own) that imports the coder's gate. */
function coderGateImporters(modules: readonly string[], read: (path: string) => string): string[] {
  return modules
    .filter((from) => from !== CODER_GATE && from !== TRIAGE_GATE)
    .filter((from) => importedModules(from, read(from)).includes(CODER_GATE))
    .map((from) => `${from} imports ${CODER_GATE}`);
}

/** Why an intake gate does not wait through the runner alone, if it does not. */
function runnerViolations(gates: readonly string[], read: (path: string) => string): string[] {
  return gates.flatMap((gate) => {
    const source = read(gate);
    const found: string[] = [];
    const throughRunner = namesUsedFrom(gate, source, GATE_RUNNER).includes("gateMain");
    // The triager's gate wraps the coder's, which runs on the runner.
    const wrapsCoder = gate === TRIAGE_GATE && namesImportedFrom(gate, source, CODER_GATE).includes("runFrontierGate");
    if (!throughRunner && !wrapsCoder) found.push(`${gate} does not run through the gate runner`);
    // Whatever module it comes from: a wait helper copied elsewhere is still a wait.
    const imported = [...source.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from/g)]
      .flatMap((match) => (match[1] ?? "").split(",").map((name) => name.replace(/\btype\b/, "").trim().split(/\s+as\s+/)[0] ?? ""));
    const viaNamespace = namesUsedFrom(gate, source, GATE_RUNNER);
    for (const name of WAIT_HELPERS) {
      if ((imported.includes(name) || viaNamespace.includes(name)) && !ARGV_READERS.includes(name)) found.push(`${gate} imports ${name}`);
      if (declaredNames(source).includes(name)) found.push(`${gate} defines ${name}`);
    }
    return found;
  });
}

const readRepo = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("gate imports (#314, #326)", () => {
  it("finds every role's gate", () => {
    const gates = gateModules();
    for (const gate of [CODER_GATE, TRIAGE_GATE, "ci-doctor/gate.ts", "pr-medic/gate.ts", "verifier/gate.ts", "sentinel/gate.ts", "reviewer/gate.ts", "clerk/gate.ts"]) {
      expect(gates).toContain(gate);
    }
    // Every declared intake gate is one of them, so the checks below cover it.
    for (const gate of intakeGates()) expect(gates).toContain(gate);
  });

  it("no role's gate imports another role's gate, but the triager's wrapping the coder's", () => {
    expect(violations(gateModules(), readRepo)).toEqual([]);
  });

  it("flags a gate that borrows from another role's gate", () => {
    // The guard itself, on a planted source, so a regex that stopped matching
    // cannot pass the real check by finding nothing.
    const planted: Record<string, string> = {
      [CODER_GATE]: "",
      [TRIAGE_GATE]: 'import { runFrontierGate } from "../frontier/frontier-gate";\n',
      "ci-doctor/gate.ts": "",
      "verifier/gate.ts": "",
      "sentinel/gate.ts": 'import { boundedGh } from "../verifier/gate";\nimport {\n  poll,\n} from \'../ci-doctor/gate\';\nimport { formatDuration } from "../frontier/frontier-gate";\n',
    };
    expect(violations(Object.keys(planted), (path) => planted[path] ?? "")).toEqual([
      "sentinel/gate.ts imports verifier/gate.ts",
      "sentinel/gate.ts imports ci-doctor/gate.ts",
      "sentinel/gate.ts imports frontier/frontier-gate.ts",
    ]);
  });

  it("no module but the triager's gate imports the coder's gate", () => {
    const modules = sourceModules();
    // The scan reaches the modules it must: the gates and the former importers.
    for (const module of [TRIAGE_GATE, "ci-doctor/case-lease.ts", "pr-medic/adoption.ts"]) expect(modules).toContain(module);
    expect(coderGateImporters(modules, readRepo)).toEqual([]);
  });

  it("flags a module that imports the coder's gate", () => {
    const planted: Record<string, string> = {
      [CODER_GATE]: 'import { gateMain } from "../loop/gate-runner";\n',
      [TRIAGE_GATE]: 'import { runFrontierGate } from "../frontier/frontier-gate";\n',
      "ci-doctor/case-lease.ts": 'import { supervisorPidFrom } from "../frontier/frontier-gate";\n',
      "pr-medic/adoption.ts": 'const { formatDuration } = await import("../frontier/frontier-gate");\n',
      "loop/clean.ts": 'import { gateMain } from "./gate-runner";\n',
    };
    expect(coderGateImporters(Object.keys(planted), (path) => planted[path] ?? "")).toEqual([
      "ci-doctor/case-lease.ts imports frontier/frontier-gate.ts",
      "pr-medic/adoption.ts imports frontier/frontier-gate.ts",
    ]);
  });

  it("every role's intake gate runs through the gate runner and carries no wait of its own", () => {
    const gates = intakeGates();
    expect(gates).toContain(CODER_GATE);
    expect(gates).toContain(TRIAGE_GATE);
    expect(runnerViolations(gates, readRepo)).toEqual([]);
  });

  it("flags an intake gate that waits on its own", () => {
    const planted: Record<string, string> = {
      // Fine: through the runner, reading argv with the runner's readers, and
      // a `supervisorGone` that is a property of a world, not a wait.
      "clerk/gate.ts": 'import { gateMain, pollSeconds, parseInterval } from "../loop/gate-runner";\nconst world = {\n  supervisorGone: () => false,\n};\n',
      // Fine: wraps the coder's gate.
      [TRIAGE_GATE]: 'import { runFrontierGate } from "../frontier/frontier-gate";\n',
      // No runner, and a wait of its own.
      "verifier/gate.ts": 'import { sleepInSlices, supervisorGone } from "../loop/gate-runner";\nexport function parseInterval(raw: string): number {\n  return Number(raw);\n}\n',
      // Through the runner, but defines its own slice reader.
      "sentinel/gate.ts": 'import { gateMain } from "../loop/gate-runner";\nconst controlSliceSeconds = (raw: string) => Number(raw);\n',
      // Imports the inbox check itself.
      "reviewer/gate.ts": 'import { gateMain } from "../loop/gate-runner";\nimport { hasPendingControl } from "../loop/control-inbox";\n',
      // A gate other than the triager's that wraps the coder's is not running through the runner.
      "pr-medic/gate.ts": 'import { runFrontierGate } from "../frontier/frontier-gate";\n',
      // Through the runner by namespace, and a wait reached the same way.
      "ci-doctor/gate.ts": 'import * as runner from "../loop/gate-runner";\nawait runner.sleepInSlices(1, 1, () => null);\nawait runner.gateMain(gate, argv, world);\n',
    };
    expect(runnerViolations(Object.keys(planted), (path) => planted[path] ?? "")).toEqual([
      "verifier/gate.ts does not run through the gate runner",
      "verifier/gate.ts imports sleepInSlices",
      "verifier/gate.ts imports supervisorGone",
      "verifier/gate.ts defines parseInterval",
      "sentinel/gate.ts defines controlSliceSeconds",
      "reviewer/gate.ts imports hasPendingControl",
      "pr-medic/gate.ts does not run through the gate runner",
      "ci-doctor/gate.ts imports sleepInSlices",
    ]);
  });

  it("the coder's gate no longer hands out the provenance pattern, the plan helpers or the shepherdable pull request", () => {
    // No pass-through: a non-gate module reaching for these must take them from their own homes.
    const exported = exportedNames(readRepo(CODER_GATE));
    for (const name of ["provenance", "shepherdable", "adoptedBy", "PullRequest", "planLocation", "parsePlanFences", "PlanFences"]) {
      expect(exported).not.toContain(name);
    }
  });

  it("the coder's gate no longer hands out the wait helpers", () => {
    // The runner is their one home (#326): a module that wants one imports it from there.
    const exported = exportedNames(readRepo(CODER_GATE));
    expect(exported).toContain("runFrontierGate");
    for (const name of [...WAIT_HELPERS, "formatDuration"]) {
      expect(exported).not.toContain(name);
    }
  });

  it("flags a coder's gate that re-exports a wait helper", () => {
    const planted = 'export function runFrontierGate() {}\nexport {\n  formatDuration,\n  type Foo as sleepInSlices,\n} from "../loop/gate-runner";\nexport function parseInterval(raw: string) {\n  return Number(raw);\n}\n';
    const exported = exportedNames(planted);
    expect([...WAIT_HELPERS, "formatDuration"].filter((name) => exported.includes(name)).sort()).toEqual(["formatDuration", "parseInterval", "sleepInSlices"]);
    // The one-line pass-through re-exports them all.
    const starred = exportedNames('export function runFrontierGate() {}\nexport * from "../loop/gate-runner";\n');
    for (const name of [...WAIT_HELPERS, "formatDuration"]) expect(starred).toContain(name);
    expect(exportedNames('export * from "./next-tasks";\n')).not.toContain("sleepInSlices");
  });
});
