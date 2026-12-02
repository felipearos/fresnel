/**
 * The drift guard for the demo's lineup port (#105): `lineup-rules.ts` and
 * `lineup.ts` are copies of the rules in `models.ts` and `lineup-editor.ts`,
 * and this pins them to the live ones. A rule changed there and not here fails
 * one of these, naming the config it disagrees on.
 *
 * Importing models.ts here is safe: the browser-safe walk follows the demo
 * router's graph, which never reaches a test. Plain imports, nothing spawned,
 * so no `subprocessSuite`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { lineupJson, ModelConfigError, resolveLineup, schemaJson, collectProblems, type RolesByProject } from "../../models/models";
import { ROLES, STAGES, type Role } from "../../roles/roles";
import { LEGACY_PROJECT as LIVE_LEGACY_PROJECT, PROJECT_ID as LIVE_PROJECT_ID } from "../../loop/project-id";
import { projectView, mergeProjectView } from "../../lineup/lineup-editor";
import { LOOP_ROLES } from "../contracts";
import { lineupIssues } from "../../lineup/contracts";
import { demoLineupIssues, demoLineupProblems, demoMergeProjectView, demoProjectView, demoReadsBlock, demoResolveLineup } from "./lineup";
import { ALL_STAGES, DEFAULT_ROLE, LEGACY_PROJECT, LINEUP_SCHEMAS, PROJECT_ID } from "./lineup-rules";

type Json = Record<string, unknown>;

const clone = <T>(value: T): T => structuredClone(value);

const DEFAULT: Json = {
  orchestrator: { runner: "claude", model: "claude-opus-5-5", effort: "medium" },
  executor: { runner: "opencode", model: "opencode-go/deepseek-v4-flash" },
  mapper: { runner: "opencode", model: "opencode-go/deepseek-v4-flash", fallback: ["opencode-go/glm-5.3-flash", "opus"] },
  review: {
    standards: { runner: "claude", model: "sonnet", effort: "high" },
    spec: { runner: "codex", model: "gpt-5.5", effort: "high" },
  },
};

const TRIAGER: Json = {
  orchestrator: { runner: "claude", model: "sonnet", effort: "low" },
  mapper: { runner: "claude", model: "haiku" },
  review: { spec: { runner: "claude", model: "claude-sonnet-5-5" } },
};

const CLERK: Json = {
  orchestrator: { runner: "claude", model: "opus" },
  "code-context": { runner: "claude", model: "claude-opus-5-5", effort: "max" },
};

const base = (): Json => ({
  $comment: "a demo lineup",
  default: clone(DEFAULT),
  "acme-shop": {
    $comment: "loops",
    rafa: { ...clone(DEFAULT), executor: { runner: "codex", model: "gpt-5.5-codex", effort: "medium" } },
    "@triager": clone(TRIAGER),
    clara: clone(CLERK),
  },
  "tiny-cli": { default: clone(DEFAULT) },
});

/** `base()` with one edit applied. */
const variant = (edit: (config: Json) => void): Json => {
  const config = base();
  edit(config);
  return config;
};
const shop = (config: Json): Json => config["acme-shop"] as Json;
const stage = (block: Json, name: string): Json => {
  const [head, tail] = name.split(".");
  return (tail ? (block[head!] as Json)[tail] : block[head!]) as Json;
};

const ROSTER: RolesByProject = { "acme-shop": { tria: "triager", clara: "clerk", medi: "pr-medic" } };

