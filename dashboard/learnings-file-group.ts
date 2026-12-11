/**
 * Filing a learning as a ticket, answered by the registry (#351):
 * `POST /api/learnings/file`.
 *
 *   {"slug": "<entry slug>", "scope": "project" | "harness"}
 *
 * Answers the `LearningFiledView` the harness printed. A CLI that refused —
 * the entry already names a ticket, lacks its evidence, or is gone — is a view
 * with a `problem`, answered 200 like any other view, so the page says why.
 * Filing is idempotent in the harness, so a double click files one ticket.
 * The dispatcher owns the path and the 405; a malformed body is the
 * `ControlRouteError` refusal it names. Without an adapter the row is not
 * served, so the server answers its generic 404.
 */
import type { LocalContext } from "./local-world";
import { ControlRouteError, invalid, optionalText, readBody } from "./command-requests";
import type { LearningScopeName, LearningsFileAdapter } from "./learnings-file-adapter";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type LearningsFileRows = Pick<RouteWorld<LocalContext>, "POST /api/learnings/file">;

/** The shape `<!-- learning: … -->` allows; anything else never reaches the CLI. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/;

export function parseLearningsFileRequest(body: unknown): { slug: string; scope: LearningScopeName } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("the request body must be a JSON object");
  const fields = body as Record<string, unknown>;
  const slug = optionalText(fields, "slug");
  if (slug === null || !SLUG.test(slug)) throw invalid("'slug' is required: the entry's `<!-- learning: … -->` slug");
  const scope = optionalText(fields, "scope");
  if (scope !== "project" && scope !== "harness") throw invalid("'scope' must be 'project' or 'harness'");
  return { slug, scope };
}

export function learningsFileGroup(adapter: LearningsFileAdapter | undefined): LearningsFileRows {
  if (adapter === undefined) return { "POST /api/learnings/file": NOT_SERVED };
  return {
    "POST /api/learnings/file": async ({ context }) => {
      try {
        const { slug, scope } = parseLearningsFileRequest(await readBody(context.request));
        return { body: await adapter.file(slug, scope) };
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
    },
  };
}
