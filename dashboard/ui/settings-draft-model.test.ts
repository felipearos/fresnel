// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ProjectEdit, ProjectSettingsView } from "../contracts";
import type { CommandError, Result } from "./command-model";
import { createFormDraftSession } from "./form-draft-session";
import {
  relayedEditTooLarge,
  fieldProblems,
  gateRowState,
  gatesFormProblems,
  gateVar,
  projectFormProblems,
  rebaseSettingsDraft,
  settledSettingsDraft,
  settingsChangeTotal,
  setupFormProblems,
  kebabName,
  settingsChangeRows,
  settingsDraftFromView,
  settingsEditFromDraft,
  settingsEditProblems,
  settingsFields,
  settingsSectionChanges,
  setupBudget,
  stepRowState,
  type SettingsDraft,
} from "./settings-form-model";

function view(config: Partial<NonNullable<ProjectSettingsView["config"]>> = {}): ProjectSettingsView {
  return {
    project: "acme",
    checkout: { path: "/home/op/acme", addedAt: null },
    worktreesDir: "/home/op/wt",
    worktreesDefault: true,
    defaultWorktreesDir: "/home/op/wt",
    config: {
      repo: "example-org/acme",
      owner: null,
      baseBranch: "main",
      displayName: "Acme",
      gates: [{ name: "lint", command: "bun run lint" }],
      requiredChecks: ["ci / test"],
      refuseFiles: [".env.local"],
      worktreeSetup: [{ name: "install", command: "bun install", timeoutSeconds: 120, installsDependencies: true }],
      ...config,
    },
    problems: [],
    worktrees: [],
    worktreesProblem: null,
  };
}

const edited = (base: ProjectSettingsView, change: (draft: SettingsDraft) => void): SettingsDraft => {
  const draft = settingsDraftFromView(base);
  change(draft);
  return draft;
};

describe("kebabName", () => {
  it.each([
    ["Unit Tests", "unit-tests"],
    ["type_check", "type-check"],
    ["lint", "lint"],
    ["e2e!", "e2e"],
    ["a  b", "a-b"],
    ["-lead", "lead"],
    ["unit-", "unit-"],
    ["Ünit", "nit"],
  ])("%s -> %s", (typed, name) => {
    expect(kebabName(typed)).toBe(name);
  });

  it("names the env var a gate exports", () => {
    expect(gateVar("unit-tests")).toBe("RALPH_GATE_UNIT_TESTS");
  });
});

describe("settingsEditFromDraft", () => {
  it("is null when nothing changed", () => {
    const base = view();
    expect(settingsEditFromDraft(settingsDraftFromView(base), base)).toBeNull();
  });

  it("combines every changed key into one edit", () => {
    const base = view();
    const draft = edited(base, (d) => {
      d.project.displayName = "Acme web";
      d.gates.gates.push({ name: "test", command: "bun run test" });
      d.setup.steps[0]!.timeoutSeconds = "90";
    });
    expect(settingsEditFromDraft(draft, base)).toEqual({
      displayName: "Acme web",
      gates: [
        { name: "lint", command: "bun run lint" },
        { name: "test", command: "bun run test" },
      ],
      worktreeSetup: [{ name: "install", command: "bun install", timeoutSeconds: 90, installsDependencies: true }],
    });
  });

  it("collects the problems of every changed key", () => {
    const base = view();
    const draft = edited(base, (d) => {
      d.project.baseBranch = "a b";
      d.gates.gates.push({ name: "", command: "x" });
    });
    expect(settingsEditProblems(draft, base)).toEqual(["'baseBranch' must be a branch name", "gate name 2 must not be empty"]);
  });
});

