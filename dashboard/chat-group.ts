/**
 * The rows `chat-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const chatGroup = {
  "POST /api/chat": FALL_THROUGH,
  "GET /api/chat/<id>": FALL_THROUGH,
  "DELETE /api/chat/<id>": FALL_THROUGH,
  "POST /api/chat/<id>/turn": FALL_THROUGH,
  "GET /api/chat/<id>/events": FALL_THROUGH,
  "POST /api/chat/<id>/mode": FALL_THROUGH,
  "POST /api/chat/<id>/stop-and-fix": FALL_THROUGH,
  "POST /api/chat/<id>/handback": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
