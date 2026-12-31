// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseProjectConfig } from "../loop/project-config";
import { REVIEWER_RULE_DEFAULTS, REVIEWER_RULE_KEYS } from "../loop/reviewer-rules";
import { SENTINEL_RULE_DEFAULTS, SENTINEL_RULE_KEYS } from "../loop/sentinel-rules";
import { VERIFIER_RULE_DEFAULTS, VERIFIER_RULE_KEYS } from "../loop/verifier-rules";
import { parseAgentConfig, type AgentProjectConfig } from "./agents-adapter";
import * as reviewerForm from "./ui/reviewer-form-model";
import * as sentinelForm from "./ui/sentinel-form-model";
import * as verifierForm from "./ui/verifier-model";

/**
 * The dashboard copies each role's rules out of the raw config by hand, key by
 * key. A key it forgets shows as its default, and the next save, which writes
 * every key, overwrites the project's value with that default. This sends every
 * rule the harness knows through the read and the form, one at a time, so a
 * forgotten one fails by name.
 */
type Json = Record<string, unknown>;

const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as Json & {
  loops: unknown[];
};

interface Role {
  role: "verifier" | "sentinel" | "reviewer";
  keys: readonly string[];
  defaults: Json;
  /** What the block must carry besides its rules to be accepted. */
  required: Json;
  /** Per rule path, a value the harness accepts on its own and that is not the default. */
  samples: Json;
  /** The rules as the form would save them back from this read. */
  saved: (config: AgentProjectConfig) => Json;
}

const ROLES: Role[] = [
  {
    role: "verifier",
    keys: VERIFIER_RULE_KEYS,
    defaults: VERIFIER_RULE_DEFAULTS,
    required: {
      productionUrl: "https://acme-app.example.com",
      deploy: { source: "vercel", project: "acme-app" },
      sentry: { org: "acme-org", project: "acme-web" },
    },
    samples: {
      enabled: false,
      // Longer than the default: a shorter window is refused without its own check-ins.
      windowHours: 48,
      checkIns: [2, 12],
      trafficFloor: false,
      "revert.rateFactor": 7.5,
      "revert.minEvents": 33,
      "revert.minUsers": 9,
      "follow.loopPrs": false,
      "follow.humanPrs": false,
      mode: "report",
    },
    saved: (config) => verifierForm.formValues(verifierForm.formFromView(config.verifier)),
  },
  {
    role: "sentinel",
    keys: SENTINEL_RULE_KEYS,
    defaults: SENTINEL_RULE_DEFAULTS,
    required: { reporter: { kind: "sentry", org: "acme-org", project: "acme-web" } },
    samples: { enabled: false, lookbackHours: 6, minEvents: 33, minUsers: 9, maxPerDay: 3, mode: "file" },
    saved: (config) => sentinelForm.formValues(sentinelForm.formFromView(config.sentinel)),
  },
  {
    role: "reviewer",
    keys: REVIEWER_RULE_KEYS,
    defaults: REVIEWER_RULE_DEFAULTS,
    required: {},
    samples: {
      enabled: false,
      mode: "comment",
      // Zero is a valid window, and the value a truthiness check would drop.
      settleMinutes: 0,
      maxPerDay: 7,
      skipAuthors: ["acme-bot", "acme-release[bot]"],
      skipBranchPrefixes: ["acme-bump/"],
      docsPattern: "^acme-docs/",
      testsPattern: "^acme-tests/",
    },
    saved: (config) => reviewerForm.formValues(reviewerForm.formFromView(config.reviewer)),
  },
];

const isPlainObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The harness's rule paths: each rule key, or its nested keys where the default
 * is an object. The harness lists nested keys nowhere but in the defaults, so a
 * nested rule added without a default is not seen here.
 */
const rulePaths = ({ keys, defaults }: Role): string[] =>
  keys.flatMap((key) => {
    const fallback = defaults[key];
    return isPlainObject(fallback) && Object.keys(fallback).length > 0 ? Object.keys(fallback).map((nested) => `${key}.${nested}`) : [key];
  });

const at = (block: Json, path: string): unknown => path.split(".").reduce<unknown>((value, key) => (isPlainObject(value) ? value[key] : undefined), block);

/** A block holding only the rule at `path`. */
const oneRule = (path: string, value: unknown): Json => path.split(".").reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Json;

/** The config as the dashboard gets it: accepted by the harness, then printed as `project-config --json` prints it. */
function dashboardRead({ role, required }: Role, rules: Json): AgentProjectConfig {
  const text = JSON.stringify({
    ...FIXTURE,
    // A block is refused unless a loop holds its role, whichever ones the fixture rosters.
    loops: [...FIXTURE.loops, { name: "acme", role }],
    [role]: { ...required, ...rules },
  });
  const read = parseAgentConfig({ status: 0, stdout: JSON.stringify(parseProjectConfig(text)), stderr: "" });
  if (!read.ok) throw new Error(read.why);
  return read.value;
}

describe.each(ROLES)("the dashboard reads every $role rule", (role) => {
  const paths = rulePaths(role);

  it("has a sample for each of the harness's rules, and no other", () => {
    const sampled = Object.keys(role.samples);
    const missing = paths.filter((path) => !sampled.includes(path));
    const stale = sampled.filter((path) => !paths.includes(path));
    expect(missing, `${role.role} rules with no sample here: ${missing.join(", ")}`).toEqual([]);
    expect(stale, `samples for no ${role.role} rule: ${stale.join(", ")}`).toEqual([]);
  });

  // A sample equal to the default would pass even when the rule is dropped.
  it.each(paths)("samples %s with a value that is not its default", (path) => {
    expect(role.samples[path]).not.toEqual(at(role.defaults, path));
  });

  // One rule per block: a failure names the key, and rules refused together never meet.
  it.each(paths)("carries %s from the config to the form's save", (path) => {
    const value = role.samples[path];
    expect(value, `${role.role} rule '${path}' has no sample here`).toBeDefined();
    const rules = oneRule(path, value);
    const config = dashboardRead(role, rules);
    expect(config[role.role], `the dashboard's read of '${role.role}.${path}'`).toStrictEqual(rules);
    expect(at(role.saved(config), path), `the form's save of '${role.role}.${path}'`).toStrictEqual(value);
  });
});
