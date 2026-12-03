/**
 * The side panel's PR tab over HTTP, local only: `GET /api/pull?number=N`
 * (the PR in full) and `GET /api/pull/diff?number=N` (its patch, read when
 * the Code tab opens). A thin route over `pull-detail-adapter.ts`; the remote
 * dashboard answers both with a 403 (`route-table.ts`), since each runs `gh`
 * with this machine's credentials and the patch is the project's code.
 */
import type { PullDetailAdapter } from "./pull-detail-adapter";

export const PULL_PATH = "/api/pull";
export const PULL_DIFF_PATH = "/api/pull/diff";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

/** The response for a PR path, or null when the path is not one. */
export async function handlePullDetailRoute(request: Request, pathname: string, pulls: PullDetailAdapter): Promise<Response | null> {
  if (pathname !== PULL_PATH && pathname !== PULL_DIFF_PATH) return null;
  if (request.method !== "GET") return new Response("method not allowed", { status: 405, headers: { allow: "GET" } });
  const raw = new URL(request.url).searchParams.get("number") ?? "";
  const number = /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : null;
  if (number === null) return json({ error: "number must be a pull request number" }, 400);
  if (pathname === PULL_DIFF_PATH) return json(await pulls.diff(number));
  const view = await pulls.view(number);
  return "problem" in view && !("number" in view) ? json({ error: view.problem }, 502) : json(view);
}
