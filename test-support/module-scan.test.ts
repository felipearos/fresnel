// @vitest-environment node
/**
 * The facts `module-scan.ts` reads off a module (#1266). Each way of reaching a
 * process or a file has a row, and beside it the text that only looks like it:
 * a guard that misses one lets a write path in, and one that cries wolf gets
 * its rules loosened.
 */
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { findModules, readModule, resolveImport, type Module } from "./module-scan";
import { scratchDir } from "./test-scratch";

const ROOT = dirname(import.meta.dirname);

const read = (text: string, file = "dashboard/made-up.ts"): Module => readModule(file, text, ROOT);

describe("starts", () => {
  it.each<[string, string[]]>([
    // The modules, wherever their name stands.
    ['import { spawn } from "child_process";', ["node:child_process"]],
    ['import "node:cluster";', ["node:cluster"]],
    ['export { Worker } from "worker_threads";', ["node:worker_threads"]],
    ['import { dlopen } from "bun:ffi";', ["bun:ffi"]],
    ['import { chromium } from "playwright-core";', ["playwright-core"]],
    ['import cp = require("child_process");', ["node:child_process"]],
    ['const cp = await import("node:child_process");', ["node:child_process"]],
    ["const cp = require(`child_process`);", ["node:child_process"]],
    ['createRequire(import.meta.url)("node:child_process");', ["node:child_process"]],
    ['process.getBuiltinModule("child_process");', ["node:child_process"]],
    ['const name = "cluster";', ["node:cluster"]],
    // Bun's own.
    ['Bun.spawn(["ls"]); Bun.spawnSync(["ls"]); Bun.spawn(["ls"]);', ["Bun.spawn", "Bun.spawnSync"]],
    ["await Bun.$`ls`;", ["Bun.$"]],
    ['Bun["spawn"](["ls"]);', ["Bun.spawn"]],
    ["Bun[`spawnSync`]([]);", ["Bun.spawnSync"]],
    ["globalThis.Bun.spawn([]);", ["Bun.spawn"]],
    ['(globalThis as any)["Bun"]!.spawn([]);', ["Bun.spawn"]],
    ["Bun?.spawn([]);", ["Bun.spawn"]],
    ["const { spawn } = Bun;", ["Bun.spawn"]],
    ["const { spawnSync: run } = globalThis.Bun;", ["Bun.spawnSync"]],
    ["const { Bun: { spawn } } = globalThis;", ["Bun.spawn"]],
    ["let spawn; ({ spawn } = Bun);", ["Bun.spawn"]],
    ["function run({ spawn } = Bun) {}", ["Bun.spawn"]],
    ["class A extends mixin(Bun.spawn) {}", ["Bun.spawn"]],
    ['import { spawn, spawnSync as run, $ } from "bun";', ["Bun.$", "Bun.spawn", "Bun.spawnSync"]],
    ['export { spawn } from "bun";', ["Bun.spawn"]],
    ['const { spawn } = await import("bun");', ["Bun.spawn"]],
    ['require("bun").spawn([]);', ["Bun.spawn"]],
    ['new Worker("./w.ts");', ["new Worker"]],
    ['new globalThis.Worker("./w.ts");', ["new Worker"]],
  ])("%s", (text, starts) => {
    expect(read(text).starts).toEqual(starts);
  });

  it.each([
    '// import { spawn } from "node:child_process"; Bun.spawn([])',
    '/** `"child_process"` */ export const a = 1;',
    'import type { ChildProcess } from "node:child_process";',
    'import { type ChildProcess } from "node:child_process";',
    'export type { ChildProcess } from "node:child_process";',
    'type Cp = typeof import("node:child_process");',
    'type Kind = "cluster" | "child_process";',
    'const text = "imports node:child_process";',
    'const text = "Bun.spawn([])";',
    "const text = `Bun.spawn(${1})`;",
    "const pattern = /Bun.spawn/;",
    "let child: ReturnType<typeof Bun.spawn> | undefined;",
    "declare const Bun: { spawn(argv: string[]): void };",
    'if (typeof Bun !== "undefined") {}',
    "Bun.serve({}); await Bun.sleep(1);",
    'import { serve } from "bun";',
    'import type * as bun from "bun";',
    "const { sleep } = Bun;",
    "const needs = { Bun: 1 }; needs.Bun; tools.Bun.spawn();",
    "const { Bun: version } = needs;",
    "spawn([]);",
    "const kind = Worker; let worker: Worker; new pool.Worker();",
  ])("nothing in: %s", (text) => {
    const { starts, writes } = read(text);
    expect({ starts, writes }).toEqual({ starts: [], writes: [] });
  });

  it("reads JSX as JSX", () => {
    const { starts } = read('export const A = () => <a Bun="x" onClick={() => Bun.spawn([])}>Bun child_process</a>;', "dashboard/ui/a.tsx");
    expect(starts).toEqual(["Bun.spawn"]);
  });
});

