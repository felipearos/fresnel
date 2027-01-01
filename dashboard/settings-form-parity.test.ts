// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { OPTIONAL_KEYS, PROJECT_EDIT_KEYS, TOP_LEVEL_KEYS, parseProjectConfig, validateProjectConfig } from "../loop/project-config";
import { parseConnectorEdit, PROJECT_EDIT_KEYS as ROUTE_EDIT_KEYS } from "./command-requests";
import type { ProjectSettingsView } from "./contracts";
import { checkWorktreesFolder } from "./projects";
import { isOnePasswordName, vaultOptions } from "./ui/onboarding-model";
import { projectFormProblems, settingsEditFromDraft, worktreesFolderProblems, type ProjectForm } from "./ui/settings-form-model";

/**
 * The Settings Edit form copies the harness's `displayName` and `baseBranch`
 * checks, which are in no rule leaf the page may import. This holds the copy to
 * the original: a whole config carrying the form's values is refused by
 * `parseProjectConfig` exactly when the form refuses them, and in its words.
 */
const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as Record<
  string,
  unknown
>;

const configText = (form: ProjectForm): string => JSON.stringify({ ...FIXTURE, ...form });

const VALID: ProjectForm = { displayName: "Loggd", baseBranch: "main" };

const NAMES = ["Loggd", "Loggd web", "", "   ", "two\nlines", "carriage\rreturn", "-x", "a b", "release/2", "feat.x"];
const BRANCHES = ["main", "", "   ", "two\nlines", "-x", "a b", "release/2", "feat.x", ".hidden", "dev"];

const CASES: [string, ProjectForm][] = [
  ...NAMES.map((displayName): [string, ProjectForm] => [`displayName ${JSON.stringify(displayName)}`, { ...VALID, displayName }]),
  ...BRANCHES.map((baseBranch): [string, ProjectForm] => [`baseBranch ${JSON.stringify(baseBranch)}`, { ...VALID, baseBranch }]),
  ["both refused", { displayName: " ", baseBranch: "a b" }],
];

describe("the settings form refuses what the config refuses, in its words", () => {
  it.each(CASES)("%s", (_label, form) => {
    const problems = projectFormProblems(form);
    let thrown: string | null = null;
    try {
      parseProjectConfig(configText(form));
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error);
    }
    expect(thrown === null, thrown ?? "accepted").toBe(problems.length === 0);
    for (const problem of problems) expect(thrown).toContain(problem);
  });

  it("covers both an accepted and a refused case", () => {
    expect(CASES.some(([, form]) => projectFormProblems(form).length === 0)).toBe(true);
    expect(CASES.some(([, form]) => projectFormProblems(form).length > 0)).toBe(true);
  });
});

/**
 * The Agent worktrees form checks only a folder's shape; writability and
 * "inside another checkout" are the server's alone. A relative path is refused
 * by both in the same words, and an absolute one the form accepts never gets
 * the server's "absolute" refusal.
 */
const RELATIVE = ["wt", "./wt", "../wt", "~/wt", " /wt", "worktrees/loggd"];
const ABSOLUTE = ["/tmp", "/tmp/ralph-parity-wt/nested", "/"];

describe("the worktrees form refuses a relative folder as the server does, in its words", () => {
  it.each(RELATIVE)("%j", (folder) => {
    const problems = worktreesFolderProblems(folder);
    expect(problems).toHaveLength(1);
    expect(checkWorktreesFolder(folder, [])).toBe(problems[0]);
  });

  it.each(ABSOLUTE)("accepts %j without the server's absolute refusal", (folder) => {
    expect(worktreesFolderProblems(folder)).toEqual([]);
    expect(checkWorktreesFolder(folder, []) ?? "").not.toContain("must be an absolute path");
  });
});

/**
 * A gate-related key added to the config later cannot silently miss the
 * Settings form: every key the schema knows is classified here as edited by
 * the form or not (and why not), so a new key fails this until someone
 * decides. What the form edits is read off the edit it really sends for a
 * draft that changes every field, so a key the harness starts to accept fails
 * until the form sends it.
 */
