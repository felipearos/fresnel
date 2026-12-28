// @vitest-environment node
/**
 * The gate and worktree setup rules, each case with its whole list of
 * messages in order: the config check and the Settings form both show these
 * texts, and the form matches some of them word for word.
 */
import { normalize } from "node:path";
import { describe, expect, it } from "vitest";

import {
  gateListProblems,
  gateNameProblems,
  gatesProblems,
  gateVar,
  PATH_PROBLEMS,
  refuseFilesProblems,
  relativePathProblem,
  requiredChecksProblems,
  RESERVED_GATE_NAMES,
  setupStepSeconds,
  WORKTREE_SETUP_DEFAULT_SECONDS,
  WORKTREE_SETUP_MAX_SECONDS,
  worktreeSetupProblems,
} from "./gate-rules";

type Gate = { name: string; command: string };
type GateValues = { gates: Gate[]; requiredChecks: string[]; refuseFiles: string[] };

const GATES_VALID: GateValues = {
  gates: [
    { name: "test", command: "bun run test" },
    { name: "type-check2", command: "bun run typecheck" },
  ],
  requiredChecks: ["buildkite/acme-app", "vercel"],
  refuseFiles: [".env.local", "secrets/"],
};
const oneGate = (name: string, command: string): GateValues => ({ ...GATES_VALID, gates: [{ name, command }] });
const refusing = (path: string): GateValues => ({ ...GATES_VALID, refuseFiles: ["ok", path] });

const GATE_CASES: [string, GateValues, string[]][] = [
  ["valid", GATES_VALID, []],
  ["no gates, no lists", { gates: [], requiredChecks: [], refuseFiles: [] }, []],
  ["reserved name", oneGate("retry-seconds", "x"), ["gate name 'retry-seconds' is reserved: the harness exports its own RALPH_GATE_RETRY_SECONDS"]],
  [
    "reserved name, bad command",
    oneGate("env", ""),
    ["gate name 'env' is reserved: the harness exports its own RALPH_GATE_ENV", "'gates.env' must be a one-line command"],
  ],
  ["bad kebab name", oneGate("Test", "x"), ["gate name 'Test' must be lowercase kebab-case"]],
  ["name with a space", oneGate("a b", "x"), ["gate name 'a b' must be lowercase kebab-case"]],
  ["name starting with a digit", oneGate("1x", "x"), ["gate name '1x' must be lowercase kebab-case"]],
  ["multi-line command", oneGate("test", "a\nb"), ["'gates.test' must be a one-line command"]],
  ["carriage return in a command", oneGate("test", "a\rb"), ["'gates.test' must be a one-line command"]],
  ["blank command", oneGate("test", "  "), ["'gates.test' must be a one-line command"]],
  ["one required check", { ...GATES_VALID, requiredChecks: ["ci"] }, []],
  ['refuseFiles "/abs"', refusing("/abs"), ["'refuseFiles[1]' must be relative to the project root"]],
  ['refuseFiles "../up"', refusing("../up"), ["'refuseFiles[1]' must stay inside the project"]],
  ['refuseFiles ".."', refusing(".."), ["'refuseFiles[1]' must stay inside the project"]],
  ['refuseFiles "a b"', refusing("a b"), ["'refuseFiles[1]' must not contain whitespace"]],
  ['refuseFiles "a/../../x"', refusing("a/../../x"), ["'refuseFiles[1]' must stay inside the project"]],
  ['refuseFiles "./../x"', refusing("./../x"), ["'refuseFiles[1]' must stay inside the project"]],
  ['refuseFiles "./ok"', refusing("./ok"), []],
  ['refuseFiles "ok/../fine"', refusing("ok/../fine"), []],
  ['refuseFiles "a/.."', refusing("a/.."), []],
  ['refuseFiles "dir/"', refusing("dir/"), []],
  [
    "several bad at once",
    { gates: [{ name: "Bad", command: "a\nb" }, { name: "ok", command: "" }], requiredChecks: ["ci"], refuseFiles: ["/abs", "../up", "a b"] },
    [
      "'refuseFiles[0]' must be relative to the project root",
      "'refuseFiles[1]' must stay inside the project",
      "'refuseFiles[2]' must not contain whitespace",
      "gate name 'Bad' must be lowercase kebab-case",
      "'gates.Bad' must be a one-line command",
      "'gates.ok' must be a one-line command",
    ],
  ],
];

