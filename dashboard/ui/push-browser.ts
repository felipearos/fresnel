/**
 * The browser's side of push alerts (#872), as thin as it can be: what it says
 * of itself, and its one subscription. What any of it means is `push-model.ts`.
 *
 * An endpoint and its keys are secrets: whoever holds them can push to this
 * device. So nothing here logs them, and a failure is told in fixed words and
 * never in the browser's own, which may quote them.
 */
import type { PushRegistration } from "../contracts";
import { deviceId, isIos, keyBytes, sameKey, type Surface } from "./push-model";

/** How long the service worker may take to start. */
const WORKER_WAIT_MS = 10_000;
/** How long the browser may take to get an address from its push service. */
const SUBSCRIBE_WAIT_MS = 30_000;

const flagged = (name: string): boolean => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") === "1";

/** Typed as always there, but absent on plain http and in some private windows, and in a sandboxed frame reading it throws. */
function serviceWorkers(): ServiceWorkerContainer | null {
  try {
    return navigator.serviceWorker ?? null;
  } catch {
    return null;
  }
}

export function readSurface(): Surface {
  const notifications = "Notification" in window;
  return {
    demo: flagged("ralph-demo"),
    secure: window.isSecureContext,
    ios: isIos(navigator.userAgent, navigator.maxTouchPoints),
    standalone: window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true,
    supported: serviceWorkers() !== null && "PushManager" in window && notifications,
    installable: flagged("ralph-installable"),
    permission: notifications ? Notification.permission : "default",
  };
}

/** This browser's subscription, by its device id and the key it was made with. */
export interface CurrentSubscription {
  id: string;
  serverKey: ArrayBuffer | null;
}

async function held(): Promise<PushSubscription | null> {
  const registration = await serviceWorkers()?.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** Looks only: it never asks the operator for anything. Null when there is none, or it cannot be read. */
export async function currentSubscription(): Promise<CurrentSubscription | null> {
  try {
    const subscription = await held();
    return subscription && { id: await deviceId(subscription.endpoint), serverKey: subscription.options.applicationServerKey };
  } catch {
    return null;
  }
}

/** Call it first in the tap, before any `await`: an iPhone asks only while the tap still counts. */
export async function askPermission(): Promise<NotificationPermission> {
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** Rejects when `work` takes too long: `ready` never settles where no worker registers. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export type Subscribed = ({ ok: true } & Pick<PushRegistration, "endpoint" | "keys">) | { ok: false; why: string };

/** Subscribes this browser with the host's key, once the operator has allowed notifications. */
export async function subscribe(publicKey: string): Promise<Subscribed> {
  let registration: ServiceWorkerRegistration;
  try {
    const workers = serviceWorkers();
    if (workers === null) throw new Error("no service workers");
    registration = await within(
      workers.register("/sw.js", { scope: "/", updateViaCache: "none" }).then(() => workers.ready),
      WORKER_WAIT_MS,
    );
  } catch {
    return { ok: false, why: "The part of the dashboard that receives alerts did not start in this browser. Reload the page and try again." };
  }
  try {
    let subscription = await registration.pushManager.getSubscription();
    if (subscription !== null && !sameKey(subscription.options.applicationServerKey, publicKey)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await within(
      registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }),
      SUBSCRIBE_WAIT_MS,
    );
    const { endpoint, keys } = subscription.toJSON();
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("incomplete subscription");
    return { ok: true, endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
  } catch {
    return { ok: false, why: "This browser could not get an address from its push service. Check its connection and that it allows push messages, then try again." };
  }
}

/** Whether this browser holds no subscription afterwards. */
export async function unsubscribe(): Promise<boolean> {
  try {
    const subscription = await held();
    return subscription === null || (await subscription.unsubscribe());
  } catch {
    return false;
  }
}
