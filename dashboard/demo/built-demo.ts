/**
 * The built demo as a browser suite opens it: a tiny static server over the
 * folder `build.ts` wrote, and the wait for a page to finish drawing. Shared
 * by the suites that drive the demo in chromium (`click-through.e2e.test.ts`,
 * the phone suite in `phone/`), so both judge "drawn" the same way.
 *
 * For tests only: nothing the demo ships imports it.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { Page } from "playwright-core";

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
