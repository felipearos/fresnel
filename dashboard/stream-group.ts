/**
 * The page's change stream as a registry decision (#354): the project's hub
 * makes the streamed Response, and the row hands its status, headers and body
 * over as they are. A hub that cannot be made is a 503 `StreamUnavailable`:
 * the page treats any non-stream answer as "poll instead", so a broken stream
 * costs live updates, never the request. Without a stream the row is not
 * served, so the server answers its generic 404.
 */
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

export interface StreamGroupDeps {
  /** The project's change stream, over the one hub per project the server keeps. */
  stream: (signal: AbortSignal) => Response;
}

type StreamRows = Pick<RouteWorld<LocalContext>, "GET /api/stream">;

export function streamGroup(deps: StreamGroupDeps | undefined): StreamRows {
  if (deps === undefined) return { "GET /api/stream": NOT_SERVED };
  return {
    "GET /api/stream": ({ context }) => {
      let response: Response;
      try {
        response = deps.stream(context.request.signal);
      } catch (error) {
        return { status: 503, error: "StreamUnavailable", message: error instanceof Error ? error.message : String(error) };
      }
      return { status: response.status, headers: Object.fromEntries(response.headers), body: response.body };
    },
  };
}