describe("Bun used whole", () => {
  it.each([
    "const b = Bun;",
    "f(Bun);",
    "Bun[name];",
    "const all = { Bun };",
    "const all = { ...Bun };",
    "const { sleep, ...rest } = Bun;",
    "const { [name]: it } = Bun;",
    "const { Bun: b } = globalThis;",
    "const b = globalThis.Bun;",
    "export { Bun };",
    "export default Bun;",
    'const b = (await import("bun"));',
    'import * as b from "bun";',
    'import b from "bun";',
    'import { default as b } from "bun";',
    'export * from "bun";',
    'import("bun");',
    'import("bun").then(({ sleep }) => sleep(1));',
    'const b = require("bun");',
  ])("%s", (text) => {
    const { starts, writes } = read(text);
    expect({ starts, writes }).toEqual({ starts: ["Bun"], writes: ["Bun"] });
  });
});

describe("signals", () => {
  it.each<[string, string[]]>([
    ["process.kill(1);", ["process.kill"]],
    ["globalThis.process.kill(1);", ["process.kill"]],
    ['process["kill"](1);', ["process.kill"]],
    ["const { kill } = process;", ["process.kill"]],
    ["const { kill: end } = globalThis.process;", ["process.kill"]],
    ["const { process: { kill } } = globalThis;", ["process.kill"]],
    ['import { kill as end } from "node:process";', ["process.kill"]],
    ['const { kill } = await import("process");', ["process.kill"]],
    ["child.kill();", [".kill"]],
    ["child?.kill?.();", [".kill"]],
    ["this.child['kill']('SIGTERM');", [".kill"]],
    ["const { kill } = child;", [".kill"]],
    ["const { kill: end } = child;", [".kill"]],
    ["const stop = ({ kill }) => kill();", [".kill"]],
    ["let kill; ({ kill } = child);", [".kill"]],
    ["child.kill(); process.kill(1); other.kill();", [".kill", "process.kill"]],
  ])("%s", (text, signals) => {
    expect(read(text).signals).toEqual(signals);
  });

  it.each([
    "// process.kill(1)",
    "const child = { kill: () => {} };",
    "const child = { kill() {} };",
    "const kill = 1; const child = { kill };",
    "interface Child { kill(signal: string): void }",
    "type Kill = typeof process.kill;",
    'const text = "process.kill(1)"; const verb = "kill";',
    "child.killed; process.exit(1);",
    "const { killed: kill } = child;",
    'import type { kill } from "node:process";',
  ])("nothing in: %s", (text) => {
    expect(read(text).signals).toEqual([]);
  });
});

