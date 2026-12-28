/**
 * The built demo as a browser suite opens it: a tiny static server over the
 * folder `build.ts` wrote, and the wait for a page to finish drawing. Shared
 * by the suites that drive the demo in chromium (`click-through.e2e.test.ts`,
 * the phone suite in `phone/`), so both judge "drawn" the same way.
 *
 * For tests only: nothing the demo ships imports it.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import type { Page } from "playwright-core";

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

/** The served folder: where it answers, and how to stop it. */
export interface BuiltDemo {
  origin: string;
  close: () => Promise<void>;
}

/** How long a suite waits for another one's build before it makes its own: a build takes 4 s alone, 15 s on a busy host. */
const SHARED_BUILD_WAIT_MS = 90_000;

/** Builds the demo into `out`, as an operator does. */
const build = async (out: string): Promise<void> => {
  await promisify(execFile)(bunPath(), [join(import.meta.dirname, "build.ts"), out], { maxBuffer: 16 * 1024 * 1024 });
};

/**
 * The built demo, once per Vitest run: the first suite to ask builds it, the
 * others wait for that and serve the same folder, which nobody writes to.
 * Every one of the 30 browser suites used to build its own.
 *
 * `root` is the run's own temp folder (`test-support/test-tmp.global.ts`), new
 * for every run and removed after it, so a build is never older than the run.
 * Making the folder is the lock. A builder that failed or died costs the others
 * a build of their own in `own`, whose error is then the one they report.
 */
export async function sharedBuild(own: string, { root = tmpdir(), make = build, waitMs = SHARED_BUILD_WAIT_MS } = {}): Promise<string> {
  const shared = join(root, "ralph-demo-shared");
  const dist = join(shared, "dist");
  const failed = join(shared, "failed");
  let first = true;
  try {
    mkdirSync(shared);
  } catch {
    first = false;
  }
  if (first) {
    try {
      await make(join(shared, "building"));
      // Renamed when whole: a folder named `dist` is a finished one.
      renameSync(join(shared, "building"), dist);
      return dist;
    } catch (error) {
      writeFileSync(failed, String(error));
      throw error;
    }
  }
  const deadline = Date.now() + waitMs;
  while (!existsSync(dist) && !existsSync(failed) && Date.now() < deadline) await new Promise((next) => setTimeout(next, 50));
  if (existsSync(dist)) return dist;
  await make(own);
  return own;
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
