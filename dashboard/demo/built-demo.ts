/**
 * The built demo as a browser suite opens it: the folder `build.ts` writes,
 * built once for a whole test run, a tiny static server over it, and the wait
 * for a page to finish drawing. Shared
 * by the suites that drive the demo in chromium (`click-through.e2e.test.ts`,
 * the phone suite in `phone/`), so both judge "drawn" the same way.
 *
 * For tests only: nothing the demo ships imports it.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, extname, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import type { Page } from "playwright-core";

import { RUN_ROOT_PREFIX } from "../../test-support/test-tmp";
import { bunPath } from "../fixtures";

/** How long a page may take to finish drawing on a loaded host. */
export const RENDER_TIMEOUT_MS = 30_000;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

/** How long a suite waits for the build another one started, before it builds its own. */
const SHARED_BUILD_TIMEOUT_MS = 90_000;

async function buildWithBun(outDir: string): Promise<void> {
  await promisify(execFile)(bunPath(), [join(import.meta.dirname, "build.ts"), outDir]);
}

/**
 * The folder of the built demo, for the whole test run: the first suite to ask
 * builds it, and the others wait for that build. Thirty suites drive the demo,
 * and each used to build the same folder for itself.
 *
 * It lies in the run's own temp root (`test-support/test-tmp.global.ts`), which
 * is new for every run and removed after it, so a build never outlives the
 * source it was made from. Without such a root, or in watch mode, where the
 * source changes under one root, the caller gets a build of its own. So it does
 * when the shared build failed or never ended: that costs time, never a suite,
 * and a demo that does not build then fails in each suite with its own error.
 */
export async function demoFolder({
  root = tmpdir(),
  mode = process.env.VITEST_MODE,
  build = buildWithBun,
  timeoutMs = SHARED_BUILD_TIMEOUT_MS,
}: { root?: string; mode?: string | undefined; build?: (outDir: string) => Promise<void>; timeoutMs?: number } = {}): Promise<string> {
  const own = async (): Promise<string> => {
    const outDir = join(mkdtempSync(join(root, "ralph-demo-own-")), "dist");
    await build(outDir);
    return outDir;
  };
  if (!basename(root).startsWith(RUN_ROOT_PREFIX) || mode === "WATCH") return await own();

  const shared = join(root, "ralph-demo-shared");
  const outDir = join(shared, "dist");
  const ended = join(shared, "ended");
  try {
    // Only one caller can make the folder: that one builds.
    mkdirSync(shared);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const deadline = Date.now() + timeoutMs;
    while (!existsSync(ended) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    return existsSync(ended) && readFileSync(ended, "utf8") === "built" ? outDir : await own();
  }
  try {
    await build(outDir);
  } catch (error) {
    writeFileSync(ended, "failed");
    throw error;
  }
  writeFileSync(ended, "built");
  return outDir;
}

/** The served folder: where it answers, and how to stop it. */
export interface BuiltDemo {
  origin: string;
  close: () => Promise<void>;
}

/** Serves the built folder: the file at the path, else `index.html` (the build's links are absolute). */
export function serve(root: string): Promise<BuiltDemo> {
  const index = join(root, "index.html");
  const server = createServer((request, response) => {
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      pathname = "/";
    }
    const candidate = normalize(join(root, pathname));
    const inside = candidate === root || candidate.startsWith(root + sep);
    const file = inside && existsSync(candidate) && statSync(candidate).isFile() ? candidate : index;
    response.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("the static server has no port"));
      else {
        resolve({
          origin: `http://127.0.0.1:${address.port}`,
          close: () => new Promise<void>((closed) => server.close(() => closed())),
        });
      }
    });
  });
}

/** Waits until `#root` has drawn text and no skeleton is left; false if it never did in time. */
export async function rendered(target: Page): Promise<boolean> {
  try {
    await target.waitForFunction(
      () => {
        const root = document.getElementById("root");
        if (root === null || root.innerText.trim() === "") return false;
        return root.querySelector('[data-slot="skeleton"]') === null;
      },
      undefined,
      { timeout: RENDER_TIMEOUT_MS, polling: 100 },
    );
    return true;
  } catch {
    return false;
  }
}
