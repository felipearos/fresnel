/**
 * The demo served locally (#99): `bun dashboard/demo/serve.ts`
 * (`bun run dashboard:demo`) runs Vite's dev server over the demo folder,
 * with hot module replacement, so an edit to the shell, the boot or the world
 * shows up without a rebuild. There is no proxy: the demo has no backend,
 * `boot.ts` answers `/api` in the browser.
 *
 * It also serves the pictures of a pull request that changes a screen: the
 * `screenshots` block of `.ralph/config.json` names it, and `review/ui-shots.ts`
 * runs it at the base commit and at the head.
 *
 * env: RALPH_DEMO_HOST (default 127.0.0.1), RALPH_DEMO_PORT (default 8795;
 * a busy port fails rather than moving, 0 = any free port).
 */
import { fileURLToPath } from "node:url";

import { createServer, type Plugin } from "vite";

import { dashboardViteConfig, UI_ROOT } from "../vite-config";
import { DEMO_ROOT } from "./build";

export const DEMO_ENV = { host: "RALPH_DEMO_HOST", port: "RALPH_DEMO_PORT" } as const;
export const DEFAULT_DEMO_HOST = "127.0.0.1";
// Beside the dev server's 8794 and the remote preview's 8793.
export const DEFAULT_DEMO_PORT = 8795;

/** The repository root: the shell lives in `../ui`, outside Vite's root. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The document names the shell as `../ui/…`, which the production build
 * resolves from the file. The dev server serves that document at `/` (and at
 * every nested client route), where the browser would ask for `/ui/…`, outside
 * Vite's root, and get nothing. So in dev those links go through `/@fs/`,
 * the way Vite serves a file outside its root.
 */
export function linkShellOutsideRoot(html: string, uiRoot: string = UI_ROOT): string {
  return html.replaceAll('"../ui/', `"/@fs${uiRoot}/`);
}

function shellOutsideRoot(): Plugin {
  return {
    name: "demo-shell-outside-root",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => linkShellOutsideRoot(html),
    },
  };
}

export function portFrom(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_DEMO_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`${DEMO_ENV.port} must be a port number; got '${value}'`);
  return port;
}

async function main(): Promise<void> {
  const host = process.env[DEMO_ENV.host] || DEFAULT_DEMO_HOST;
  let port: number;
  try {
    port = portFrom(process.env[DEMO_ENV.port]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  const base = dashboardViteConfig();
  const server = await createServer({
    ...base,
    plugins: [...(base.plugins ?? []), shellOutsideRoot()],
    root: DEMO_ROOT,
    mode: "development",
    // In dev the per-request and HMR lines are the point.
    logLevel: "info",
    // Nested paths (`/p/tiny-cli/loops/ralph`) are client routes: they get index.html.
    appType: "spa",
    server: {
      host,
      port,
      // A bookmarked port that quietly moved would serve nothing.
      strictPort: true,
      // Nothing here needs another origin to read it.
      cors: false,
      fs: { allow: [REPO_ROOT] },
    },
  });
  const stop = () => {
    // Closing Vite can stall on an open socket; the exit must not.
    setTimeout(() => process.exit(0), 1_000).unref();
    void server.close().then(
      () => process.exit(0),
      () => process.exit(0),
    );
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await server.listen();

  const address = server.httpServer?.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  console.log(`software-factory demo listening on http://${host}:${bound}`);
}

if (import.meta.main) await main();