describe("the gate keys", () => {
  it.each(GATE_CASES)("%s", (_label, { gates, requiredChecks, refuseFiles }, problems) => {
    const lists = [...refuseFilesProblems(refuseFiles), ...requiredChecksProblems(requiredChecks)];
    const record = Object.fromEntries(gates.map(({ name, command }) => [name, command]));
    expect([...lists, ...gatesProblems(record)]).toEqual(problems);
    expect([...lists, ...gateListProblems(gates)]).toEqual(problems);
  });

  it.each([undefined, null, "x", 3, {}])("refuses %j as a list", (value) => {
    expect(refuseFilesProblems(value)).toEqual(["'refuseFiles' must be an array of project-relative paths"]);
    expect(requiredChecksProblems(value)).toEqual(["'requiredChecks' must be an array of check names"]);
  });

  it.each([undefined, null, "x", 3, [], [{ name: "test", command: "x" }]])("refuses %j as the gates object", (value) => {
    expect(gatesProblems(value)).toEqual(["'gates' must be an object of name → command"]);
  });

  it("refuses a gate command that is not a string", () => {
    for (const command of [undefined, null, 3, true, ["bun", "test"], {}]) {
      expect(gatesProblems({ test: command })).toEqual(["'gates.test' must be a one-line command"]);
    }
  });

  it("refuses a bad required check with one message for the whole list", () => {
    for (const bad of ["", "  ", "a\nb", "a\rb", 3, null]) {
      expect(requiredChecksProblems(["ci", bad, bad])).toEqual(["'requiredChecks' must be an array of check names"]);
    }
  });

  it("refuses an empty name in the object, where no list position can name it", () => {
    expect(gatesProblems({ "": "x" })).toEqual(["gate name '' must be lowercase kebab-case"]);
  });

  it("reserves the names whose export is one of the harness's own settings", () => {
    expect([...RESERVED_GATE_NAMES]).toEqual(["env", "names", "rate-limit-max-seconds", "retry-max", "retry-max-seconds", "retry-seconds"]);
    for (const name of RESERVED_GATE_NAMES) {
      const problems = [`gate name '${name}' is reserved: the harness exports its own ${gateVar(name)}`];
      expect(gatesProblems({ [name]: "x" })).toEqual(problems);
      expect(gateListProblems([{ name, command: "x" }])).toEqual(problems);
    }
  });

  it("names the variable a gate is exported under", () => {
    expect(gateVar("unit-tests-2")).toBe("RALPH_GATE_UNIT_TESTS_2");
  });
});

describe("the names only an ordered list can show", () => {
  const LISTS: [string, Gate[], string[]][] = [
    ["distinct", [{ name: "test", command: "x" }, { name: "lint", command: "y" }], []],
    ["an empty name", [{ name: "", command: "x" }, { name: "lint", command: "y" }], ["gate name 1 must not be empty"]],
    ["a blank name", [{ name: "test", command: "x" }, { name: "  ", command: "y" }], ["gate name 2 must not be empty"]],
    ["a repeated name", [{ name: "test", command: "x" }, { name: "test", command: "y" }], ["gate name 'test' is listed more than once"]],
    [
      "both",
      [{ name: "", command: "x" }, { name: "a", command: "y" }, { name: "a", command: "z" }],
      ["gate name 1 must not be empty", "gate name 'a' is listed more than once"],
    ],
  ];
  it.each(LISTS)("%s", (_label, gates, problems) => {
    expect(gateNameProblems(gates)).toEqual(problems);
    expect(gateListProblems(gates)).toEqual(problems);
  });

  it("gives the names first, and a bad name shared by two rows once", () => {
    const gates = [{ name: "Bad", command: "" }, { name: "", command: "" }, { name: "Bad", command: "" }];
    expect(gateListProblems(gates)).toEqual([
      "gate name 2 must not be empty",
      "gate name 'Bad' is listed more than once",
      "gate name 'Bad' must be lowercase kebab-case",
      "'gates.Bad' must be a one-line command",
    ]);
  });
});

