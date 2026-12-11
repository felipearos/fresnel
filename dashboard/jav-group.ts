/**
 * Jav, answered by the registry (#351): `GET /api/jav` reads the routing,
 * `POST /api/jav/save` validates and writes it, over the Jav adapter. The
 * candidate is judged by `models/jav.ts`, and a refused one is a 400 carrying
 * every problem, with the file untouched. The dispatcher owns the path and
 * the 405. Without an adapter both rows are not served, so the server answers
 * its generic 404.
 */
import type { LocalContext } from "./local-world";
import type { JavAdapter } from "./jav-adapter";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type JavRows = Pick<RouteWorld<LocalContext>, "GET /api/jav" | "POST /api/jav/save">;

export function javGroup(jav: JavAdapter | undefined): JavRows {
  if (jav === undefined) return { "GET /api/jav": NOT_SERVED, "POST /api/jav/save": NOT_SERVED };
  return {
    "GET /api/jav": async () => ({ body: await jav.read() }),
    "POST /api/jav/save": async ({ context }) => {
      // The body is read as text here, not through `readBody`, so a refusal
      // keeps Jav's own `JavRequestError` messages.
      let body: unknown;
      try {
        body = JSON.parse(await context.request.text());
      } catch {
        return { status: 400, error: "JavRequestError", message: "the request body is not valid JSON" };
      }
      const config = typeof body === "object" && body !== null && "config" in body ? body.config : undefined;
      if (config === undefined) return { status: 400, error: "JavRequestError", message: "the request body must carry 'config'" };
      const saved = await jav.save(config);
      if (saved.valid) return { body: saved };
      // The refusal every write answers with (`{ error, message, problems }`),
      // so the page's command module lists the problems; the save's own fields
      // stay. It carries more than a `RouteRefusal` can, so it is an answer
      // with a 400. Held in a local first because an object literal returned
      // directly would fail the excess-property check against the row's
      // `JavSaveResult`; a variable is a `JavSaveResult` with extra keys.
      const refused = { error: "JavInvalid", message: "the routing was refused", ...saved };
      return { status: 400, body: refused };
    },
  };
}