describe("settingsChangeRows", () => {
  it("lists one row per changed key, old and new", () => {
    const base = view();
    const draft = edited(base, (d) => {
      d.project.displayName = "Acme web";
      d.gates.requiredChecks = "ci / test\nci / lint";
      d.setup.steps = [];
    });
    expect(settingsChangeRows(settingsEditFromDraft(draft, base), base)).toEqual([
      { key: "displayName", label: "Display name", removed: ["Acme"], added: ["Acme web"], reordered: false, before: ["Acme"], after: ["Acme web"], count: 1 },
      {
        key: "requiredChecks",
        label: "Required CI checks",
        removed: [],
        added: ["ci / lint"],
        reordered: false,
        before: ["ci / test"],
        after: ["ci / test", "ci / lint"],
        count: 1,
      },
      {
        key: "worktreeSetup",
        label: "Worktree setup",
        removed: ["install: bun install (120 s, dependency install)"],
        added: [],
        reordered: false,
        before: ["install: bun install (120 s, dependency install)"],
        after: [],
        count: 1,
      },
    ]);
  });

  it("keeps both orders of a reordered gate list", () => {
    const base = view({ gates: [{ name: "a", command: "x" }, { name: "b", command: "y" }] });
    const draft = edited(base, (d) => d.gates.gates.reverse());
    expect(settingsChangeRows(settingsEditFromDraft(draft, base), base)).toEqual([
      { key: "gates", label: "Gates", removed: [], added: [], reordered: true, before: ["a: x", "b: y"], after: ["b: y", "a: x"], count: 1 },
    ]);
  });

  it("shows the order beside the edit when a list is reordered and edited at once", () => {
    const base = view({ gates: [{ name: "a", command: "x" }, { name: "b", command: "y" }] });
    const draft = edited(base, (d) => {
      d.gates.gates = [
        { name: "b", command: "z" },
        { name: "a", command: "x" },
      ];
    });
    expect(settingsChangeRows(settingsEditFromDraft(draft, base), base)).toEqual([
      { key: "gates", label: "Gates", removed: ["b: y"], added: ["b: z"], reordered: true, before: ["a: x", "b: y"], after: ["b: z", "a: x"], count: 1 },
    ]);
  });

  it("is no reorder when a gate is only edited in place, or one is added at the end", () => {
    const base = view({ gates: [{ name: "a", command: "x" }, { name: "b", command: "y" }] });
    const draft = edited(base, (d) => {
      d.gates.gates = [
        { name: "a", command: "x2" },
        { name: "b", command: "y" },
        { name: "c", command: "w" },
      ];
    });
    expect(settingsChangeRows(settingsEditFromDraft(draft, base), base)[0]).toMatchObject({ reordered: false, count: 2 });
  });

  it("keeps both orders of reordered setup steps", () => {
    const base = view({
      worktreeSetup: [
        { name: "copy-env", command: "cp a b", timeoutSeconds: 10, installsDependencies: false },
        { name: "install", command: "bun install", timeoutSeconds: 120, installsDependencies: true },
      ],
    });
    const draft = edited(base, (d) => d.setup.steps.reverse());
    const [row] = settingsChangeRows(settingsEditFromDraft(draft, base), base);
    expect(row).toMatchObject({
      key: "worktreeSetup",
      reordered: true,
      before: ["copy-env: cp a b (10 s)", "install: bun install (120 s, dependency install)"],
      after: ["install: bun install (120 s, dependency install)", "copy-env: cp a b (10 s)"],
      count: 1,
    });
  });

  it("is empty for no edit", () => {
    expect(settingsChangeRows(null, view())).toEqual([]);
  });
});

describe("change counts", () => {
  it("counts each gate or step added, removed or edited, and each list entry, not each key", () => {
    const base = view({
      gates: [
        { name: "lint", command: "bun run lint" },
        { name: "test", command: "bun run test" },
      ],
      requiredChecks: ["ci / test"],
    });
    const draft = edited(base, (d) => {
      d.project.displayName = "Acme web";
      // lint edited, test removed, e2e and docs added: four gate changes.
      d.gates.gates = [
        { name: "lint", command: "oxlint" },
        { name: "e2e", command: "bun run e2e" },
        { name: "docs", command: "bun run docs" },
      ];
      d.gates.requiredChecks = "ci / lint\nci / e2e";
      d.setup.steps[0]!.timeoutSeconds = "60";
    });
    const rows = settingsChangeRows(settingsEditFromDraft(draft, base), base);
    expect(rows.map((row) => [row.key, row.count])).toEqual([
      ["displayName", 1],
      ["gates", 4],
      ["requiredChecks", 3],
      ["worktreeSetup", 1],
    ]);
    expect(settingsChangeTotal(rows)).toBe(9);
    expect(settingsSectionChanges(rows)).toEqual({ project: 1, gates: 7, worktrees: 1 });
    expect(settingsSectionChanges([])).toEqual({ project: 0, gates: 0, worktrees: 0 });
  });

  it("keeps a repeated line as often as it is repeated", () => {
    const base = view({ refuseFiles: [".env", ".env"] });
    const draft = edited(base, (d) => {
      d.gates.refuseFiles = ".env";
    });
    const [row] = settingsChangeRows(settingsEditFromDraft(draft, base), base);
    expect(row).toMatchObject({ key: "refuseFiles", removed: [".env"], added: [], reordered: false, count: 1 });
  });
});

