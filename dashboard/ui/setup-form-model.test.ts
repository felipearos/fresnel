import { describe, expect, it } from "vitest";

import type { SetupDefaultsView } from "../contracts";
import type { CommandError, Result } from "./command-model";
import { createFormDraftSession, type Outcome } from "./form-draft-session";
import { EMPTY_TRACKER, formFromConfig, type SetupForm, type TrackerDraft } from "./onboarding-model";
import {
  ALL_DETECTED,
  settleCheck,
  setupBody,
  setupFields,
  submitLanded,
  submitProblems,
  type SetupDraft,
  addCheck,
  addLoop,
  checkRows,
  pendingSteps,
  problemSection,
  problemText,
  recapLine,
  removeLoop,
  repoFieldsToAsk,
  secretsHold,
  sectionStatuses,
  toggleCheck,
} from "./setup-form-model";

const defaults = {
  repo: "acme/widget",
  owner: "octo",
  baseBranch: "main",
  displayName: "widget",
  secrets: { runner: "none", withhold: [] },
  gates: { test: "bun run test" },
  loops: ["ralph"],
  requiredChecks: ["test", "build"],
};
const form = (over: Partial<SetupForm> = {}): SetupForm => ({ ...formFromConfig(defaults), ...over });

describe("the repository row", () => {
  it("asks only for what was not detected, or is blank, and for all four while editing", () => {
    expect(repoFieldsToAsk(form(), ALL_DETECTED, false)).toEqual([]);
    expect(repoFieldsToAsk(form({ owner: "" }), { ...ALL_DETECTED, owner: false }, false)).toEqual(["owner"]);
    // A guess is shown for checking even though it is filled in.
    expect(repoFieldsToAsk(form(), { ...ALL_DETECTED, baseBranch: false }, false)).toEqual(["baseBranch"]);
    expect(repoFieldsToAsk(form({ displayName: " " }), ALL_DETECTED, false)).toEqual(["displayName"]);
    expect(repoFieldsToAsk(form(), ALL_DETECTED, true)).toEqual(["repo", "baseBranch", "owner", "displayName"]);
  });
});

describe("the loop and check pickers", () => {
  it("adds a loop once and removes it by name", () => {
    expect(addLoop(form(), " rafa ")).toBe("ralph, rafa");
    expect(addLoop(form(), "ralph")).toBe("ralph");
    expect(addLoop(form(), "rafa remo")).toBe("ralph, rafa, remo");
    expect(removeLoop(form({ loops: "ralph, rafa" }), "ralph")).toBe("rafa");
  });

  it("lists the checks main reported, then any other the form holds, ticked when held", () => {
    expect(checkRows(form({ requiredChecks: ["build", "deploy"] }), ["test", "build"])).toEqual([
      { name: "test", ticked: false },
      { name: "build", ticked: true },
      { name: "deploy", ticked: true },
    ]);
  });

  it("ticks and unticks a check, and adds one typed by hand, each kept whole", () => {
    expect(toggleCheck(form(), "test")).toEqual(["build"]);
    expect(toggleCheck(form({ requiredChecks: ["build"] }), "test (ubuntu, 18)")).toEqual(["build", "test (ubuntu, 18)"]);
    expect(addCheck(form(), " deploy ")).toEqual(["test", "build", "deploy"]);
    expect(addCheck(form(), "test")).toEqual(["test", "build"]);
    expect(addCheck(form(), "test (ubuntu, 18)")).toEqual(["test", "build", "test (ubuntu, 18)"]);
  });
});

describe("where a problem belongs, in plain words", () => {
  it("files each problem under the section whose field it quotes", () => {
    expect(problemSection("'owner' must be a GitHub login")).toBe("repository");
    expect(problemSection("'gates.lint' must be a one-line command")).toBe("loops");
    expect(problemSection("gate name 'Test' must be lowercase kebab-case")).toBe("loops");
    expect(problemSection("'loops' must name at least one loop")).toBe("loops");
    expect(problemSection("'tracker.team' must be a Linear team key")).toBe("tracker");
    expect(problemSection("'secrets.file' must be the path of the dotenv file")).toBe("secrets");
    expect(problemSection("'.ralph/plan.md' is ignored by .gitignore:3 ('plan.md'), so setup could not commit it; un-ignore it on main first")).toBeNull();
  });

  it("rewords the problems it knows and leaves the rest as project-config said them", () => {
    expect(problemText("'gates.lint' must be a one-line command")).toBe("Gate lint needs a one-line command.");
    expect(problemText("'.ralph/plan.md' is ignored by .gitignore:3 ('plan.md'), so setup could not commit it; un-ignore it on main first")).toBe(
      ".ralph/plan.md is git-ignored (.gitignore:3), so setup can't commit it. Un-ignore it on main first.",
    );
    expect(problemText("'secrets.vault' must be a 1Password vault name or id (letters, digits, spaces, '.', '_' and '-')")).toBe("Pick the 1Password vault.");
    expect(problemText("'secrets.item' must be a 1Password item name or id (letters, digits, spaces, '.', '_' and '-')")).toBe("Name the 1Password item.");
    expect(problemSection("'secrets.vault' must be a 1Password vault name or id (letters, digits, spaces, '.', '_' and '-')")).toBe("secrets");
    expect(problemSection("'secrets.item' must be a 1Password item name or id (letters, digits, spaces, '.', '_' and '-')")).toBe("secrets");
    expect(problemText("something new")).toBe("something new");
  });
});