describe("writes", () => {
  it.each<[string, string[]]>([
    ['import { readFileSync, writeFileSync, openSync } from "node:fs";', ["openSync", "writeFileSync"]],
    ['import { rm as remove } from "fs/promises";', ["rm"]],
    ['import { promises } from "fs";', ["promises"]],
    ['import { aNewWritingApi, type Stats } from "node:fs/promises";', ["aNewWritingApi"]],
    ['export { mkdirSync } from "node:fs";', ["mkdirSync"]],
    ['import * as fs from "node:fs";', ["fs"]],
    ['import fs, { readFileSync } from "node:fs";', ["fs"]],
    ['import { default as fs } from "node:fs";', ["fs"]],
    ['import fs = require("node:fs");', ["fs"]],
    ['export * from "node:fs/promises";', ["fs"]],
    ['const fs = await import("node:fs");', ["fs"]],
    ['import("node:fs").then(use);', ["fs"]],
    ['const fs = require("fs");', ["fs"]],
    ['require("fs").readFileSync("x");', ["fs"]],
    ['process.getBuiltinModule("node:fs");', ["fs"]],
    ['const { readFileSync, rmSync: rm } = await import("node:fs");', ["rmSync"]],
    ['const { writeFile } = require("fs/promises");', ["writeFile"]],
    ['const { readFile, ...rest } = require("fs/promises");', ["fs"]],
    ['Bun.write("a", "b"); Bun.file("a");', ["Bun.file", "Bun.write"]],
    ['Bun["write"]("a", "b");', ["Bun.write"]],
    ["const { file } = globalThis.Bun;", ["Bun.file"]],
    ['import { write as put } from "bun";', ["Bun.write"]],
    ['import { Database } from "bun:sqlite";', ["bun:sqlite"]],
    ['const { DatabaseSync } = await import("node:sqlite");', ["node:sqlite"]],
  ])("%s", (text, writes) => {
    expect(read(text).writes).toEqual(writes);
  });

  it.each([
    '// import { writeFileSync } from "node:fs";',
    'import { readFileSync, existsSync, statSync, createReadStream, watch, constants, Stats } from "node:fs";',
    'import { readFile, readdir, access, opendir } from "node:fs/promises";',
    'import type { WriteStream } from "node:fs";',
    'import { type WriteStream } from "node:fs";',
    'import type fs from "node:fs";',
    'import type fs = require("node:fs");',
    'type Fs = typeof import("node:fs");',
    'const { readFileSync, existsSync: has } = await import("node:fs");',
    'const { readFile } = require("node:fs/promises");',
    'const text = "node:fs is a module";',
    'const text = "Bun.write(a, b)";',
    'import type { Database } from "bun:sqlite";',
    'import { writeFileSync } from "./files";',
  ])("nothing in: %s", (text) => {
    expect(read(text).writes).toEqual([]);
  });
});

describe("imports", () => {
  it.each<[string, string, boolean]>([
    ['import "x";', "x", false],
    ['import x from "x";', "x", false],
    ['import {} from "x";', "x", false],
    ['import { type A, b } from "x";', "x", false],
    ['import x, { type A } from "x";', "x", false],
    ['export * from "x";', "x", false],
    ['export { a } from "x";', "x", false],
    ['import x = require("x");', "x", false],
    ['await import("x");', "x", false],
    ["require(`x`);", "x", false],
    ['import type x from "x";', "x", true],
    ['import type * as x from "x";', "x", true],
    ['import { type A, type B } from "x";', "x", true],
    ['export type { A } from "x";', "x", true],
    ['export type * from "x";', "x", true],
    ['export { type A } from "x";', "x", true],
    ['let a: import("x").A;', "x", true],
    ['interface B { a: typeof import("x") }', "x", true],
  ])("%s", (text, specifier, typeOnly) => {
    expect(read(text)).toMatchObject({ imports: [{ specifier, target: null, typeOnly }], unreadable: [] });
  });

  it("lists each import once, sorted, with the file it names", () => {
    const { imports } = read('import { b } from "./server";\nimport { a } from "../loop/paths";\nimport("./server");\nimport type { C } from "./server";');
    expect(imports).toEqual([
      { specifier: "../loop/paths", target: "loop/paths.ts", typeOnly: false },
      { specifier: "./server", target: "dashboard/server.ts", typeOnly: false },
      { specifier: "./server", target: "dashboard/server.ts", typeOnly: true },
    ]);
  });

  it.each([
    '// import "x"',
    "const text = 'import \"x\"';",
    'load("x"); loader.require("x");',
    "export { a };",
  ])("none in: %s", (text) => {
    expect(read(text)).toMatchObject({ imports: [], unreadable: [] });
  });

  it("names the ones whose specifier is not a plain string", () => {
    const { imports, unreadable } = read("await import(name); require(`./${name}`); require('a' + 'b'); import(name);");
    expect(imports).toEqual([]);
    expect(unreadable).toEqual(["import(name)", "require('a' + 'b')", "require(`./${name}`)"]);
  });
});