describe("settledSettingsDraft", () => {
  it("clears what was sent and keeps what was typed while the request was in flight", () => {
    const base = view();
    const submitted = edited(base, (d) => {
      d.project.displayName = "Acme web";
      d.gates.requiredChecks = "ci / test\nci / lint";
    });
    // Typed after Send: a new base branch, and the display name edited again.
    const current = edited(base, (d) => {
      d.project.displayName = "Acme website";
      d.project.baseBranch = "develop";
      d.gates.requiredChecks = "ci / test\nci / lint";
    });
    const settled = settledSettingsDraft(current, submitted, base);
    expect(settled.project).toEqual({ displayName: "Acme website", baseBranch: "develop" });
    expect(settled.gates.requiredChecks).toBe("ci / test");
    expect(settingsEditFromDraft(settled, base)).toEqual({ displayName: "Acme website", baseBranch: "develop" });
  });

  it("settles against a snapshot that landed while the request was pending, so no old value comes back as an edit", () => {
    const before = view();
    const submitted = edited(before, (d) => {
      d.project.displayName = "Acme web";
    });
    // A newer snapshot lands mid-request (the display name changed elsewhere,
    // the base branch moved); the pending draft is rebased onto it.
    const after = view({ displayName: "Acme (merged)", baseBranch: "develop" });
    const pending = rebaseSettingsDraft(submitted, before, after);
    expect(pending.project).toEqual({ displayName: "Acme web", baseBranch: "develop" });
    const settled = settledSettingsDraft(pending, submitted, after);
    expect(settled).toEqual(settingsDraftFromView(after));
    expect(settingsEditFromDraft(settled, after)).toBeNull();
    // Settled against the snapshot at Send, the old name would read as an edit.
    expect(settingsEditFromDraft(settledSettingsDraft(pending, submitted, before), after)).toEqual({ displayName: "Acme" });
  });

  it("is the view's draft when nothing was typed after Send", () => {
    const base = view();
    const submitted = edited(base, (d) => {
      d.setup.steps = [];
    });
    expect(settledSettingsDraft(submitted, submitted, base)).toEqual(settingsDraftFromView(base));
  });
});

describe("rebaseSettingsDraft", () => {
  it("lets an untouched key follow the new snapshot and keeps an edited one", () => {
    const before = view();
    const after = view({ baseBranch: "develop", gates: [{ name: "lint", command: "oxlint" }] });
    const draft = edited(before, (d) => {
      d.project.displayName = "Acme web";
    });
    const rebased = rebaseSettingsDraft(draft, before, after);
    expect(rebased.project).toEqual({ displayName: "Acme web", baseBranch: "develop" });
    expect(rebased.gates.gates).toEqual([{ name: "lint", command: "oxlint" }]);
    // The edit now carries only the display name, not the old base branch back.
    expect(settingsEditFromDraft(rebased, after)).toEqual({ displayName: "Acme web" });
  });

  it("keeps an edited key even when the snapshot changed it too", () => {
    const before = view();
    const after = view({ baseBranch: "develop" });
    const draft = edited(before, (d) => {
      d.project.baseBranch = "release";
    });
    expect(rebaseSettingsDraft(draft, before, after).project.baseBranch).toBe("release");
  });

  it("is the new snapshot's draft when nothing was edited", () => {
    const before = view();
    const after = view({ requiredChecks: ["ci / lint"], worktreeSetup: [] });
    expect(rebaseSettingsDraft(settingsDraftFromView(before), before, after)).toEqual(settingsDraftFromView(after));
  });
});

describe("row states", () => {
  const base = view();
  const seed = settingsDraftFromView(base);
  it("tells a gate row apart as same, changed or new", () => {
    expect(gateRowState({ name: "lint", command: "bun run lint" }, seed.gates.gates)).toBe("same");
    expect(gateRowState({ name: "lint", command: "oxlint" }, seed.gates.gates)).toBe("changed");
    expect(gateRowState({ name: "test", command: "x" }, seed.gates.gates)).toBe("new");
  });
  it("tells a step row apart the same way, a blank limit as the default", () => {
    expect(stepRowState({ name: "install", command: "bun install", timeoutSeconds: "", installsDependencies: true }, seed.setup.steps)).toBe("same");
    expect(stepRowState({ name: "install", command: "bun install", timeoutSeconds: "60", installsDependencies: true }, seed.setup.steps)).toBe("changed");
    expect(stepRowState({ name: "copy-env", command: "cp", timeoutSeconds: "", installsDependencies: false }, seed.setup.steps)).toBe("new");
  });
});

