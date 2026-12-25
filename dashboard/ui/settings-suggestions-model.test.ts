// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ProjectSettingsView, RestartResult, SettingsPrView, SettingsSuggestionsView } from "../contracts";
import type { SettingsDraft } from "./settings-form-model";
import {
  blockingFileOffers,
  copiedFiles,
  copyConflicts,
  gateOffers,
  listOffers,
  restartLine,
  runningLoops,
  settingsPrsRow,
  settingsPrsSheetOrder,
  settingsPrStrip,
  setupPresets,
  type SettingsPrItem,
  type SettingsPrStage,
} from "./settings-suggestions-model";

const SUGGESTIONS: SettingsSuggestionsView = {
  packageManager: "pnpm",
  install: "pnpm install --frozen-lockfile",
  gates: [
    { name: "lint", command: "pnpm run lint" },
    { name: "test", command: "pnpm run test" },
  ],
  envFiles: [".env", ".env.local"],
  checks: ["ci / lint", "ci / test"],
  checksProblem: null,
};

describe("setupPresets", () => {
  it("offers a copy of each env file and the lockfile's install, marked as the dependency install", () => {
    expect(setupPresets(SUGGESTIONS, []).map((preset) => preset.step)).toEqual([
      { name: "copy-env", command: 'cp "$RALPH_MAIN_CHECKOUT/.env" .env', timeoutSeconds: "10", installsDependencies: false },
      { name: "copy-env-local", command: 'cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local', timeoutSeconds: "10", installsDependencies: false },
      { name: "install", command: "pnpm install --frozen-lockfile", timeoutSeconds: "", installsDependencies: true },
    ]);
  });

  it("leaves out a preset the draft already has, by the file it copies, and offers nothing before the read", () => {
    const steps = [
      // Called anything: what makes it the .env copy is the file it copies.
      { name: "secrets", command: 'cp "$RALPH_MAIN_CHECKOUT/.env" .env', timeoutSeconds: "", installsDependencies: false },
      { name: "deps", command: "make deps", timeoutSeconds: "", installsDependencies: true },
    ];
    expect(setupPresets(SUGGESTIONS, steps).map((preset) => preset.id)).toEqual(["copy:.env.local"]);
    expect(setupPresets(null, [])).toEqual([]);
    expect(setupPresets({ ...SUGGESTIONS, install: null, packageManager: null, envFiles: [] }, [])).toEqual([]);
  });
});

describe("offers", () => {
  it("offers only the gates and list entries the draft lacks", () => {
    expect(gateOffers(SUGGESTIONS, [{ name: "lint" }])).toEqual([{ name: "test", command: "pnpm run test" }]);
    expect(gateOffers(null, [])).toEqual([]);
    expect(listOffers(SUGGESTIONS.checks, ["ci / test"])).toEqual(["ci / lint"]);
  });
});

describe("settingsPrStrip", () => {
  const pr = (number: number, state: SettingsPrView["state"]): SettingsPrView => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/example-org/acme-app/pull/${number}`,
    state,
    mergedAt: state === "merged" ? "2026-11-20T10:00:00Z" : null,
  });

  it("lists open PRs first, then merged ones not yet dismissed", () => {
    const strip = settingsPrStrip([pr(8, "merged"), pr(9, "open"), pr(7, "merged")], [pr(7, "merged").url]);
    expect(strip.map((item) => [item.number, item.stage])).toEqual([
      [9, "open"],
      [8, "merged"],
    ]);
  });

  it("draws nothing when the PRs could not be listed or an older bridge sent none", () => {
    expect(settingsPrStrip(null, [])).toEqual([]);
    expect(settingsPrStrip(undefined, [])).toEqual([]);
  });
});

describe("the settings PRs on a phone", () => {
  const items = (...stages: SettingsPrStage[]): SettingsPrItem[] =>
    stages.map((stage, index) => ({ number: index + 1, title: `PR ${index + 1}`, url: `https://github.com/example-org/acme-app/pull/${index + 1}`, stage }));

  it("asks for the restart first, and counts the open ones beside it", () => {
    expect(settingsPrsRow(items("open", "open", "merged", "merged"))).toEqual({ tone: "warn", title: "2 merged changes wait for a restart", detail: "2 more open" });
    expect(settingsPrsRow(items("open", "merged"))).toEqual({ tone: "warn", title: "1 merged change waits for a restart", detail: "1 more open" });
  });

  it("has no second line when only merged ones are left", () => {
    expect(settingsPrsRow(items("merged", "merged"))).toEqual({ tone: "warn", title: "2 merged changes wait for a restart", detail: null });
    expect(settingsPrsRow(items("merged"))).toEqual({ tone: "warn", title: "1 merged change waits for a restart", detail: null });
  });

  it("is never amber for open ones alone", () => {
    expect(settingsPrsRow(items("open", "open"))).toEqual({ tone: "info", title: "2 settings PRs are open", detail: "They apply once merged and the loops restart" });
    expect(settingsPrsRow(items("open"))).toEqual({ tone: "info", title: "1 settings PR is open", detail: "It applies once merged and the loops restart" });
  });

  it("draws no row when there is none", () => {
    expect(settingsPrsRow([])).toBeNull();
  });

  it("lists the merged ones first in the sheet, each group in the order it came", () => {
    expect(settingsPrsSheetOrder(items("open", "merged", "open", "merged")).map((item) => item.number)).toEqual([2, 4, 1, 3]);
  });
});