describe("the header's checklist", () => {
  const linear: TrackerDraft = { ...EMPTY_TRACKER, kind: "linear", apiKey: "k", key: "WID", claimed: "In Progress", done: "Done" };
  const statuses = (over: Partial<Parameters<typeof sectionStatuses>[0]> = {}) =>
    sectionStatuses({ form: form(), detected: ALL_DETECTED, tracker: EMPTY_TRACKER, trackerSaved: false, problems: null, ...over });

  it("reads all done for a detected GitHub project with checks", () => {
    expect(statuses().map((row) => [row.id, row.done, row.detail])).toEqual([
      ["repository", true, "detected"],
      ["loops", true, "1 loop · waits for 2 checks"],
      ["tracker", true, "GitHub issues"],
      ["secrets", true, "none"],
    ]);
  });

  it("says what is left in each section", () => {
    const rows = statuses({
      form: form({ owner: "", loops: "", secretsRunner: "dotenv", secretsFile: "" }),
      tracker: linear,
      trackerSaved: false,
    });
    expect(rows.map((row) => [row.done, row.detail])).toEqual([
      [false, "fill in assign tickets to"],
      [false, "name a loop"],
      [false, "connect Linear"],
      [false, "name the dotenv file"],
    ]);
  });

  it("holds the loops section while waiting for CI with nothing ticked, and not when merging on the gates", () => {
    expect(statuses({ form: form({ requiredChecks: [] }) })[1]).toMatchObject({ done: false, detail: "tick a check, or merge when the gates pass" });
    expect(statuses({ form: form({ requiredChecks: [], mergeMode: "gates" }) })[1]).toMatchObject({
      done: true,
      detail: "1 loop · merges when the gates pass",
    });
  });

  it("counts a section's problems, and names a guessed value and a connected tracker", () => {
    const rows = statuses({
      detected: { ...ALL_DETECTED, baseBranch: false },
      tracker: linear,
      trackerSaved: true,
      problems: ["'gates.lint' must be a one-line command", "gate name 'X' must be lowercase kebab-case"],
    });
    expect(rows[0]).toMatchObject({ done: true, detail: "check the guessed values" });
    expect(rows[1]).toMatchObject({ done: false, detail: "2 problems to fix" });
    expect(rows[2]).toMatchObject({ done: true, detail: "Linear · WID" });
  });

  it("holds Doppler until both its project and config are picked", () => {
    expect(secretsHold(form({ secretsRunner: "doppler", secretsProject: "widget" }))).toBe("pick the Doppler project and config");
    expect(secretsHold(form({ secretsRunner: "doppler", secretsProject: "widget", secretsConfig: "prd" }))).toBeNull();
  });

  it("holds 1Password until its vault and item are named, then shows them", () => {
    expect(secretsHold(form({ secretsRunner: "1password", secretsVault: "Ops" }))).toBe("pick the 1Password vault and name the item");
    expect(secretsHold(form({ secretsRunner: "1password", secretsItem: "widget env" }))).toBe("pick the 1Password vault and name the item");
    const named = form({ secretsRunner: "1password", secretsVault: " Ops ", secretsItem: "widget env" });
    expect(secretsHold(named)).toBeNull();
    expect(statuses({ form: named })[3]).toMatchObject({ done: true, detail: "1Password · Ops/widget env" });
  });
});