describe("setupBudget", () => {
  it("gives each step its share, the default for a blank limit and none for a bad one", () => {
    expect(
      setupBudget({
        steps: [
          { name: "a", command: "x", timeoutSeconds: "10", installsDependencies: false },
          { name: "b", command: "x", timeoutSeconds: "", installsDependencies: false },
          { name: "c", command: "x", timeoutSeconds: "soon", installsDependencies: false },
        ],
      }),
    ).toEqual({ segments: [{ name: "a", seconds: 10 }, { name: "b", seconds: 120 }, { name: "c", seconds: 0 }], total: 130, max: 150, over: false });
  });
});

describe("fieldProblems", () => {
  const draft = edited(view(), (d) => {
    d.gates.gates = [
      { name: "lint", command: "" },
      { name: "", command: "x" },
      { name: "dup", command: "a" },
      { name: "dup", command: "b" },
      { name: "env", command: "y" },
    ];
    d.setup.steps = [
      { name: "", command: "x", timeoutSeconds: "500", installsDependencies: false },
      { name: "a", command: "", timeoutSeconds: "", installsDependencies: false },
    ];
  });

  it("puts each server-worded problem on its field, in plain words", () => {
    const problems = fieldProblems(
      [
        "'displayName' must be a non-empty single-line string",
        "'baseBranch' must be a branch name",
        "gate name 2 must not be empty",
        "gate name 'dup' is listed more than once",
        "gate name 'env' is reserved: the harness exports its own RALPH_GATE_ENV",
        "'gates.lint' must be a one-line command",
        "'requiredChecks' must be an array of check names",
        "'refuseFiles[0]' must be relative to the project root",
        "'worktreeSetup[0].name' must be lowercase kebab-case; got \"\"",
        "'worktreeSetup[1].command' must be a one-line command",
        "'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got 500",
        "'worktreeSetup' may take at most 150 s in all (...); these add up to 620 s",
        "something new",
      ],
      draft,
    );
    expect(problems.map(({ field, text }) => [field, text])).toEqual([
      [{ kind: "displayName" }, "Enter a name, on one line"],
      [{ kind: "baseBranch" }, "Not a branch name"],
      [{ kind: "gate", index: 1, part: "name" }, "Name this gate"],
      [{ kind: "gate", index: 2, part: "name" }, "Another gate has this name"],
      [{ kind: "gate", index: 3, part: "name" }, "Another gate has this name"],
      [{ kind: "gate", index: 4, part: "name" }, "Reserved: the harness sets $RALPH_GATE_ENV itself"],
      [{ kind: "gate", index: 0, part: "command" }, "Enter a one-line command"],
      [{ kind: "requiredChecks" }, "Check names only"],
      [{ kind: "refuseFiles", index: 0 }, ".env.local: use a path inside the project, without a leading /"],
      [{ kind: "step", index: 0, part: "name" }, "Name this step"],
      [{ kind: "step", index: 1, part: "command" }, "Enter a one-line command"],
      [{ kind: "step", index: 0, part: "timeoutSeconds" }, "1 to 150 seconds"],
      [{ kind: "setupTotal" }, "The steps add up to 620 s; the limit is 150 s"],
      [{ kind: "other" }, "something new"],
    ]);
  });

  it("keeps the server's words beside the plain ones", () => {
    expect(fieldProblems(["'baseBranch' must be a branch name"], draft)[0]!.message).toBe("'baseBranch' must be a branch name");
  });

  it("words a bad gate or step name", () => {
    const named = edited(view(), (d) => {
      d.gates.gates = [{ name: "Lint", command: "x" }];
      d.setup.steps = [{ name: "Install", command: "x", timeoutSeconds: "", installsDependencies: false }];
    });
    expect(
      fieldProblems(["gate name 'Lint' must be lowercase kebab-case", "'worktreeSetup[0].name' must be lowercase kebab-case; got \"Install\""], named).map((p) => p.text),
    ).toEqual(["Use lowercase letters, digits and dashes, starting with a letter", "Use lowercase letters, digits and dashes, starting with a letter"]);
  });
});

/**
 * Every message shape the parity test holds to the server's words, produced
 * by the model's own checks: each must land on a field, so a reworded check
 * breaks here rather than quietly falling to a line on no field.
 */
