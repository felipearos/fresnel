/**
 * The demo runs in the visitor's browser (#99), so nothing the router reaches
 * may need Node or Bun. This walks the router's import graph as a bundler
 * would see it — type-only imports erased by the transformer Vite bundles the
 * demo with — and names the chain of files that reaches any Node or Bun module,
 * or any file outside `dashboard/` but the rule leaf listed below (house rule
 * 3: the demo router imports no other ralph code).
 *
 * The walks overlap, and transpiling is most of their cost, so each file is
 * transpiled once for the whole suite (#1141): on a loaded host, a walk that
 * transpiled everything again ran past the test timeout.
 *
 * It reads files only, so it spawns nothing and needs no `subprocessSuite`.
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const BUILTINS = new Set(builtinModules);

/** A relative specifier's file: the extension a TS import may leave off, or a folder's index. */
function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

/** How often each file was transpiled, by absolute path: the last test holds every count to one. */
const transpiles = new Map<string, number>();

/** What survives transpiling: type-only imports and specifiers are gone, as in the browser bundle. */
async function readValueImports(file: string): Promise<string[]> {
  transpiles.set(file, (transpiles.get(file) ?? 0) + 1);
  // Only the import list is wanted, so skip the source map and the search for a tsconfig.
  const { code } = await transformWithOxc(readFileSync(file, "utf8"), file, { sourcemap: false, tsconfig: false });
  return ts.preProcessFile(code, true, true).importedFiles.map((entry) => entry.fileName);
}

/** Keyed by absolute path. It holds the promise, so two walks at once would still share one read. */
const importsByFile = new Map<string, Promise<string[]>>();

function valueImports(file: string): Promise<string[]> {
  let imports = importsByFile.get(file);
  if (imports === undefined) {
    imports = readValueImports(file);
    importsByFile.set(file, imports);
  }
  return imports;
}

const isServerOnly = (specifier: string): boolean =>
  specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:") || BUILTINS.has(specifier);

/**
 * What the demo router may take from outside the dashboard: the one rule leaf
 * whose defaults its made-up sentinel starts from (#1268). It is walked too,
 * so an import added to it is seen here.
 */
const LEAVES = new Set(["loop/sentinel-rules.ts"]);

interface Walk {
  /** Every file reached, relative to the repository root. */
  files: Set<string>;
  /** Each server-only import, as the chain of files that reached it. */
  offences: string[];
}

async function walk(entry: string): Promise<Walk> {
  const files = new Set<string>();
  const offences: string[] = [];
  const visit = async (file: string, chain: string[]): Promise<void> => {
    const name = relative(ROOT, file);
    if (files.has(name)) return;
    files.add(name);
    const here = [...chain, name];
    for (const specifier of await valueImports(file)) {
      if (specifier.startsWith(".")) {
        const target = resolveRelative(file, specifier);
        if (target === null) offences.push(`${here.join(" -> ")} -> ${specifier} (unresolved)`);
        else if (!relative(ROOT, target).startsWith(`dashboard/`) && !LEAVES.has(relative(ROOT, target))) offences.push(`${here.join(" -> ")} -> ${relative(ROOT, target)} (outside dashboard/)`);
        else await visit(target, here);
      } else if (isServerOnly(specifier)) {
        offences.push(`${here.join(" -> ")} -> ${specifier}`);
      }
    }
  };
  await visit(resolve(ROOT, entry), []);
  return { files, offences };
}

describe("the demo router is browser-safe", () => {
  it("reaches no Node or Bun module through its imports", async () => {
    const { files, offences } = await walk("dashboard/demo/router.ts");
    expect(offences).toEqual([]);
    // Proof the walk followed the imports rather than stopping at the entry.
    expect(files).toContain("dashboard/aggregate.ts");
    expect(files).toContain("dashboard/demo/world.ts");
    // An entry nobody needs any more would quietly let the leaf back in.
    for (const leaf of LEAVES) expect(files).toContain(leaf);
  });

  it("flags a file outside the dashboard", async () => {
    const { offences } = await walk("dashboard/preview.ts");
    expect(offences.some((offence) => offence.includes("(outside dashboard/)"))).toBe(true);
  });

  it("keeps the ci-health fold the demo shares with the server browser-safe", async () => {
    expect((await walk("dashboard/ci-health-fold.ts")).offences).toEqual([]);
  });

  it("flags a file known to need Node", async () => {
    const { offences } = await walk("dashboard/ci-health.ts");
    expect(offences.some((offence) => offence.startsWith("dashboard/ci-health.ts -> node:"))).toBe(true);
  });

  it("transpiles no file twice, however many walks reach it", async () => {
    // Its own two walks, so that it proves the same when it runs alone.
    const router = await walk("dashboard/demo/router.ts");
    const fold = await walk("dashboard/ci-health-fold.ts");
    // Without a shared file, a count of one would say nothing about the cache.
    expect([...fold.files].some((file) => router.files.has(file))).toBe(true);
    expect(transpiles.size).toBeGreaterThan(0);
    expect([...transpiles].filter(([, count]) => count !== 1)).toEqual([]);
  });
});
