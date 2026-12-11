/**
 * No role's gate borrows from another role's gate (#314), pinned statically in
 * the manner of `dashboard/read-only.test.ts`.
 *
 * A helper one gate takes from another ties the two together: migrating either
 * onto the gate runner then has to move the other's code too, and two such
 * migrations in flight collide. Shared helpers live in a module that is not a
 * gate (`frontier/pull-requests.ts`, `frontier/plan.ts`, `tracker/command.ts`,
 * `ci-doctor/gh.ts`, `ci-doctor/wait-policy.ts`, `ci-doctor/retry-wiring.ts`).
 *
 * Two exceptions, for now:
 * - any gate may import the coder's gate, for the wait helpers (the supervisor
 *   pid checks, the secret re-read, sleeping in slices, …) until a later ticket
 *   moves them into the gate runner;
 * - the triager's gate wraps the coder's gate (#323).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

/** The coder's gate: the one gate module whose name is not `<role>/gate.ts`. */
const CODER_GATE = "frontier/frontier-gate.ts";

/** Every role's gate: `<role>/gate.ts` at the top level, and the coder's. */
function gateModules(): string[] {
  const roles = readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
    .map((entry) => `${entry.name}/gate.ts`)
    .filter((path) => existsSync(join(ROOT, path)));
  return [CODER_GATE, ...roles].sort();
}

/** The relative modules a source imports, statically or dynamically, as repo paths. */
function importedModules(from: string, source: string): string[] {
  const specifiers = [
    ...source.matchAll(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']/g),
    ...source.matchAll(/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g),
    ...source.matchAll(/^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm),
  ].map((match) => match[1] ?? "");
  return specifiers.map((specifier) => {
    const path = relative(ROOT, resolve(ROOT, dirname(from), specifier));
    return path.endsWith(".ts") ? path : `${path}.ts`;
  });
}

/** May gate `from` import gate `to`? Only the two named exceptions. */
function allowed(from: string, to: string): boolean {
  // Any gate may still import the coder's gate for the wait helpers.
  if (to === CODER_GATE) return true;
  // The triager's gate wraps the coder's gate (already covered above, named
  // here so removing the first exception does not silently drop this one).
  if (from === "triage/gate.ts" && to === CODER_GATE) return true;
  return false;
}

/** Every import of one gate module by another that the exceptions do not cover. */
function violations(gates: readonly string[], read: (path: string) => string): string[] {
  const set = new Set(gates);
  return gates.flatMap((from) =>
    importedModules(from, read(from))
      .filter((to) => to !== from && set.has(to) && !allowed(from, to))
      .map((to) => `${from} imports ${to}`),
  );
}

describe("gate imports (#314)", () => {
  it("finds every role's gate", () => {
    const gates = gateModules();
    for (const gate of [CODER_GATE, "triage/gate.ts", "ci-doctor/gate.ts", "pr-medic/gate.ts", "verifier/gate.ts", "sentinel/gate.ts", "reviewer/gate.ts", "clerk/gate.ts"]) {
      expect(gates).toContain(gate);
    }
  });

  it("no role's gate imports another role's gate, but for the named exceptions", () => {
    expect(violations(gateModules(), (path) => readFileSync(join(ROOT, path), "utf8"))).toEqual([]);
  });

  it("flags a gate that borrows from another role's gate", () => {
    // The guard itself, on a planted source, so a regex that stopped matching
    // cannot pass the real check by finding nothing.
    const planted: Record<string, string> = {
      [CODER_GATE]: "",
      "ci-doctor/gate.ts": "",
      "verifier/gate.ts": "",
      "sentinel/gate.ts": 'import { boundedGh } from "../verifier/gate";\nimport {\n  poll,\n} from \'../ci-doctor/gate\';\nimport { formatDuration } from "../frontier/frontier-gate";\n',
    };
    expect(violations(Object.keys(planted), (path) => planted[path] ?? "")).toEqual([
      "sentinel/gate.ts imports verifier/gate.ts",
      "sentinel/gate.ts imports ci-doctor/gate.ts",
    ]);
  });

  it("the coder's gate no longer hands out the provenance pattern, the plan helpers or the shepherdable pull request", () => {
    // No pass-through: a non-gate module reaching for these must take them from their own homes.
    const source = readFileSync(join(ROOT, CODER_GATE), "utf8");
    const exported = [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|interface|type|class)\s+(\w+)/gm)].map((match) => match[1] ?? "");
    const reexported = [...source.matchAll(/^export\s*(?:type\s*)?\{([^}]*)\}/gm)].flatMap((match) =>
      (match[1] ?? "").split(",").map((name) => name.replace(/\btype\b/, "").trim().split(/\s+as\s+/).pop() ?? ""),
    );
    for (const name of ["provenance", "shepherdable", "adoptedBy", "PullRequest", "planLocation", "parsePlanFences", "PlanFences"]) {
      expect([...exported, ...reexported]).not.toContain(name);
    }
  });
});