const CORPUS: Array<{ name: string; config: unknown; roles?: RolesByProject }> = [
  { name: "the repo's models.json", config: JSON.parse(readFileSync(resolve(import.meta.dirname, "../../models/models.json"), "utf8")) },
  { name: "the base", config: base(), roles: ROSTER },
  { name: "the base, no roster (clara judged a coder)", config: base() },
  { name: "not an object", config: [] },
  { name: "null", config: null },
  { name: "missing default", config: variant((c) => delete c.default) },
  { name: "default not an object", config: variant((c) => (c.default = "opus")) },
  { name: "bad runner for a stage", config: variant((c) => (stage(c.default as Json, "orchestrator").runner = "opencode")) },
  { name: "unknown runner", config: variant((c) => (stage(c.default as Json, "executor").runner = "cursor")) },
  { name: "empty runner", config: variant((c) => (stage(c.default as Json, "executor").runner = " ")) },
  { name: "missing model", config: variant((c) => delete stage(c.default as Json, "mapper").model) },
  { name: "alias on the claude executor", config: variant((c) => ((c.default as Json).executor = { runner: "claude", model: "sonnet" })) },
  { name: "alias on a non-claude stage", config: variant((c) => (stage(c.default as Json, "review.spec").model = "opus")) },
  { name: "non-claude id on a named agent", config: variant((c) => (stage(c.default as Json, "review.standards").model = "gpt-5.5")) },
  { name: "bad model id characters", config: variant((c) => (stage(c.default as Json, "orchestrator").model = "opus; rm -rf")) },
  { name: "opencode model without a provider", config: variant((c) => (stage(c.default as Json, "executor").model = "deepseek")) },
  { name: "codex model with a provider", config: variant((c) => (stage(c.default as Json, "review.spec").model = "openai/gpt-5.5")) },
  { name: "effort on opencode", config: variant((c) => (stage(c.default as Json, "executor").effort = "high")) },
  { name: "empty effort", config: variant((c) => (stage(c.default as Json, "orchestrator").effort = "")) },
  { name: "fallback on a claude stage", config: variant((c) => (stage(c.default as Json, "review.standards").fallback = ["opus"])) },
  { name: "fallback on the executor", config: variant((c) => (stage(c.default as Json, "executor").fallback = ["opus"])) },
  { name: "scalar fallback", config: variant((c) => (stage(c.default as Json, "mapper").fallback = "sonnet")) },
  { name: "empty fallback", config: variant((c) => (stage(c.default as Json, "mapper").fallback = [])) },
  { name: "repeated fallback", config: variant((c) => (stage(c.default as Json, "mapper").fallback = ["opus", "opus"])) },
  { name: "full id as a claude fallback", config: variant((c) => (stage(c.default as Json, "mapper").fallback = ["claude-opus-5-5"])) },
  { name: "fallback repeats the primary", config: variant((c) => (stage(c.default as Json, "mapper").fallback = ["opencode-go/deepseek-v4-flash"])) },
  {
    name: "codex fallback efforts",
    config: variant((c) => {
      stage(c.default as Json, "mapper").fallback = ["gpt-5.5", "opus"];
      stage(c.default as Json, "mapper").fallbackEfforts = { "gpt-5.5": "high" };
    }),
  },
  { name: "fallback efforts on no codex fallback", config: variant((c) => (stage(c.default as Json, "mapper").fallbackEfforts = { opus: "high" })) },
  {
    name: "bad fallback effort",
    config: variant((c) => {
      stage(c.default as Json, "mapper").fallback = ["gpt-5.5"];
      stage(c.default as Json, "mapper").fallbackEfforts = { "gpt-5.5": "HIGH!" };
    }),
  },
  { name: "no review section", config: variant((c) => delete (c.default as Json).review) },
  { name: "correctness named", config: variant((c) => (((c.default as Json).review as Json).correctness = { runner: "codex", model: "gpt-5.5", fallback: ["opus"] })) },
  { name: "@triager with an extra stage", config: variant((c) => ((shop(c)["@triager"] as Json).executor = "opencode-go/x")) },
  { name: "@triager missing a stage", config: variant((c) => delete (shop(c)["@triager"] as Json).mapper) },
  { name: "@nobody", config: variant((c) => (shop(c)["@nobody"] = clone(TRIAGER))) },
  { name: "loop key whose role comes from roles", config: variant((c) => (shop(c).tria = clone(TRIAGER))), roles: ROSTER },
  { name: "the same loop judged a coder", config: variant((c) => (shop(c).tria = clone(TRIAGER))) },
  { name: "clerk loop missing code-context", config: variant((c) => delete (shop(c).clara as Json)["code-context"]), roles: ROSTER },
  { name: "loop block not an object", config: variant((c) => (shop(c).remo = "opus")) },
  { name: "project not an object", config: variant((c) => (c["acme-ops"] = "x")) },
  { name: "bad project id", config: variant((c) => (c["Acme Shop"] = { rafa: clone(DEFAULT) })) },
  { name: "bare loop block", config: variant((c) => (c.rafa = clone(DEFAULT))) },
  { name: "project default with an extra stage", config: variant((c) => (((c["tiny-cli"] as Json).default as Json)["code-context"] = CLERK["code-context"])) },
];

const LIVE_STAGES = [...STAGES];