const EMPTY_VIEW: ProjectSettingsView = {
  config: { repo: "acme/app", owner: null, baseBranch: "main", displayName: "Acme", gates: [], requiredChecks: [], refuseFiles: [], worktreeSetup: [] },
} as unknown as ProjectSettingsView;
const FORM_EDITED = Object.keys(
  settingsEditFromDraft(
    {
      project: { displayName: "Acme app", baseBranch: "dev" },
      gates: { gates: [{ name: "test", command: "bun test" }], requiredChecks: "ci", refuseFiles: ".env" },
      setup: { steps: [{ name: "install", command: "bun install", timeoutSeconds: "", installsDependencies: true }] },
    },
    EMPTY_VIEW,
  ) ?? {},
);
const NOT_FORM_EDITED: Record<string, string> = {
  repo: "names the repository the checkout is; changing it is a new project, not an edit",
  owner: "who the loops act as; set at onboarding",
  secrets: "names a secrets manager scope; credentials stay on the host",
  envCheck: "an argv run on the host; edited in the config file",
  promptFragment: "a path to a prompt fragment, edited as a file",
  coderFragment: "a path to a prompt fragment, edited as a file",
  plan: "a path to the plan file, edited as a file",
  journal: "where iterations record; set at onboarding",
  loops: "the roster, edited by the Agents page",
  plugins: "plugin wiring, edited in the config file",
  executorGuard: "permission rails, edited in the config file",
  prodExplain: "names the read-only production secret the prod-explain broker reads; the credential stays on the host",
  ciDoctor: "role config, edited in the config file",
  prMedic: "role config, edited in the config file",
  clerk: "role config, edited in the config file",
  verifier: "the verifier rules, proposed by their own rules form (proposeVerifier), not Settings",
  sentinel: "the sentinel rules, proposed by the Sentinel sheet's rules form (--set-sentinel); the reporter is edited in the config file",
  reviewer: "the reviewer rules, proposed by the Reviewer sheet's rules form (--set-reviewer), the skip lists and both patterns among them",
  triage: "role config, edited in the config file",
  learnings: "where learnings go, edited in the config file",
  tracker: "which tracker the tickets live in; its credentials stay on the host",
  qodo: "retired: Qodo's review wait is gone, and a leftover block is accepted and ignored",
  merge: "merge policy, edited in the config file",
  mergeMethod: "how a PR lands (Mergify, GitHub merge queue, or direct), edited in the config file",
  mergeHandoff: "whether a coder hands a green PR to the merge queue and moves on, and how many at once, edited in the config file",
  migrationsDir: "where the numbered migrations live, which puts their PRs in one lane, edited in the config file",
  configChanges: "how a rules save lands (commit or PR), edited in the config file",
  hostLease: "the host lease's Buildkite agent fence (org and queues), edited in the config file",
  screenshots: "UI screenshot setup, edited in the config file",
  appLabels: "the Slack intake's two app labels, set once beside the clerk in the config file",
  relayEvalPatches: "whether eval patches may leave the host, a privacy choice edited in the config file",
  evalSuggestionWeights: "the eval suggestion ranker's weights, edited in the config file",
  evalsNoiseFloor: "the noise floor's arm count and stale share, edited in the config file",
  evalsSaturation: "how many set runs make a case saturated, edited in the config file",
  evalsGuardrails: "the guardrail verdict's cost and token thresholds, edited in the config file",
  evalsImprover: "the improver's recommended-run size and failures-first rule, edited in the config file",
  usageStop: "the plan usage stop's committed default; the dashboard's edits go to the host-local override (usage-stop.ts)",
  claudeAccounts: "which registered Claude accounts run the loops and what a spent limit does; the accounts themselves stay on the host (claude-account.ts)",
};