describe("fieldProblems places every parity-pinned message shape", () => {
  const base = view();
  const draft = edited(base, (d) => {
    d.project = { displayName: " ", baseBranch: "a b" };
    d.gates.gates = [
      { name: "", command: "x" },
      { name: "dup", command: "a" },
      { name: "dup", command: "b" },
      { name: "Bad", command: "c" },
      { name: "env", command: "d" },
      { name: "lint", command: "" },
    ];
    d.gates.refuseFiles = "/abs\n../out\na b";
    d.setup.steps = [
      { name: "", command: "x", timeoutSeconds: "", installsDependencies: false },
      { name: "a", command: "", timeoutSeconds: "0", installsDependencies: false },
      { name: "a", command: "y", timeoutSeconds: "150", installsDependencies: false },
    ];
  });
  const messages = [
    ...projectFormProblems(draft.project),
    ...gatesFormProblems(draft.gates),
    // Only a hand-built list can hold it, so the form never produces it; the server's words, as the parity test pins them.
    "'requiredChecks' must be an array of check names",
    ...setupFormProblems(draft.setup),
  ];

  it("covers each kind of field", () => {
    const kinds = new Set(fieldProblems(messages, draft).map((problem) => problem.field.kind));
    expect([...kinds].sort()).toEqual(["baseBranch", "displayName", "gate", "refuseFiles", "requiredChecks", "setupTotal", "step"]);
  });

  it.each(messages)("%s", (message) => {
    const placed = fieldProblems([message], draft);
    expect(placed.length).toBeGreaterThan(0);
    for (const problem of placed) expect(problem.field.kind, message).not.toBe("other");
  });
});

describe("relayedEditTooLarge (9B)", () => {
  it("is false for no edit and a small one, and true once the stamped body passes the relay's cap", () => {
    expect(relayedEditTooLarge(null)).toBe(false);
    expect(relayedEditTooLarge({ displayName: "Acme app" })).toBe(false);
    const gates = Array.from({ length: 60 }, (_, index) => ({ name: `gate-${index}`, command: `bun run check:${"x".repeat(40)}` }));
    expect(relayedEditTooLarge({ gates })).toBe(true);
    // The stamps count: a body just under the cap alone is over it once stamped.
    const name = "a".repeat(4096 - JSON.stringify({ displayName: "" }).length);
    expect(new TextEncoder().encode(JSON.stringify({ displayName: name })).length).toBe(4096);
    expect(relayedEditTooLarge({ displayName: name })).toBe(true);
  });

  it("measures as the store does, so an edit under the cap compact but over it as jsonb text is too large", () => {
    const stamp = { id: "00000000-0000-0000-0000-000000000000", via: "remote" };
    const checks = Array.from({ length: 300 }, (_, index) => `c${index}`);
    const compact = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
    const room = 4096 - compact({ requiredChecks: checks, ...stamp });
    const edit = { requiredChecks: [...checks.slice(0, -1), `${checks.at(-1)}${"x".repeat(room - 1)}`] };
    expect(compact({ ...edit, ...stamp })).toBe(4095);
    expect(relayedEditTooLarge(edit)).toBe(true);
  });
});