describe("a project-relative path", () => {
  it("gives each refusal in its own words", () => {
    expect(PATH_PROBLEMS).toEqual({
      empty: "must be a non-empty string",
      whitespace: "must not contain whitespace",
      absolute: "must be relative to the project root",
      climbs: "must stay inside the project",
    });
    for (const value of ["", "  ", "\n", undefined, null, 3, ["a"]]) expect(relativePathProblem(value)).toBe(PATH_PROBLEMS.empty);
    for (const value of ["a b", "a\tb", "a\nb", "a\0b", "/a b", "../a b"]) expect(relativePathProblem(value)).toBe(PATH_PROBLEMS.whitespace);
    for (const value of ["/", "/abs", "//x", "/../x"]) expect(relativePathProblem(value)).toBe(PATH_PROBLEMS.absolute);
  });

  it("finds a climb exactly where node:path's normalize does", () => {
    // Every relative path of up to five of these segments: the leaf cannot import node:path, so it is held to it here.
    const segments = ["", ".", "..", "...", "a", "..b"];
    let paths = [...segments];
    const all = [...paths];
    for (let length = 2; length <= 5; length += 1) {
      paths = paths.flatMap((path) => segments.map((segment) => `${path}/${segment}`));
      all.push(...paths);
    }
    const differ = all.filter((path) => {
      if (path === "" || path.startsWith("/")) return false;
      const normal = normalize(path);
      const climbs = normal === ".." || normal.startsWith("../");
      return relativePathProblem(path) !== (climbs ? PATH_PROBLEMS.climbs : null);
    });
    expect(differ).toEqual([]);
  });
});