describe("every config key is classified", () => {
  const schemaKeys = [...TOP_LEVEL_KEYS, ...OPTIONAL_KEYS] as string[];

  it("classifies exactly the schema's keys", () => {
    const classified = [...FORM_EDITED, ...Object.keys(NOT_FORM_EDITED)];
    expect(new Set(classified).size).toBe(classified.length);
    expect([...classified].sort()).toEqual([...schemaKeys].sort());
  });

  it("edits exactly the keys the harness lets a Settings edit set", () => {
    expect([...FORM_EDITED].sort()).toEqual([...PROJECT_EDIT_KEYS].sort());
  });
});

/**
 * The route's list of keys stays a copy: the hosted function reads bodies
 * with it, and no harness code may ship there. A key the harness and the form
 * gain but the route does not would be refused as unknown.
 */
it("the route accepts exactly the keys the harness lets an edit set", () => {
  expect([...ROUTE_EDIT_KEYS].sort()).toEqual([...PROJECT_EDIT_KEYS].sort());
});

/**
 * The 1Password vault picker (#166) is shared by setup and the Add connector
 * modal, and copies the harness's `isOnePasswordName`. A vault `op vault list`
 * shows must be offered as a value the config takes: by name when the rule
 * accepts it, by id otherwise, so a name like `Acme (prod)` is never a dead
 * end between the picker and validation.
 */
describe("the 1Password vault picker offers only vaults the config accepts", () => {
  const LISTED = [
    { id: "q7l2xkz4vault0000000000001", name: "Widget" },
    { id: "q7l2xkz4vault0000000000002", name: "Acme (prod)" },
    { id: "q7l2xkz4vault0000000000003", name: "Bob's vault" },
    { id: "q7l2xkz4vault0000000000004", name: "-leading" },
  ];
  const configProblems = (vault: string): string[] =>
    validateProjectConfig({ ...FIXTURE, secrets: { runner: "1password", vault, item: "acme-app", withhold: [] } }).filter((problem) =>
      problem.includes("secrets."),
    );

  it("offers a vault by id when its name has a parenthesis or an apostrophe, labelled with the name", () => {
    expect(vaultOptions(LISTED, "")).toEqual([
      { value: "Widget", label: "Widget" },
      { value: "q7l2xkz4vault0000000000002", label: "Acme (prod) (by id)" },
      { value: "q7l2xkz4vault0000000000003", label: "Bob's vault (by id)" },
      { value: "q7l2xkz4vault0000000000004", label: "-leading (by id)" },
    ]);
  });

  it("every offered value validates, through setup's config check and the Add connector edit", () => {
    for (const { value } of vaultOptions(LISTED, "")) {
      expect(configProblems(value)).toEqual([]);
      expect(parseConnectorEdit({ secrets: { runner: "1password", vault: value, item: "acme-app" } })).toEqual({
        secrets: { runner: "1password", vault: value, item: "acme-app" },
      });
    }
    // The names the picker swapped for ids are exactly the ones the config refuses.
    expect(configProblems("Acme (prod)")).not.toEqual([]);
    expect(configProblems("Bob's vault")).not.toEqual([]);
  });

  it("keeps a configured vault this sign-in does not list, matched by id or by name", () => {
    expect(vaultOptions(LISTED, "q7l2xkz4vault0000000000002").map(({ value }) => value)).not.toContain("Acme (prod)");
    expect(vaultOptions(LISTED, "q7l2xkz4vault0000000000002")).toHaveLength(LISTED.length);
    expect(vaultOptions(LISTED, "Widget")).toHaveLength(LISTED.length);
    expect(vaultOptions(LISTED, "Ops")[0]).toEqual({ value: "Ops", label: "Ops" });
  });

  it("copies the harness's name rule", () => {
    for (const name of ["Widget", "acme env", "a.b_c-d", "Acme (prod)", "Bob's", "-x", " lead", "trail ", "", "a/b"]) {
      expect(isOnePasswordName(name)).toBe(configProblems(name).length === 0);
    }
  });
});