describe("runningLoops", () => {
  const view = (worktrees: ProjectSettingsView["worktrees"]): ProjectSettingsView =>
    ({ worktrees }) as unknown as ProjectSettingsView;
  const at = (path: string, loop: string | null, use: "in-use" | "idle" | "unowned") => ({ path, branch: null, main: false, loop, use, reconciliation: null });

  it("lists each in-use roster loop once, in order, and none it cannot see", () => {
    expect(runningLoops(view([at("/a", "nova", "in-use"), at("/b", "mira", "idle"), at("/c", null, "unowned"), at("/d", "kai", "in-use"), at("/e", "nova", "in-use")]))).toEqual([
      "nova",
      "kai",
    ]);
    expect(runningLoops(view(null))).toEqual([]);
    expect(runningLoops(null)).toEqual([]);
  });
});

describe("restartLine", () => {
  const result = (outcome: RestartResult["outcome"], why: string): RestartResult => ({ loop: "nova", outcome, why }) as RestartResult;

  it("words each outcome as the controls page does, with the reason when it is not a plain restart", () => {
    expect(restartLine(result("started", "restarted"))).toEqual({ loop: "nova", tone: "good", text: "restarted" });
    expect(restartLine(result("halted", "the stop is still pending"))).toEqual({ loop: "nova", tone: "warn", text: "halted, nothing was started: the stop is still pending" });
    expect(restartLine(result("failed", "bun exited 1")).tone).toBe("bad");
  });
});

