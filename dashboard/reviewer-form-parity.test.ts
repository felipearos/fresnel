// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseProjectConfig, REVIEWER_RULE_KEYS, reviewerRules } from "../loop/project-config";
import { formFromView, formProblems, formValues, type ReviewerForm } from "./ui/reviewer-form-model";

/**
 * The reviewer rules form copies the harness's rule checks because the page
 * may not import the harness, as the sentinel's does. For each form, a whole
 * config carrying the form's values is refused by `parseProjectConfig`
 * exactly when the form refuses it, and in the same words; and the form's
 * fields are the schema's rule keys.
 */
const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as object;

/** Loggd rosters `revi`, so the block is one its config may carry (loggd#3618). */
const configText = (form: ReviewerForm): string =>
  JSON.stringify({ ...FIXTURE, reviewer: formValues(form) });

const DEFAULTS = formFromView(null);
const edit = (patch: Partial<ReviewerForm>): ReviewerForm => ({ ...DEFAULTS, ...patch });

const CASES: [string, ReviewerForm][] = [
  ["the defaults", DEFAULTS],
  ["comment mode", edit({ mode: "comment" })],
  ["an unknown mode", edit({ mode: "file" })],
  ["a zero settle window", edit({ settleMinutes: "0" })],
  ["a negative settle window", edit({ settleMinutes: "-1" })],
  ["a fractional settle window", edit({ settleMinutes: "1.5" })],
  ["a typed settle window", edit({ settleMinutes: "soon" })],
  ["zero per day", edit({ maxPerDay: "0" })],
  ["an empty daily cap", edit({ maxPerDay: "" })],
  ["switched off", edit({ enabled: false })],
  ["several problems at once", edit({ mode: "loud", settleMinutes: "-2", maxPerDay: "0" })],
  ["a custom author list", edit({ skipAuthors: "acme-bot\n  renovate[bot]  \n" })],
  ["custom branch prefixes", edit({ skipBranchPrefixes: "bump/\nrelease-" })],
  ["empty lists", edit({ skipAuthors: "", skipBranchPrefixes: "\n \n" })],
  ["a docs pattern that does not compile", edit({ docsPattern: "(" })],
  ["an empty docs pattern", edit({ docsPattern: "" })],
  ["a custom docs pattern", edit({ docsPattern: "^site/" })],
  ["several problems at once, the pattern among them", edit({ mode: "loud", maxPerDay: "0", docsPattern: "[" })],
];

describe("the reviewer form refuses what the config refuses, in its words", () => {
  it.each(CASES)("%s", (_label, form) => {
    const problems = formProblems(form);
    let thrown: string | null = null;
    try {
      parseProjectConfig(configText(form));
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error);
    }
    expect(thrown === null, thrown ?? "accepted").toBe(problems.length === 0);
    for (const problem of problems) expect(thrown).toContain(problem);
  });
});

describe("the reviewer form edits exactly the schema's rule keys", () => {
  it("has one field per rule key, and no other", () => {
    expect(Object.keys(DEFAULTS).sort()).toEqual([...REVIEWER_RULE_KEYS].sort());
    expect(Object.keys(formValues(DEFAULTS)).sort()).toEqual([...REVIEWER_RULE_KEYS].sort());
  });

  it("sends an `enabled` the harness reads back", () => {
    expect(reviewerRules(parseProjectConfig(configText(edit({ enabled: false })))).enabled).toBe(false);
  });
});
