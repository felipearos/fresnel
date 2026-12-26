/**
 * What the Notifications page decides (#872): whether this browser can get
 * alerts and what to do when it cannot, whether it already does, and the words
 * for it. Pure: `push-browser.ts` reads the browser and hands the facts in.
 */
import type { PushChoices, PushDeviceRequest, PushDeviceView, PushKindView, PushOutcomeView, PushView } from "../contracts";

export const HERE_BLURB = "Alerts on the browser or app you are using now, even while the dashboard is closed.";
export const LIST_BLURB = "Every phone and desktop this host sends its alerts to.";

/** What the page needs to know of the browser it runs in. */
export interface Surface {
  /** The page is the demo, with no host behind it. */
  demo: boolean;
  /** The browser trusts the address: https, or this machine itself. */
  secure: boolean;
  ios: boolean;
  /** Opened from its own icon, not in a browser tab. */
  standalone: boolean;
  /** The browser has service workers, push and notifications. */
  supported: boolean;
  /** The build has a service worker to register. */
  installable: boolean;
  permission: "default" | "granted" | "denied";
}

export interface Blocked {
  why: string;
  fix: string;
}

/** Why alerts cannot be turned on here, and what to do about it; null when they can. The first reason wins. */
export function cannotTurnOn(facts: Surface, view: Pick<PushView, "publicKey" | "keyProblem">): Blocked | null {
  if (facts.demo) {
    return { why: "This is the demo: there is no machine behind it to send alerts from.", fix: "Install Fresnel on your own machine to use them." };
  }
  if (!facts.secure) {
    return {
      why: "This page is on plain http, and browsers allow alerts only on a secure address.",
      fix: "Open the dashboard on its https address (the hosted one, or one made with tailscale serve), or on http://127.0.0.1 on the host itself.",
    };
  }
  // Before the support check: outside the home screen app, Safari hides push altogether.
  if (facts.ios && !facts.standalone) {
    return {
      why: "Safari on iPhone and iPad allows alerts only for an app on the home screen.",
      fix: "Tap Share, then Add to Home Screen. Open Fresnel from its icon and turn alerts on there.",
    };
  }
  if (!facts.supported) {
    return { why: "This browser cannot receive push alerts.", fix: "Use a current Chrome, Edge, Firefox or Safari, and not a private window." };
  }
  if (!facts.installable) {
    return {
      why: "This copy of the dashboard was built without the part that receives alerts, as the development server's is.",
      fix: "Open the installed dashboard instead.",
    };
  }
  if (facts.permission === "denied") {
    return {
      why: "Notifications from this address were blocked in this browser.",
      fix: "Allow them in the browser's site settings (on a phone, in the system's settings for the app), then reload this page.",
    };
  }
  if (view.publicKey === null) {
    return {
      why: `The host cannot use its signing keys${view.keyProblem === null ? "." : `: ${view.keyProblem}`}`,
      fix: "Repair them on the host, then reload this page.",
    };
  }
  return null;
}

/** The refusal kind the hosted function answers for any change until its store is migrated. */
export const STORE_OUTDATED = "StoreOutdated";

export function storeOutdated(): Blocked {
  return {
    why: "The hosted dashboard's store needs an update before it can change devices.",
    fix: "Apply dashboard/remote/migrations/20261223-push-device-command.sql (the steps are in dashboard/README.md). Until then, turn alerts on from the local dashboard.",
  };
}

/** A device's id, as `push/store.ts` makes it, so the page can find its own row. */
export async function deviceId(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 16); // time-format: not-a-time
}

export type DeviceState = { kind: "on"; id: string } | { kind: "off"; repair: "unknown" | "other-key" | null };

/**
 * Whether alerts reach this browser. `registered` is the id this page has just
 * registered: the hosted read is a snapshot, which lags the answer.
 */
export function deviceState({
  subscription,
  view,
  registered,
}: {
  subscription: { id: string; sameKey: boolean } | null;
  view: Pick<PushView, "devices">;
  registered: string | null;
}): DeviceState {
  if (subscription === null) return { kind: "off", repair: null };
  const { id, sameKey: current } = subscription;
  if (!current) return { kind: "off", repair: "other-key" };
  if (id === registered || view.devices.some((device) => device.id === id)) return { kind: "on", id };
  return { kind: "off", repair: "unknown" };
}

export const REPAIR_TEXT = {
  unknown: "Alerts are off here: this browser was set up for them, but the host does not have it in its list. Turning them on repairs it.",
  "other-key": "Alerts are off here: this browser was set up with a key the host no longer uses. Turning them on repairs it.",
} as const;