describe("the settings form on the form draft session", () => {
  const PR = { number: 7, url: "https://github.com/example-org/acme/pull/7", title: "settings", state: "open" };
  const proposed = (): Result<unknown, CommandError> => ({ ok: true, value: { outcome: "proposed", pr: PR, warnings: [] } });

  function harness() {
    const sent: ProjectEdit[] = [];
    const pending: ((result: Result<unknown, CommandError>) => void)[] = [];
    let refreshed = 0;
    const session = createFormDraftSession(settingsFields, {
      send: (body) => {
        sent.push(body);
        return new Promise((resolve) => pending.push(resolve));
      },
      refresh: () => {
        refreshed += 1;
      },
      now: () => 1000,
    });
    return {
      session,
      sent,
      /** Answer the oldest proposal still in flight. */
      answer: (result: Result<unknown, CommandError>) => pending.shift()!(result),
      refreshed: () => refreshed,
    };
  }

  const editDraft = (session: ReturnType<typeof harness>["session"], change: (draft: SettingsDraft) => void) => {
    const next = structuredClone(session.snapshot().draft!);
    change(next);
    session.edit(next);
  };

  it("keeps a key edited while a proposal is in flight, and takes the sent keys back to the view once it is proposed", async () => {
    const h = harness();
    const base = view();
    h.session.read(base);
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    const saving = h.session.save();
    expect(h.sent).toEqual([{ displayName: "Acme web" }]);
    editDraft(h.session, (d) => {
      d.project.baseBranch = "develop";
    });
    h.answer(proposed());
    await saving;
    const after = h.session.snapshot();
    expect(after.draft!.project).toEqual({ displayName: "Acme", baseBranch: "develop" });
    expect(after.dirty).toBeGreaterThan(0);
    expect(settingsEditFromDraft(after.draft!, base)).toEqual({ baseBranch: "develop" });
    expect(after.outcome).toMatchObject({ kind: "notice", notice: { tone: "good", url: PR.url } });
    expect(h.refreshed()).toBe(1);
  });

  it("leaves the draft as typed when the proposal is refused", async () => {
    const h = harness();
    h.session.read(view());
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    const saving = h.session.save();
    h.answer({ ok: false, error: { kind: "Unreachable", message: "server down", status: null } });
    await saving;
    const after = h.session.snapshot();
    expect(after.draft!.project.displayName).toBe("Acme web");
    expect(after.dirty).toBe(1);
    expect(after.outcome).toMatchObject({ kind: "refused", error: { kind: "Unreachable" } });
  });

  it.each([
    [{ outcome: "refused", why: "the base branch does not exist" }, "bad", "Not proposed: the base branch does not exist"],
    [{ outcome: "pr-failed", why: "gh failed" }, "warn", "The settings branch may be pushed, but the PR was not opened: gh failed"],
  ])("shows the notice of an answer that is not a PR (%o) and leaves the draft alone", async (value, tone, text) => {
    const h = harness();
    h.session.read(view());
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    const saving = h.session.save();
    h.answer({ ok: true, value });
    await saving;
    const after = h.session.snapshot();
    expect(after.draft!.project.displayName).toBe("Acme web");
    expect(after.dirty).toBe(1);
    expect(after.outcome).toMatchObject({ kind: "notice", notice: { tone, text } });
    // The notice stays through the next keystroke until it is dismissed.
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme webs";
    });
    expect(h.session.snapshot().outcome).not.toBeNull();
    h.session.dismiss();
    expect(h.session.snapshot().outcome).toBeNull();
  });

  it("refuses an answer without an outcome rather than reading it as proposed", async () => {
    const h = harness();
    h.session.read(view());
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    const saving = h.session.save();
    h.answer({ ok: true, value: {} });
    await saving;
    expect(h.session.snapshot().draft!.project.displayName).toBe("Acme web");
    expect(h.session.snapshot().outcome).toMatchObject({ kind: "refused", error: { kind: "Malformed" } });
  });

  it("says nothing has changed for a save with nothing to propose, and sends nothing", async () => {
    const h = harness();
    h.session.read(view());
    await h.session.save();
    expect(h.sent).toEqual([]);
    expect(h.session.snapshot().outcome).toMatchObject({ notice: { tone: "bad", text: "Not proposed: nothing has changed" } });
  });

  it("names an unreadable config rather than saying nothing has changed", async () => {
    const h = harness();
    h.session.read(view());
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    h.session.read({ ...view(), config: null });
    await h.session.save();
    expect(h.sent).toEqual([]);
    expect(h.session.snapshot().outcome).toMatchObject({ notice: { tone: "bad", text: "Not proposed: the config could not be read" } });
  });

  it("resets the draft to the newest read", () => {
    const h = harness();
    h.session.read(view());
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    const newer = view({ baseBranch: "develop" });
    h.session.read(newer);
    expect(h.session.snapshot().draft!.project).toEqual({ displayName: "Acme web", baseBranch: "develop" });
    h.session.reset();
    expect(h.session.snapshot().draft).toEqual(settingsDraftFromView(newer));
    expect(h.session.snapshot().dirty).toBe(0);
  });

  it("settles a landed proposal against a read that landed while it was in flight", async () => {
    const h = harness();
    h.session.read(view());
    editDraft(h.session, (d) => {
      d.project.displayName = "Acme web";
    });
    const saving = h.session.save();
    const after = view({ displayName: "Acme (merged)", baseBranch: "develop" });
    h.session.read(after);
    h.answer(proposed());
    await saving;
    const snap = h.session.snapshot();
    expect(snap.draft).toEqual(settingsDraftFromView(after));
    expect(snap.dirty).toBe(0);
    expect(settingsEditFromDraft(snap.draft!, after)).toBeNull();
  });
});
