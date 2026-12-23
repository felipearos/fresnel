/**
 * The host's push devices, answered by the registry (#871): `GET /api/push`
 * reads the public key, the devices and what each can choose (#873),
 * `POST /api/push/devices` changes one thing:
 *
 *   {"action": "register", "endpoint": …, "keys": {"p256dh": …, "auth": …}, "name": …, "origin": …}
 *   {"action": "rename", "device": "<id>", "name": …}
 *   {"action": "choose", "device": "<id>", "kinds": {"pr-merged": true}, "projects": ["<id>"]}
 *                                                          either alone; null projects is all of them
 *   {"action": "remove", "device": "<id>"}
 *   {"action": "test"}                                     one push to every device
 *
 * A thin handler over the adapter: the body's shape is `parsePushDevice`'s,
 * which the hosted function asks too, and the rest is `push.ts`'s to say. Its
 * refusal is a 409 in its own words, and a CLI that did not answer a 502. The
 * devices are the host's, so both rows are served whatever the project list
 * holds. Without an adapter neither is.
 */
import { ControlRouteError, parsePushDevice, readBody } from "./command-requests";
import type { LocalContext } from "./local-world";
import type { PushAdapter, PushAnswer } from "./push-adapter";
import { NOT_SERVED, type RouteRefusal, type RouteWorld } from "./route-table";

type PushRows = Pick<RouteWorld<LocalContext>, "GET /api/push" | "POST /api/push/devices">;

const answered = <T>(answer: PushAnswer<T>): { body: T } | RouteRefusal =>
  answer.ok
    ? { body: answer.value }
    : { status: answer.refused ? 409 : 502, error: answer.refused ? "PushRefused" : "PushUnavailable", message: answer.message };

export function pushGroup(push: PushAdapter | undefined): PushRows {
  if (push === undefined) return { "GET /api/push": NOT_SERVED, "POST /api/push/devices": NOT_SERVED };
  return {
    "GET /api/push": async () => answered(await push.view()),
    "POST /api/push/devices": async ({ context }) => {
      try {
        return answered(await push.act(parsePushDevice(await readBody(context.request))));
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
    },
  };
}