describe("a copied env file against Files that block startup", () => {
  const step = (name: string, command: string) => ({ name, command, timeoutSeconds: "", installsDependencies: false });

  it("reads the file a copy from the main checkout lands at, however the copy is spelled", () => {
    expect(copiedFiles('cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local')).toEqual([".env.local"]);
    expect(copiedFiles("cp -p ${RALPH_MAIN_CHECKOUT}/.env ./.env && cp $RALPH_MAIN_CHECKOUT/config/.env.local .")).toEqual([".env", ".env.local"]);
    expect(copiedFiles('cp "$RALPH_MAIN_CHECKOUT/.env.local" "$PWD/.env.local"')).toEqual([".env.local"]);
    expect(copiedFiles('cp "$RALPH_MAIN_CHECKOUT/.env.local" "$PWD"/.env.local')).toEqual([".env.local"]);
    expect(copiedFiles("cp '$RALPH_MAIN_CHECKOUT'/.env ${PWD}/.env")).toEqual([".env"]);
    expect(copiedFiles('cp "$RALPH_MAIN_CHECKOUT/.env" "$PWD"')).toEqual([".env"]);
    expect(copiedFiles("cp $RALPH_MAIN_CHECKOUT/.env $RALPH_MAIN_CHECKOUT/.env.local config")).toEqual(["config/.env", "config/.env.local"]);
    expect(copiedFiles("bun install --frozen-lockfile")).toEqual([]);
  });

  it("drops redirections and their targets before choosing the destination, and stops at separators", () => {
    expect(copiedFiles('cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local >/dev/null')).toEqual([".env.local"]);
    expect(copiedFiles('cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local > /dev/null 2>&1')).toEqual([".env.local"]);
    expect(copiedFiles("cp $RALPH_MAIN_CHECKOUT/.env .env 2>/dev/null || true")).toEqual([".env"]);
    expect(copiedFiles("cp $RALPH_MAIN_CHECKOUT/.env .env &>/dev/null && echo ok")).toEqual([".env"]);
    expect(copiedFiles("cp $RALPH_MAIN_CHECKOUT/.env .env 2>> err.log; cp $RALPH_MAIN_CHECKOUT/.env.local .env.local < /dev/null")).toEqual([".env", ".env.local"]);
    expect(copiedFiles("cp $RALPH_MAIN_CHECKOUT/.env .env | tee out")).toEqual([".env"]);
  });

  it("ignores a commented-out copy, and a copy that is not from the main checkout", () => {
    expect(copiedFiles('# cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local')).toEqual([]);
    expect(copiedFiles('true # cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local')).toEqual([]);
    expect(copiedFiles('echo "a # b"; cp "$RALPH_MAIN_CHECKOUT/.env" .env')).toEqual([".env"]);
    expect(copiedFiles("cp /etc/hosts .env.local")).toEqual([]);
    expect(copiedFiles('echo cp "$RALPH_MAIN_CHECKOUT/.env" .env')).toEqual([]);
  });

  it("names a copy preset the way a typed name is kebab-cased, so any env file makes a valid step name", () => {
    const presets = setupPresets({ ...SUGGESTIONS, envFiles: [".env.Production", ".env.my_local"], install: null }, []);
    expect(presets.map((preset) => preset.step.name)).toEqual(["copy-env-production", "copy-env-my-local"]);
    expect(presets.every((preset) => /^[a-z][a-z0-9-]*$/.test(preset.step.name))).toBe(true);
  });

  it("keys presets by file and gives colliding names a numeric suffix", () => {
    const suggestions = { ...SUGGESTIONS, envFiles: [".env.foo_bar", ".env.foo-bar"] };
    const taken = [{ name: "install", command: "echo not an install", timeoutSeconds: "", installsDependencies: false }];
    const presets = setupPresets(suggestions, taken);
    expect(presets.map((preset) => [preset.id, preset.step.name])).toEqual([
      ["copy:.env.foo_bar", "copy-env-foo-bar"],
      ["copy:.env.foo-bar", "copy-env-foo-bar-2"],
      ["install", "install-2"],
    ]);
    // A draft step already holding the name pushes the preset on to the next free one.
    const named = [{ name: "copy-env-foo-bar", command: "true", timeoutSeconds: "", installsDependencies: false }];
    expect(setupPresets({ ...suggestions, install: null }, named).map((preset) => preset.step.name)).toEqual(["copy-env-foo-bar-2", "copy-env-foo-bar-3"]);
  });

  it("offers no copy preset for a file the list blocks", () => {
    expect(setupPresets(SUGGESTIONS, [], [".env.local"]).map((preset) => preset.id)).toEqual(["copy:.env", "install"]);
    expect(setupPresets(SUGGESTIONS, [], ["./.env"]).map((preset) => preset.id)).toEqual(["copy:.env.local", "install"]);
  });

  it("offers no blocking file a setup step copies in", () => {
    expect(blockingFileOffers([], [step("copy-env-local", 'cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local')])).toEqual([".env.development.local"]);
    expect(blockingFileOffers([".env.development.local"], [])).toEqual([".env.local"]);
  });

  it("warns on a step that copies a blocked file, on its command", () => {
    const draft = {
      gates: { gates: [], requiredChecks: "", refuseFiles: ".env.local" },
      setup: { steps: [step("install", "bun install"), step("copy-env-local", 'cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local')] },
    } as unknown as SettingsDraft;
    expect(copyConflicts(draft)).toEqual([
      {
        field: { kind: "step", index: 1, part: "command" },
        text: "Copies .env.local, which Files that block startup lists: every new loop would refuse to start",
        message: "Copies .env.local, which Files that block startup lists: every new loop would refuse to start",
      },
    ]);
    expect(copyConflicts({ ...draft, gates: { ...draft.gates, refuseFiles: "" } } as SettingsDraft)).toEqual([]);
  });
});
