/**
 * What makes the dashboard installable as an app: the web manifest, its icons,
 * the head tags that point at them and the service worker, added to the
 * shell's build by the Vite plugin below.
 *
 * Only Vite's types are imported at the top: `server.ts` imports `build.ts`,
 * which reads the file list from here and must load without Vite.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/** The dark `--background` of `ui/globals.css`, `oklch(0.145 0 0)`, as the hex a manifest needs. */
const DARK_BACKGROUND = "#0a0a0a";
/** The light `--background`, `oklch(1 0 0)`. */
const LIGHT_BACKGROUND = "#ffffff";

export const MANIFEST = {
  name: "Fresnel",
  short_name: "Fresnel",
  id: "/",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: DARK_BACKGROUND,
  theme_color: DARK_BACKGROUND,
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

const fromDisk = (path: string) => (): Promise<Uint8Array> => readFile(fileURLToPath(new URL(path, import.meta.url)));

/**
 * Every file served at the root under a fixed name, with where its bytes come
 * from. The PNGs are drawn by `app-icons/render.ts`; the favicon is the
 * landing page's own file, so the two cannot differ.
 *
 * Do not rename these freely. `vercel.json` caches for a year any name that
 * ends in `-`, exactly 8 characters and an extension, because that is what a
 * content hash looks like: `icon-maskable.png` or `apple-touch-icon-180.png`
 * would match and never be fetched again. A new name also goes in the
 * `no-cache` rule there.
 */
const FILES: Record<string, () => string | Promise<Uint8Array>> = {
  "manifest.webmanifest": () => `${JSON.stringify(MANIFEST, null, 2)}\n`,
  "icon-192.png": fromDisk("./app-icons/icon-192.png"),
  "icon-512.png": fromDisk("./app-icons/icon-512.png"),
  "icon-maskable-512.png": fromDisk("./app-icons/icon-maskable-512.png"),
  "apple-touch-icon.png": fromDisk("./app-icons/apple-touch-icon.png"),
  "favicon.svg": fromDisk("./site/public/favicon.svg"),
};

/**
 * The service worker's name. Fixed, as the browser asks for the same address
 * to find out whether there is a newer one.
 */
const WORKER_FILE = "sw.js";

/** The names in {@link FILES}, and the worker's: not content-hashed, so never cached as immutable. */
export const FIXED_NAME_FILES: readonly string[] = [...Object.keys(FILES), WORKER_FILE];

/**
 * Flags the document as one that can be installed: the page registers the
 * service worker (#858) only when this is there. The intake build and the demo
 * have no flag.
 */
export const INSTALLABLE_META = '<meta name="ralph-installable" content="1">';

const HEAD_TAGS = [
  // A browser fetches a manifest without cookies unless told otherwise. Behind
  // Vercel Authentication that request has no session, and the answer is a
  // redirect to the login instead of the manifest.
  '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">',
  `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${LIGHT_BACKGROUND}">`,
  `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${DARK_BACKGROUND}">`,
  '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">',
  '<link rel="icon" type="image/svg+xml" href="/favicon.svg">',
  INSTALLABLE_META,
].join("\n    ");

/** `worker.ts` as the plain script a browser runs, still without its `BUILD_ID`. */
async function compileWorker(): Promise<string> {
  const path = fileURLToPath(new URL("./app-worker/worker.ts", import.meta.url));
  // Imported here for the reason at the top: only a build may load Vite.
  const { transformWithOxc } = await import("vite");
  return (await transformWithOxc(await readFile(path, "utf8"), path, { sourcemap: false })).code;
}

/**
 * One id for a whole build: a hash of every file's name and bytes, so the same
 * source always gives the same id and any changed file another one.
 */
function buildId(files: ReadonlyMap<string, string | Uint8Array>): string {
  const hash = createHash("sha256");
  for (const name of [...files.keys()].sort()) {
    const body = Buffer.from(files.get(name) ?? "");
    // The lengths keep one file's end from reading as the next one's start.
    hash.update(`${Buffer.byteLength(name)}:${name}:${body.length}:`).update(body);
  }
  return hash.digest("hex").slice(0, 16);
}

/** Adds the files, the head tags and the service worker to a build. */
export function appInstall(): Plugin {
  return {
    name: "ralph-app-install",
    // Emitted, not put in a `public` folder: Vite copies that folder to disk
    // itself, and the shell's build writes nothing (`write: false`).
    generateBundle: {
      // After Vite's own hook, which is what puts `index.html` in the bundle.
      order: "post",
      async handler(_options, bundle) {
        const document = bundle["index.html"];
        if (document?.type !== "asset") throw new Error("dashboard shell build has no index.html to put the build id in");
        const files = new Map(Object.values(bundle).map((file) => [file.fileName, file.type === "chunk" ? file.code : file.source]));
        for (const [fileName, read] of Object.entries(FILES)) {
          const source = await read();
          this.emitFile({ type: "asset", fileName, source });
          // Added by hand: a file emitted in this hook is not in `bundle` yet.
          files.set(fileName, source);
        }
        const worker = await compileWorker();
        files.set(WORKER_FILE, worker);

        // The id is of the document and the worker as they are before they
        // carry it: neither can hold a hash of itself.
        const id = buildId(files);
        const html = typeof document.source === "string" ? document.source : new TextDecoder().decode(document.source);
        if (!html.includes("</head>")) throw new Error("dashboard shell has no </head> to add the build id to");
        document.source = html.replace("</head>", `  <meta name="ralph-build" content="${id}">\n  </head>`);
        this.emitFile({ type: "asset", fileName: WORKER_FILE, source: `const BUILD_ID = ${JSON.stringify(id)};\n${worker}` });
      },
    },
    transformIndexHtml: {
      // After Vite has handled the document's own links, so it does not try to
      // resolve or hash these.
      order: "post",
      handler(html) {
        if (!html.includes("</head>")) throw new Error("dashboard shell has no </head> to add the install tags to");
        return html.replace("</head>", `  ${HEAD_TAGS}\n  </head>`);
      },
    },
  };
}
