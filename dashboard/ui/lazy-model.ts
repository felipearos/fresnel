/**
 * What a screen loaded on demand (#119) does when its chunk will not load.
 *
 * The usual cause is a redeploy under an open tab: the dashboard restarted or
 * Vercel promoted a new build, every chunk's hashed name changed, and the old
 * name is a 404. A reload fetches the new document and its new names, so the
 * first failure reloads the page. A second failure soon after is not a stale
 * tab (the reload just fetched the current names), so it is shown instead,
 * with a reload button, rather than reloading in a loop.
 */

/** The `sessionStorage` key holding when this tab last reloaded over a failed chunk. */
export const CHUNK_RELOAD_KEY = "ralph-chunk-reload-at";

/** How long after such a reload another failure is shown rather than reloaded again. */
export const CHUNK_RELOAD_WINDOW_MS = 30_000;

/**
 * `"reload"` when the tab has not reloaded over a failed chunk within the
 * window, `"show"` when it has. An unreadable or malformed stamp (storage
 * blocked, a value from elsewhere) counts as no reload yet: reloading once
 * is the recovery that usually works.
 */
export function chunkFailure(nowMs: number, lastReloadAt: string | null): "reload" | "show" {
  const at = lastReloadAt === null ? Number.NaN : Number(lastReloadAt);
  if (!Number.isFinite(at)) return "reload";
  const since = nowMs - at;
  return since >= 0 && since < CHUNK_RELOAD_WINDOW_MS ? "show" : "reload";
}