describe("the pending card", () => {
  const pr = { number: 7, url: "https://github.com/acme/widget/pull/7" };
  const recap = {
    loops: ["ralph"],
    requiredChecks: ["build", "test"],
    tracker: { kind: "linear" as const, key: "WID" },
    secrets: { runner: "dotenv", file: ".env.local" },
  };

  it("walks from the opened PR through CI and the merge to the loops starting", () => {
    expect(pendingSteps({ ...pr, checks: { total: 3, passed: 2, failed: 0, pending: 1 }, recap }, "main")).toEqual([
      { label: "PR opened", state: "done", detail: "on ralph-setup" },
      { label: "CI running", state: "running", detail: "2 of 3 passed" },
      { label: "Merge into main", state: "todo", detail: null },
      { label: "Loops start", state: "todo", detail: "ralph claim from Linear WID" },
    ]);
  });

  it("says when CI failed, passed, has not reported, or could not be read", () => {
    const ci = (checks: Parameters<typeof pendingSteps>[0]["checks"]) => pendingSteps({ ...pr, checks }, "main")[1];
    expect(ci({ total: 2, passed: 1, failed: 1, pending: 0 })).toMatchObject({ state: "failed", detail: "1 of 2 failed" });
    expect(ci({ total: 2, passed: 2, failed: 0, pending: 0 })).toMatchObject({ label: "CI passed", state: "done" });
    expect(ci({ total: 0, passed: 0, failed: 0, pending: 0 })).toMatchObject({ state: "running", detail: "waiting for checks to report" });
    expect(ci(null)).toMatchObject({ state: "todo" });
    expect(pendingSteps(pr, "main")[3]).toMatchObject({ detail: "agents can start once it merges" });
  });

  it("recaps the setup in one line", () => {
    expect(recapLine(recap)).toBe("Linear WID · 1 loop · waits for build, test · secrets from .env.local");
    expect(recapLine({ loops: ["a", "b"], requiredChecks: [], tracker: { kind: "github" }, secrets: { runner: "none" } })).toBe(
      "GitHub issues · 2 loops · merges when the gates pass · no secrets",
    );
    expect(recapLine({ ...recap, secrets: { runner: "1password", vault: "Ops", item: "widget env" } })).toBe(
      "Linear WID · 1 loop · waits for build, test · 1Password Ops/widget env",
    );
  });
});

