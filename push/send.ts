/**
 * Send one message to the devices of this host that want it (#869), encrypted for each and
 * signed with the host's keys (`push/store.ts`).
 *
 * A push must never hold a loop: all devices at once, one budget for the whole
 * send, no retries. The budget is under the 10 s after which the plugin host
 * (`plugins/plugins.ts`) backs off from a plugin that failed.
 *
 * A reason is written from the answer's status or the error's code, never from
 * a body or an error's message: either may quote the endpoint, which is a
 * secret.
 */
import { type RequestDetails, generateRequestDetails } from "web-push";

import type { Fetch } from "../reporter/types";
import {
  type Device,
  type DeviceList,
  type Env,
  PushError,
  type VapidKeys,
  endpointProblem,
  listDevices,
  recordResult,
  removeDevice,
  vapidKeys,
} from "./store";

export const SEND_BUDGET_MS = 8_000;
/** Who a push service can write to about these pushes. The project's address, not a person's. */
export const VAPID_CONTACT = "https://github.com/felipearos/fresnel";

export interface PushMessage {
  payload: string;
  /** How long the push service keeps it for a device that is off. */
  ttlSeconds: number;
  urgency: "normal" | "high";
}

export interface DeviceOutcome {
  id: string;
  name: string;
  /** `gone`: the push service no longer knows the device. */
  outcome: "delivered" | "gone" | "failed";
  why: string | null;
}

export interface SendDeps {
  env?: Env;
  fetcher?: Fetch;
  budgetMs?: number;
  now?: () => Date;
}

type Answer = { status: number } | { why: string };

/** An error by its code alone. `fetch` keeps the system's code on the cause (Node) or on the error (Bun). */
function errorCode(error: unknown): string {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  const found = cause?.code ?? code;
  return typeof found === "string" && /^[A-Za-z0-9_]{1,40}$/.test(found) ? ` (${found})` : "";
}

async function post(device: Device, message: PushMessage, keys: VapidKeys, fetcher: Fetch, signal: AbortSignal): Promise<Answer> {
  const refused = endpointProblem(device.endpoint);
  if (refused !== null) return { why: refused };
  let request: RequestDetails;
  try {
    request = generateRequestDetails({ endpoint: device.endpoint, keys: device.keys }, message.payload, {
      vapidDetails: { subject: VAPID_CONTACT, ...keys },
      TTL: message.ttlSeconds,
      urgency: message.urgency,
    });
  } catch {
    return { why: "the message could not be encrypted for this device" };
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    // `fetch` counts the body itself.
    if (name !== "Content-Length") headers.set(name, String(value));
  }
  try {
    // A redirect would take the signed request to a host nobody checked.
    const response = await fetcher(device.endpoint, {
      method: "POST",
      headers,
      body: new Uint8Array(request.body!),
      redirect: "manual",
      signal,
    });
    // Not read, and not waited for: only the status matters.
    response.body?.cancel().catch(() => {});
    return { status: response.status };
  } catch (error) {
    return { why: `the push service could not be reached${errorCode(error)}` };
  }
}

function failure(status: number): string | null {
  if (status >= 200 && status < 300) return null;
  if (status >= 300 && status < 400) return `the push service answered with a redirect (${status}), which is not followed`;
  return `the push service answered ${status}`;
}

/**
 * Send to the devices and record what happened to each. `message` is asked per
 * device, because the address a tap opens is on the origin the device was
 * registered from; null leaves the device out. Throws only when the devices or the signing keys cannot be read.
 */
export async function sendToDevices(
  message: (device: Device) => PushMessage | null,
  { env = process.env, fetcher = fetch, budgetMs = SEND_BUDGET_MS, now = () => new Date() }: SendDeps = {},
): Promise<{ sent: DeviceOutcome[]; skipped: DeviceList["malformed"] }> {
  const deadline = Date.now() + budgetMs;
  const { devices, malformed } = listDevices(env);
  const wanted = devices.flatMap((device) => {
    const asked = message(device);
    return asked === null ? [] : [{ device, asked }];
  });
  // Before the keys are read: with nobody to send to, broken ones cost nothing.
  if (wanted.length === 0) return { sent: [], skipped: malformed };
  const keys = vapidKeys(env);

  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as aborted: the budget holds even if a request ignores its signal.
  const expired = new Promise<Answer>((resolve) => {
    timer = setTimeout(() => {
      resolve({ why: `the push service did not answer within ${budgetMs / 1000} s` });
      abort.abort();
    }, budgetMs);
  });

  const sendOne = async ({ device, asked }: (typeof wanted)[number]): Promise<DeviceOutcome> => {
    const { id, name } = device;
    const answer = await Promise.race([post(device, asked, keys, fetcher, abort.signal), expired]);
    let why = "why" in answer ? answer.why : failure(answer.status);
    const gone = "status" in answer && (answer.status === 404 || answer.status === 410);
    if (gone) {
      const unknown = `the push service no longer knows this device (${answer.status})`;
      try {
        await removeDevice(id, env, Math.max(0, deadline - Date.now()));
        return { id, name, outcome: "gone", why: `${unknown}, so it was removed` };
      } catch (error) {
        // Left for the next send, which gets the same answer.
        why = `${unknown}, and it could not be removed yet${error instanceof PushError ? "" : errorCode(error)}`;
      }
    }
    try {
      recordResult(id, { at: now().toISOString(), ok: why === null, why }, env);
    } catch {
      // The note is lost, not the push.
    }
    return { id, name, outcome: gone ? "gone" : why === null ? "delivered" : "failed", why };
  };

  try {
    return { sent: await Promise.all(wanted.map(sendOne)), skipped: malformed };
  } finally {
    clearTimeout(timer);
  }
}