/** The bytes of a base64url key. */
export function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(publicKey.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

/** Whether a subscription was made with the host's key. A browser that does not tell the key counts as the same. */
export function sameKey(applicationServerKey: ArrayBuffer | null, publicKey: string): boolean {
  if (applicationServerKey === null) return true;
  const made = new Uint8Array(applicationServerKey);
  const wanted = keyBytes(publicKey);
  return made.length === wanted.length && made.every((byte, index) => byte === wanted[index]);
}

/** An iPad reports itself as a Mac, and only its touch screen tells them apart. */
export const isIos = (userAgent: string, touchPoints: number): boolean =>
  /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes("Macintosh") && touchPoints > 1);

// In this order: Edge and Opera also say Chrome, and every one of them says Safari.
const BROWSERS = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
] as const;
const SYSTEMS = [
  [/Windows/, "Windows"],
  [/Macintosh/, "Mac"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
] as const;

/** A short name for a device nobody has named yet. */
export function defaultName(userAgent: string, facts: Pick<Surface, "ios">): string {
  if (facts.ios) return /iPhone|iPod/.test(userAgent) ? "iPhone" : "iPad";
  if (userAgent.includes("Android")) return userAgent.includes("Mobile") ? "Android phone" : "Android tablet";
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  return browser === undefined || system === undefined ? "This browser" : `${browser} on ${system}`;
}

/** The host's own limit (`push/store.ts`). */
export const MAX_DEVICE_NAME = 60;

const OUTCOMES: Record<PushOutcomeView["outcome"], string> = {
  delivered: "Taken by its push service",
  failed: "Not taken",
  gone: "No longer registered",
};

/** What a test did for one device. Its push service took it: whether the device showed it, nobody here can tell. */
export const outcomeText = ({ outcome, why }: Pick<PushOutcomeView, "outcome" | "why">): string =>
  `${OUTCOMES[outcome]}${why === null ? "" : `: ${why}`}`;

/** Whether a device with these choices gets this kind of alert. */
export const kindIsOn = ({ id, on }: PushKindView, { kinds }: PushChoices): boolean => kinds[id] ?? on;

export type ChoicePatch = Pick<Extract<PushDeviceRequest, { action: "choose" }>, "kinds" | "projects">;

const sameIds = (a: string[] | null, b: string[] | null): boolean =>
  a === null || b === null ? a === b : a.length === b.length && a.every((id) => b.includes(id));

/** What changed from `before` to `after` and nothing else, so a kind set from another page meanwhile stays set. The project list is sent whole; null when nothing did. */
export function choicePatch(kinds: readonly PushKindView[], before: PushChoices, after: PushChoices): ChoicePatch | null {
  const moved = kinds.filter((kind) => kindIsOn(kind, before) !== kindIsOn(kind, after));
  const patch: ChoicePatch = {
    ...(moved.length > 0 && { kinds: Object.fromEntries(moved.map((kind) => [kind.id, kindIsOn(kind, after)])) }),
    ...(!sameIds(before.projects, after.projects) && { projects: after.projects }),
  };
  return Object.keys(patch).length === 0 ? null : patch;
}

const countOn = (kinds: readonly PushKindView[], choices: PushChoices): number => kinds.filter((kind) => kindIsOn(kind, choices)).length;

/**
 * A device's choices in one line, and whether they leave it with no alert at
 * all. Null when the host has not said them: a hosted snapshot from before #873.
 */
export function choicesText(kinds: readonly PushKindView[] | undefined, choices: PushDeviceView["choices"] | undefined): { text: string; silent: boolean } | null {
  if (kinds === undefined || choices === undefined) return null;
  const on = countOn(kinds, choices);
  if (on === 0) return { text: "Gets no alerts: every kind is turned off", silent: true };
  const { projects } = choices;
  if (projects?.length === 0) return { text: "Gets no project's alerts: the ones it was set to have left this host", silent: true };
  return { text: `Gets ${on} of ${kinds.length} kinds of alert, from ${projects === null ? "all projects" : projects.join(", ")}`, silent: false };
}

/** One row of the device list: a device, or a device file the host cannot use. */
export type ListedDevice = { kind: "device"; id: string; device: PushDeviceView; own: boolean } | { kind: "broken"; id: string; why: string };

/** What is wrong with a row, null when nothing is. Failing wins over silent: a send that failed is the one to repair first. */
function needOf(entry: ListedDevice, kinds: readonly PushKindView[] | undefined): "failing" | "silent" | "broken" | null {
  if (entry.kind === "broken") return "broken";
  const { last, choices } = entry.device;
  if (last !== null && !last.ok) return "failing";
  return choicesText(kinds, choices)?.silent === true ? "silent" : null;
}

const NEED_ORDER = ["failing", "silent", "broken", null] as const;

/** The devices as a phone lists them: this one first, since it is the one in the hand, then those that need something. */
export function devicesByNeed({ devices, malformed, kinds }: Pick<PushView, "devices" | "malformed" | "kinds">, own: string | null): ListedDevice[] {
  const entries: ListedDevice[] = [
    ...devices.map((device) => ({ kind: "device" as const, id: device.id, device, own: device.id === own })),
    ...malformed.map(({ id, why }) => ({ kind: "broken" as const, id, why })),
  ];
  const rank = (entry: ListedDevice): number => (entry.kind === "device" && entry.own ? -1 : NEED_ORDER.indexOf(needOf(entry, kinds)));
  // The sort is stable, so each group keeps the host's order.
  return entries.sort((a, b) => rank(a) - rank(b));
}

/** A `RecordStatus` of record-row.tsx, in the tones a device can have. Not imported: the root typecheck reads this file, and no JSX. */
export interface DeviceMark {
  tone: "bad" | "warn";
  label: string;
}

const MARKS: Record<"failing" | "silent" | "broken", DeviceMark> = {
  failing: { tone: "bad", label: "Failing" },
  silent: { tone: "warn", label: "Silent" },
  broken: { tone: "warn", label: "Cannot be used" },
};

/** The mark of a row that needs something; null for one that does not, so a healthy list stays quiet. */
export function deviceMark(entry: ListedDevice, kinds: PushKindView[] | undefined): DeviceMark | null {
  const need = needOf(entry, kinds);
  return need === null ? null : MARKS[need];
}

/** The one thing a phone's row has room to say of a device. Null when the host has not said its choices. */
export function deviceFact(entry: ListedDevice, kinds: PushKindView[] | undefined): string | null {
  if (entry.kind === "broken") return entry.why;
  const { last, choices } = entry.device;
  const need = needOf(entry, kinds);
  if (need === "failing") return last?.why ?? "No reason given";
  if (need === "silent") return "Gets no alerts";
  if (kinds === undefined || choices === undefined) return null;
  const { projects } = choices;
  const from = projects === null ? "all projects" : projects.length === 1 ? projects[0] : `${projects.length} projects`;
  return `${countOn(kinds, choices)} of ${kinds.length} kinds · ${from}`;
}

export interface KindGroup {
  id: "needs" | "info";
  title: string;
  /** How many of the group the device gets, for its closed heading. */
  count: string;
  kinds: PushKindView[];
}

/** The kinds in two groups by their default, not by the choice, so a kind does not move away under the finger that ticks it. */
export function kindGroups(kinds: readonly PushKindView[], choices: PushChoices): KindGroup[] {
  const group = (id: KindGroup["id"], title: string, members: PushKindView[]): KindGroup => ({
    id,
    title,
    count: `${countOn(members, choices)} of ${members.length} on`,
    kinds: members,
  });
  return [
    group("needs", "Needs you", kinds.filter(({ on }) => on)),
    group("info", "For information", kinds.filter(({ on }) => !on)),
  ].filter((each) => each.kinds.length > 0);
}

/** A choice of alerts being made: as the device had it at the first tick, since a poll must not undo one and only what was changed here is sent, and as it is now. */
export interface ChoiceDraft {
  before: PushChoices;
  after: PushChoices;
  /** The ticked projects, kept while "All projects" is chosen. */
  listed: string[];
}

export const newDraft = (choices: PushChoices): ChoiceDraft => ({ before: choices, after: choices, listed: choices.projects ?? [] });

export const tickKind = (draft: ChoiceDraft, id: string, on: boolean): ChoiceDraft => ({ ...draft, after: { ...draft.after, kinds: { ...draft.after.kinds, [id]: on } } });
export const allProjects = (draft: ChoiceDraft): ChoiceDraft => ({ ...draft, after: { ...draft.after, projects: null } });
export const theseProjects = (draft: ChoiceDraft, listed = draft.listed): ChoiceDraft => ({ ...draft, listed, after: { ...draft.after, projects: listed } });

/** Only a list emptied here: a device whose projects all left the host can still change its kinds. */
export const noProjectLeft = (patch: ChoicePatch | null): boolean => patch?.projects?.length === 0;

/** Said when the host has devices but does not send them its alerts, or cannot tell; null when all is well. */
export function alertsWarning({ alerts, devices }: Pick<PushView, "alerts" | "devices">): string | null {
  if (alerts.why !== null) return `The host is not sending its alerts as it should: ${alerts.why}`;
  if (alerts.on || devices.length === 0) return null;
  return "The host is not sending its alerts to these devices: push alerts are switched off in its plugin list (~/.config/ralph/plugins.json).";
}