describe("the setup form's fields for the form draft session", () => {
  const view = (config: Record<string, unknown> = defaults, over: Partial<SetupDefaultsView> = {}): SetupDefaultsView => ({
    project: "widget",
    config,
    ...over,
  });
  const draft = (over: Partial<SetupDraft> = {}): SetupDraft => ({ ...form(), tracker: EMPTY_TRACKER, ...over });
  const linear: TrackerDraft = { ...EMPTY_TRACKER, kind: "linear", apiKey: "k", key: "WID", claimed: "In Progress", done: "Done", workspace: "acme" };
  const result = { project: "widget", branch: "ralph-setup", files: [".ralph/config.json"], pr: { url: "https://github.com/acme/widget/pull/7" } };

  it("seeds from the defaults, with GitHub as the tracker", () => {
    expect(setupFields.fromView(view())).toEqual({ ...formFromConfig(defaults), tracker: EMPTY_TRACKER });
    // An unread check list means wait for CI, as the form always took it.
    expect(setupFields.fromView(view({ ...defaults, requiredChecks: [] }, { checksRead: false })).mergeMode).toBe("ci");
  });

  it("counts the fields that differ, the tracker as one", () => {
    expect(setupFields.changedCount(draft(), draft())).toBe(0);
    expect(setupFields.changedCount(draft(), draft({ owner: "hubot" }))).toBe(1);
    expect(setupFields.changedCount(draft(), draft({ owner: "hubot", requiredChecks: ["test"] }))).toBe(2);
    expect(setupFields.changedCount(draft(), draft({ tracker: linear }))).toBe(1);
  });

  it("lists the form's own holds, and none for a complete form", () => {
    expect(setupFields.problems(draft())).toEqual([]);
    expect(setupFields.problems(draft({ repo: " " }))).toEqual(["fill in repository"]);
    expect(setupFields.problems(draft({ loops: "" }))).toEqual(["name a loop"]);
    expect(setupFields.problems(draft({ requiredChecks: [] }))).toEqual(["tick a check, or merge when the gates pass"]);
    expect(setupFields.problems(draft({ secretsRunner: "dotenv", secretsFile: "" }))).toEqual(["name the dotenv file"]);
    // The tracker's hold needs `trackerSaved`, which the view still checks.
    expect(setupFields.problems(draft({ tracker: linear }))).toEqual([]);
    expect(setupFields.notSaved(draft({ loops: "" }))).toEqual({ tone: "bad", text: "Setup PR not opened", items: ["name a loop"] });
  });

  it("builds the submit body, acknowledging no checks only when merging on gates", () => {
    const body = setupFields.body(draft(), view());
    expect(body).toEqual({ config: expect.objectContaining({ repo: "acme/widget", requiredChecks: ["test", "build"] }) });
    expect(body!.config).not.toHaveProperty("tracker");
    expect(setupFields.body(draft({ mergeMode: "gates" }), view())).toEqual({
      config: expect.objectContaining({ requiredChecks: [] }),
      acknowledgeNoRequiredChecks: true,
    });
    expect(setupFields.body(draft(), undefined)).toBeNull();
  });

  it("carries the tracker block, but not on a candidate while it is still being connected", () => {
    const block = { kind: "linear", team: "WID", workspace: "acme", states: { claimed: "In Progress", done: "Done" } };
    expect(setupFields.body(draft({ tracker: linear }), view())!.config.tracker).toEqual(block);
    expect(setupBody(draft({ tracker: linear }), view(), { forValidation: true, trackerSaved: false }).config).not.toHaveProperty("tracker");
    expect(setupBody(draft({ tracker: linear }), view(), { forValidation: true, trackerSaved: true }).config.tracker).toEqual(block);
  });

  it("reads only an answer naming the PR it opened, and settles it as landed", () => {
    expect(setupFields.answer(null)).toBeNull();
    expect(setupFields.answer({})).toBeNull();
    expect(setupFields.answer({ branch: "ralph-setup", pr: {} })).toBeNull();
    expect(setupFields.answer({ branch: "ralph-setup", pr: { url: "" } })).toBeNull();
    expect(setupFields.answer(result)).toEqual(result);
    expect(setupFields.settle(result)).toEqual({ landed: true, notice: { tone: "good", text: "Setup PR opened", url: result.pr.url } });
  });

  it("settles a validation check: problems when read, failed otherwise", () => {
    const ok = (value: unknown): Result<unknown, CommandError> => ({ ok: true, value });
    const err = (kind: string): Result<unknown, CommandError> => ({ ok: false, error: { kind, message: "", status: null } });
    expect(settleCheck(ok({ valid: false, problems: ["'loops' must name at least one loop"] }), 1)).toEqual({
      failed: false,
      problems: ["'loops' must name at least one loop"],
    });
    expect(settleCheck(ok({ valid: true, problems: [] }), 1)).toEqual({ failed: false, problems: [] });
    expect(settleCheck(ok(null), 1)).toEqual({ failed: true, problems: null });
    expect(settleCheck(ok({}), 1)).toEqual({ failed: true, problems: null });
    expect(settleCheck(ok({ valid: false, problems: [3] }), 1)).toEqual({ failed: true, problems: null });
    expect(settleCheck(err("Network"), 1)).toEqual({ failed: true, problems: null });
    // A cancelled check must not leave the form "checking" forever.
    expect(settleCheck(err("Aborted"), 1)).toEqual({ failed: true, problems: null });
  });

  it("tells a landed submit and a refusal's problems from each other outcome", () => {
    const landed: Outcome = { kind: "notice", verb: "saved", notice: { tone: "good", text: "Setup PR opened" }, at: 1 };
    const notSaved: Outcome = { kind: "notice", verb: "saved", notice: { tone: "bad", text: "Setup PR not opened", items: [] }, at: 1 };
    const rejected: Outcome = { kind: "refused", verb: "saved", error: { kind: "Invalid", message: "", status: 400, problems: ["x"] }, at: 1 };
    const failed: Outcome = { kind: "refused", verb: "saved", error: { kind: "Network", message: "down", status: null }, at: 1 };
    expect([landed, notSaved, rejected, failed, null].map(submitLanded)).toEqual([true, false, false, false, false]);
    expect([landed, notSaved, rejected, failed, null].map(submitProblems)).toEqual([null, null, ["x"], null, null]);
  });

  it("keeps an edit through a new defaults read, and refuses an empty answer", async () => {
    const answers: Result<unknown, CommandError>[] = [{ ok: true, value: null }];
    const sent: unknown[] = [];
    const session = createFormDraftSession(setupFields, {
      send: async (body) => {
        sent.push(body);
        return answers.shift()!;
      },
      refresh: () => {},
      now: () => 5,
    });
    session.read(view());
    session.edit({ ...session.snapshot().draft!, owner: "hubot", tracker: linear });
    session.read(view({ ...defaults, displayName: "Widget" }));
    expect(session.snapshot().draft).toMatchObject({ owner: "hubot", tracker: linear });
    await session.save();
    expect(sent).toHaveLength(1);
    const outcome = session.snapshot().outcome;
    expect(outcome?.kind).toBe("refused");
    expect(submitLanded(outcome)).toBe(false);
  });

  it("keeps what a landed submit sent through a later defaults read", async () => {
    const session = createFormDraftSession(setupFields, {
      send: async () => ({ ok: true, value: { project: "widget", branch: "ralph-setup", files: [], pr: { url: "https://github.com/acme/widget/pull/1" } } }),
      refresh: () => {},
      now: () => 5,
    });
    session.read(view());
    session.edit({ ...session.snapshot().draft!, owner: "hubot" });
    await session.save();
    expect(submitLanded(session.snapshot().outcome)).toBe(true);
    // The defaults are the checkout's detection, never the config the PR carries: the form keeps the submitted values.
    session.read(view());
    expect(session.snapshot().draft?.owner).toBe("hubot");
  });
});
