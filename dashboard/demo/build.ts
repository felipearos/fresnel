/**
 * The demo's static build (#99): `bun dashboard/demo/build.ts [outDir]`
 * (`bun run demo:build`) writes the real dashboard shell, booted over the
 * simulated world, as a folder any static host serves. There is no server:
 * `boot.ts` answers the shell's `/api` requests in the browser.
 *
 * `index.html` is also written as `404.html`: a static host that serves that
 * page for an unknown path opens a deep link (`/p/tiny-cli/loops/ralph`) in
 * the app, whose router then draws the right view.
 */
import { copyFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The demo's folder, Vite's root for this build. */
export const DEMO_ROOT = fileURLToPath(new URL(".", import.meta.url));

export const DEFAULT_OUT_DIR = join(DEMO_ROOT, "dist");

export async function buildDemo(outDir: string): Promise<void> {
  // Loaded here, as `dashboard/build.ts` does: importing this module (a test,
  // `serve.ts` naming `DEMO_ROOT`) must not load Vite and its plugins.
  const [{ build }, { dashboardViteConfig }] = await Promise.all([import("vite"), import("../vite-config")]);
  // Vite sets `NODE_ENV` on the process when it is unset and compiles the
  // client against it: the demo is always built as production, and the
  // caller's own value is put back afterwards, as `dashboard/build.ts` does.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({
      ...dashboardViteConfig(),
      // The demo's document, which loads the shell from `../ui`. Tailwind
      // still scans the repo: `ui/globals.css` pins `source("../..")`.
      root: DEMO_ROOT,
      mode: "production",
      build: {
        outDir,
        emptyOutDir: true,
        // Every asset at the top level, beside index.html.
        assetsDir: "",
        minify: true,
      },
    });
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
  await copyFile(join(outDir, "index.html"), join(outDir, "404.html"));
}

if (import.meta.main) {
  const outDir = resolve(process.argv[2] ?? DEFAULT_OUT_DIR);
  try {
    await buildDemo(outDir);
    console.log(`demo written to ${outDir}`);
  } catch (error) {
    console.error(`demo build failed:\n${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
