import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RALPH_HOME } from "../loop/paths";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { planIdentity } from "./plan";

subprocessSuite("reads the plan's fences in a fresh bun process");

const LINEAR = { kind: "linear", team: "AND", workspace: "acme" };

/** A project directory with the mirrored fixture config, renamed, and the plan given. */
function project(options: { tracker?: unknown; plan?: string } = {}): string {
  const root = scratchDir("plan-project-");
  mkdirSync(join(root, ".ralph"));
  const config = JSON.parse(readFileSync(join(RALPH_HOME, "fixtures/loggd/.ralph/config.json"), "utf8")) as Record<string, unknown>;
  // Blocks that need a role on the roster go with the roles: only the coders stay.
  for (const block of ["ciDoctor", "prMedic", "sentinel", "reviewer"]) delete config[block];
  writeFileSync(
    join(root, ".ralph/config.json"),
    JSON.stringify({
      ...config,
      repo: "acme/widgets",
      loops: (config.loops as unknown[]).filter((loop) => typeof loop === "string"),
      ...(options.tracker === undefined ? {} : { tracker: options.tracker }),
    }),
  );
  if (options.plan !== undefined) writeFileSync(join(root, ".ralph/plan.md"), options.plan);
  return root;
}

describe("planIdentity", () => {
  it("is the repository on GitHub and the key on a keyed tracker", () => {
    expect(planIdentity(project())).toEqual({ kind: "github", repository: "acme/widgets" });
    expect(planIdentity(project({ tracker: LINEAR }))).toEqual({ kind: "keyed", key: "AND" });
  });

  it("is a GitHub project of unknown name when the config cannot be read", () => {
    expect(planIdentity(scratchDir("plan-no-config-"))).toEqual({ kind: "github", repository: null });
  });
});

describe("the plan's fences in a fresh process, before anything else has run (#613)", () => {
  /** Nothing but the read, in a process of its own with no tracker credential on the host. */
  const fencesOf = (root: string): { fences: unknown; warnings: string[] } => {
    const script =
      `import { readProjectPlanFences } from ${JSON.stringify(join(RALPH_HOME, "frontier/next-tasks.ts"))};` +
      "console.log(JSON.stringify(await readProjectPlanFences()));";
    const env: NodeJS.ProcessEnv = { ...process.env, RALPH_PROJECT: root, XDG_CONFIG_HOME: scratchDir("plan-no-credential-") };
    // The loop running this suite exports its own.
    delete env.RALPH_PLAN;
    delete env.RALPH_BASE_BRANCH;
    const run = spawnSync("bun", ["-e", script], { cwd: root, encoding: "utf8", env });
    expect(run.status, run.stderr).toBe(0);
    return {
      fences: JSON.parse(run.stdout),
      warnings: run.stderr.split("\n").filter((line) => line.startsWith("next-tasks: ignoring")),
    };
  };
  const plan = (held: string, closure: string): string =>
    `# Plan\n\n## Out of scope — never pick\n\n${held}\n\n## Parent closure exceptions\n\n${closure}\n`;

  it("reads a GitHub plan, dropping another repository's reference with one warning", () => {
    const root = project({ plan: plan("- #12, acme/widgets#13\n- example-org/other#14", "- #20\n- example-org/other#14") });
    expect(fencesOf(root)).toEqual({
      fences: { outOfScope: [12, 13], closureParents: [20] },
      warnings: ["next-tasks: ignoring example-org/other#14: it is not an issue of acme/widgets, so it is no edge here"],
    });
  });

  it("reads a keyed plan whose tracker is not connected, dropping another key with one warning", () => {
    const root = project({ tracker: LINEAR, plan: plan("- AND-12 (see PR #73)\n- OPS-14", "- AND-20\n- OPS-14") });
    expect(fencesOf(root)).toEqual({
      fences: { outOfScope: [12], closureParents: [20] },
      warnings: ["next-tasks: ignoring OPS-14: it is not a AND ticket, so this project cannot read it"],
    });
  });
});