describe("the demo lineup rules are models.ts's", () => {
  it("has a schema for every role, equal to schemaJson(role)", () => {
    expect([...LOOP_ROLES]).toEqual([...ROLES]);
    for (const role of ROLES) expect(LINEUP_SCHEMAS[role], role).toEqual(schemaJson(role));
  });

  it("copies the stage list and the project-id rules", () => {
    expect([...ALL_STAGES]).toEqual(LIVE_STAGES);
    expect(DEFAULT_ROLE).toBe("coder");
    expect(LEGACY_PROJECT).toBe(LIVE_LEGACY_PROJECT);
    expect(PROJECT_ID.source).toBe(LIVE_PROJECT_ID.source);
  });

  it("covers a corpus with both valid and refused configs", () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(25);
    expect(CORPUS.filter(({ config, roles }) => collectProblems(config, roles).length === 0).length).toBeGreaterThanOrEqual(4);
  });

  it.each(CORPUS)("gives collectProblems's problems for $name", ({ config, roles }) => {
    expect(demoLineupProblems(config, roles)).toEqual(collectProblems(config, roles));
  });

  /** Every (project, loop, role) the corpus could ask about, plus loops it has no block for. */
  const triples = (config: Json): Array<{ project?: string; loop: string; role: Role }> => {
    const out: Array<{ project?: string; loop: string; role: Role }> = [];
    const projects = [undefined, "nowhere", ...Object.keys(config).filter((key) => key !== "default")];
    for (const project of projects) {
      const block = project === undefined ? {} : config[project];
      const loops = ["ralph", "tria", ...(block !== null && typeof block === "object" ? Object.keys(block) : [])];
      for (const loop of loops) for (const role of ROLES) out.push({ project, loop, role });
    }
    return out;
  };

  it.each(CORPUS.filter(({ config }) => config !== null && typeof config === "object" && !Array.isArray(config)))(
    "resolves every loop as resolveLineup does for $name",
    ({ config }) => {
      for (const { project, loop, role } of triples(config as Json)) {
        let live: { value: unknown } | { error: string };
        try {
          live = { value: lineupJson(resolveLineup({ config: config as Json, env: {}, loopName: loop, project, role }), loop, project, role) };
        } catch (error) {
          expect(error, `${project}/${loop}/${role}`).toBeInstanceOf(ModelConfigError);
          live = { error: (error as Error).message };
        }
        let demo: { value: unknown } | { error: string };
        try {
          demo = { value: demoResolveLineup(config as Json, { project, loop, role }) };
        } catch (error) {
          demo = { error: (error as Error).message };
        }
        expect(demo, `${project}/${loop}/${role}`).toEqual(live);
      }
    },
  );

  it("resolves at least some lineups rather than refusing everything", () => {
    const lineup = demoResolveLineup(base(), { project: "acme-shop", loop: "tria", role: "triager" });
    expect(lineup.stages.orchestrator?.source).toBe("role");
    expect(Object.keys(lineup.stages)).toEqual(["orchestrator", "mapper", "review.spec"]);
  });

  it.each(CORPUS.filter(({ config }) => config !== null && typeof config === "object" && !Array.isArray(config)))(
    "gives projectView's view, and merges it back as mergeProjectView does, for $name",
    ({ config }) => {
      const file = config as Json;
      for (const project of ["acme-shop", "tiny-cli", "nowhere", ...Object.keys(file)]) {
        const view = demoProjectView(file, project);
        expect(view, project).toEqual(projectView(file, project));
        const edited = { ...view, newbie: clone(DEFAULT) };
        expect(demoMergeProjectView(file, project, edited), project).toEqual(mergeProjectView(file, project, edited));
        expect(demoMergeProjectView(file, project, view), project).toEqual(mergeProjectView(file, project, view));
      }
    },
  );

  it.each(CORPUS.filter(({ config, roles }) => collectProblems(config, roles).length > 0))(
    "places the problems on stages as lineupIssues does for $name",
    ({ config, roles }) => {
      const problems = collectProblems(config, roles);
      const file = (config !== null && typeof config === "object" && !Array.isArray(config) ? config : {}) as Json;
      for (const project of ["acme-shop", "tiny-cli", "nowhere"]) {
        for (const loop of ["ralph", "rafa", "tria", "clara"]) {
          for (const role of ROLES) {
            const reads = demoReadsBlock(file, project, loop, role);
            const stages = LINEUP_SCHEMAS[role].stages;
            expect(demoLineupIssues(problems, stages, { reads }), `${project}/${loop}/${role}`).toEqual(lineupIssues(problems, stages, { reads }));
          }
        }
      }
    },
  );

  it("names the block a loop reads as the adapter's readsBlock does", () => {
    expect(demoReadsBlock(base(), "acme-shop", "rafa", "coder")).toBe("acme-shop.rafa");
    expect(demoReadsBlock(base(), "acme-shop", "tria", "triager")).toBe("acme-shop.@triager");
    expect(demoReadsBlock(base(), "tiny-cli", "ralph", "coder")).toBe("tiny-cli.default");
    expect(demoReadsBlock(base(), "nowhere", "ralph", "coder")).toBe("default");
  });
});