/** A scratch root holding `files`, each an empty module unless given a text. */
function tree(files: Record<string, string>): string {
  const root = scratchDir("module-scan-");
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe("resolveImport", () => {
  it("finds the file a specifier names", () => {
    const files = ["loop/a.ts", "loop/both.ts", "loop/both.tsx", "loop/view.tsx", "loop/old.mjs", "loop/folder/index.tsx", "loop/style.css", "dashboard/ui/lib/cn.ts", "dashboard/site/src/lib/cn.ts"];
    const root = tree(Object.fromEntries(files.map((file) => [file, ""])));
    const cases: [from: string, specifier: string, target: string | null][] = [
      ["loop/b.ts", "./a.ts", "loop/a.ts"],
      ["loop/b.ts", "./a", "loop/a.ts"],
      ["loop/b.ts", "./both", "loop/both.ts"],
      ["loop/b.ts", "./view", "loop/view.tsx"],
      ["loop/b.ts", "./old", "loop/old.mjs"],
      ["loop/b.ts", "./folder", "loop/folder/index.tsx"],
      ["loop/folder/index.tsx", ".", "loop/folder/index.tsx"],
      ["loop/b.ts", "./a.js", "loop/a.ts"],
      ["loop/b.ts", "./style.css?inline", "loop/style.css"],
      ["loop/b.ts", "./a?raw", "loop/a.ts"],
      ["dashboard/deep/x.ts", "../../loop/a", "loop/a.ts"],
      ["dashboard/ui/x.tsx", "@/lib/cn", "dashboard/ui/lib/cn.ts"],
      ["dashboard/site/src/x.tsx", "@/lib/cn", "dashboard/site/src/lib/cn.ts"],
      ["loop/b.ts", join(root, "loop/a.ts"), "loop/a.ts"],
      // No file: still there, as written.
      ["dashboard/x.ts", "../loop/./gone?raw", "loop/gone"],
      ["dashboard/ui/x.tsx", "@/gone", "dashboard/ui/gone"],
      // Not a path of the repository.
      ["loop/b.ts", "node:fs", null],
      ["loop/b.ts", "react", null],
      ["loop/b.ts", "@scope/name", null],
      ["loop/b.ts", "@/lib/cn", null],
    ];
    expect(cases.map(([from, specifier]) => [from, specifier, resolveImport(root, from, specifier)])).toEqual(cases);
  });
});

describe("findModules", () => {
  it("reads every module under the folders but the tests and what is not source", () => {
    const kept = ["a.ts", "b.tsx", "c.mts", "d.cts", "deep/er/i.ts", "e.js", "f.jsx", "g.mjs", "h.cjs"].map((name) => `app/${name}`);
    const skipped = ["app/a.test.ts", "app/b.e2e.test.tsx", "app/notes.md", "app/data.json", "app/node_modules/p/index.js", "app/dist/out.js", "app/.cache/x.ts", "other/z.ts"];
    const root = tree(Object.fromEntries([...kept, ...skipped].map((file) => [file, ""])));
    symlinkSync(join(root, "other"), join(root, "app/linked"));
    symlinkSync(join(root, "other/z.ts"), join(root, "app/linked.ts"));
    expect(findModules(root, ["app"]).map(({ file }) => file)).toEqual(kept);
    expect(findModules(root, ["other", "app", "app/deep"]).map(({ file }) => file)).toEqual([...kept, "other/z.ts"]);
  });

  it("gives each module its facts", () => {
    const root = tree({ "app/a.ts": 'import { b } from "./b";\nBun.spawn([]);', "app/b.ts": "export const b = 1;" });
    expect(findModules(root, ["app"])).toEqual([
      { file: "app/a.ts", imports: [{ specifier: "./b", target: "app/b.ts", typeOnly: false }], starts: ["Bun.spawn"], signals: [], writes: [], unreadable: [] },
      { file: "app/b.ts", imports: [], starts: [], signals: [], writes: [], unreadable: [] },
    ]);
  });

  it("throws for a folder that is not there", () => {
    expect(() => findModules(tree({}), ["gone"])).toThrow(/ENOENT/);
  });

  // The hosted parts alone: `dashboard/read-only.test.ts` reads all 600 modules.
  it("reads this repository's own files", () => {
    const files = findModules(ROOT, ["dashboard/remote"]).map(({ file }) => file);
    expect(files).toContain("dashboard/remote/bridge.ts");
    expect(files.filter((file) => file.includes(".test."))).toEqual([]);
  });
});