describe("the worktree setup steps", () => {
  const INSTALL = { name: "install", command: "bun install --frozen-lockfile", timeoutSeconds: 120, installsDependencies: true };
  const ENV = { name: "env", command: 'cp "$RALPH_MAIN_CHECKOUT/.env.local" .env.local' };
  /** A step as the Settings form sends it: a blank limit leaves the key out. */
  const step = (name: string, command = "bun install", timeoutSeconds: unknown = 60, installsDependencies = false): Record<string, unknown> => ({
    name,
    command,
    timeoutSeconds,
    installsDependencies,
  });
  const unlimited = (name: string, command: string): Record<string, unknown> => ({ name, command, installsDependencies: false });
  const tooLong = (total: number): string =>
    "'worktreeSetup' may take at most 150 s in all (every step's 'timeoutSeconds', 120 when unset), " +
    `because the dashboard runs the steps inside one request and its server times out an idle request at 255 s; these add up to ${total} s`;

  const SETUP_CASES: [string, unknown[], string[]][] = [
    ["valid", [step("env", 'cp "$RALPH_MAIN_CHECKOUT/.env" .', 5), step("install", "bun install", 120, true)], []],
    ["empty", [], []],
    ["bad name", [step("Install")], [`'worktreeSetup[0].name' must be lowercase kebab-case; got "Install"`]],
    ["name with a space", [step("a b")], [`'worktreeSetup[0].name' must be lowercase kebab-case; got "a b"`]],
    ["empty name", [step("")], [`'worktreeSetup[0].name' must be lowercase kebab-case; got ""`]],
    [
      "duplicate names",
      [step("install"), step("install", "bun run x")],
      ["'worktreeSetup[1].name' 'install' is a duplicate; every step needs its own name"],
    ],
    ["blank command", [step("install", "  ")], ["'worktreeSetup[0].command' must be a one-line command"]],
    ["multi-line command", [step("install", "a\nb")], ["'worktreeSetup[0].command' must be a one-line command"]],
    ["carriage return in a command", [step("install", "a\rb")], ["'worktreeSetup[0].command' must be a one-line command"]],
    ["timeout 0", [step("install", "x", 0)], ["'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got 0"]],
    ["timeout 151", [step("install", "x", 151)], ["'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got 151"]],
    ["timeout 1.5", [step("install", "x", 1.5)], ["'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got 1.5"]],
    ['timeout "abc"', [step("install", "x", "abc")], [`'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got "abc"`]],
    ["timeout -3", [step("install", "x", -3)], ["'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got -3"]],
    ["timeout 150", [step("install", "x", 150)], []],
    ["timeout 1", [step("install", "x", 1)], []],
    ["no timeout", [unlimited("install", "x")], []],
    ["unset limits sum over the cap", [unlimited("a", "x"), unlimited("b", "y")], [tooLong(240)]],
    ["sum over 150", [step("a", "x", 120), step("b", "y", 31)], [tooLong(151)]],
    ["sum exactly 150", [step("a", "x", 120), step("b", "y", 30)], []],
    [
      "several bad at once",
      [step("Bad", "a\nb", 0), step("ok", "", "abc"), unlimited("ok", "x"), step("z", "y", 200)],
      [
        `'worktreeSetup[0].name' must be lowercase kebab-case; got "Bad"`,
        "'worktreeSetup[0].command' must be a one-line command",
        "'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to 150; got 0",
        "'worktreeSetup[1].command' must be a one-line command",
        `'worktreeSetup[1].timeoutSeconds' must be a whole number of seconds from 1 to 150; got "abc"`,
        "'worktreeSetup[2].name' 'ok' is a duplicate; every step needs its own name",
        "'worktreeSetup[3].timeoutSeconds' must be a whole number of seconds from 1 to 150; got 200",
      ],
    ],
  ];
  it.each(SETUP_CASES)("%s", (_label, steps, problems) => {
    expect(worktreeSetupProblems(steps)).toEqual(problems);
  });

  it("refuses a value that is not a list of objects", () => {
    for (const value of [undefined, null, "bun install", 3, { install: "bun install" }]) {
      expect(worktreeSetupProblems(value)).toEqual(["'worktreeSetup' must be an array of steps, each with a 'name' and a 'command'"]);
    }
    expect(worktreeSetupProblems(["bun install"])).toEqual(["'worktreeSetup[0]' must be an object with a 'name' and a 'command'"]);
  });

  it("refuses an unknown key, a bad name and a duplicate name", () => {
    expect(worktreeSetupProblems([{ ...ENV, foo: 1 }])).toEqual(["unknown key 'worktreeSetup[0].foo'"]);
    expect(worktreeSetupProblems([{ ...ENV, name: "Env File" }])).toEqual([`'worktreeSetup[0].name' must be lowercase kebab-case; got "Env File"`]);
    expect(worktreeSetupProblems([{ command: "x", timeoutSeconds: 1 }])).toEqual(["'worktreeSetup[0].name' must be lowercase kebab-case; got undefined"]);
    expect(worktreeSetupProblems([{ ...ENV, timeoutSeconds: 10 }, { ...ENV, timeoutSeconds: 10 }])).toEqual([
      "'worktreeSetup[1].name' 'env' is a duplicate; every step needs its own name",
    ]);
  });

  it("refuses an empty, missing or multi-line command", () => {
    for (const command of ["", "  ", "a\nb", "a\rb", undefined, 3]) {
      expect(worktreeSetupProblems([{ name: "env", command }])).toEqual(["'worktreeSetup[0].command' must be a one-line command"]);
    }
  });

  it("refuses a limit that is not a whole number of seconds from 1 to 150", () => {
    for (const timeoutSeconds of [0, 151, 1.5, "60", -1, null]) {
      expect(worktreeSetupProblems([{ ...ENV, timeoutSeconds }])).toEqual([
        `'worktreeSetup[0].timeoutSeconds' must be a whole number of seconds from 1 to ${WORKTREE_SETUP_MAX_SECONDS}; got ${JSON.stringify(timeoutSeconds)}`,
      ]);
    }
    expect(worktreeSetupProblems([{ ...ENV, timeoutSeconds: 1 }])).toEqual([]);
    expect(worktreeSetupProblems([{ ...ENV, timeoutSeconds: 150 }])).toEqual([]);
  });

  it("refuses an installsDependencies that is not a boolean", () => {
    expect(worktreeSetupProblems([{ ...ENV, installsDependencies: "yes" }])).toEqual([
      `'worktreeSetup[0].installsDependencies' must be true or false; got "yes"`,
    ]);
  });

  it("refuses steps whose limits, defaults included, sum past what one dashboard request allows", () => {
    // 120 + the default 120 = 240 > 150.
    expect(worktreeSetupProblems([INSTALL, ENV])).toEqual([tooLong(240)]);
    expect(worktreeSetupProblems([{ ...INSTALL, timeoutSeconds: 30 }, ENV])).toEqual([]);
    expect(worktreeSetupProblems([{ ...INSTALL, timeoutSeconds: 31 }, ENV])).toEqual([tooLong(151)]);
  });

  it("counts a step's limit, the default when it sets none, and nothing when the limit is refused", () => {
    expect(setupStepSeconds({})).toBe(WORKTREE_SETUP_DEFAULT_SECONDS);
    for (const timeoutSeconds of [1, 30, 150]) expect(setupStepSeconds({ timeoutSeconds })).toBe(timeoutSeconds);
    for (const timeoutSeconds of [0, 151, 1.5, -3, "60", "abc", null, undefined]) expect(setupStepSeconds({ timeoutSeconds })).toBe(0);
  });
});
