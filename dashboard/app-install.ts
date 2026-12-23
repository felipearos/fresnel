/**
 * What makes the dashboard installable as an app: the web manifest, its icons
 * and the head tags that point at them, added to the shell's build by the
 * Vite plugin below.
 *
 * Only Vite's types are imported: `server.ts` imports `build.ts`, which reads
 * the file list from here and must load without Vite.
 */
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

/** The names in {@link FILES}: not content-hashed, so never cached as immutable. */
export const FIXED_NAME_FILES: readonly string[] = Object.keys(FILES);

/**
 * Flags the document as one that can be installed. Nothing reads it yet: it is
 * for the service worker (#858), which only a flagged page may register. The
 * intake build and the demo have no flag.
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

/** Adds the files and the head tags to a build. */
export function appInstall(): Plugin {
  return {
    name: "ralph-app-install",
    // Emitted, not put in a `public` folder: Vite copies that folder to disk
    // itself, and the shell's build writes nothing (`write: false`).
    async generateBundle() {
      for (const [fileName, read] of Object.entries(FILES)) this.emitFile({ type: "asset", fileName, source: await read() });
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
