/**
 * The remote dashboard's page rules (spec #165 §8): the bridge banner, the
 * snapshot stamp, the control lock and a relayed command's answer.
 *
 * Pure: the components hand in the bridge's status, the clock and a way to
 * read a command; nothing here touches the DOM. None of it runs on the local
 * dashboard, whose page has no `ralph-remote` flag (`isRemote` in `api.ts`).
 */
import { schemaMismatch, type BridgeStatusView, type RelayAccepted, type RelayedCommandView } from "../contracts";

/** What a local-only affordance says on the remote page. */
export const LOCAL_ONLY = "Local dashboard only";

/** What the page says while a relayed command waits for the machine. */
export const RELAY_QUEUED = "Sent to the machine, waiting for it to apply";

/** A snapshot older than this is labelled stale. */
export const STALE_AFTER_MS = 60_000;

/** How often a queued command is read back. */
export const RELAY_POLL_MS = 1_000;

/**
 * How long past a command's expiry the page keeps asking. A row the bridge
 * claimed and then lost stays claimed, so the poll needs an end.
 */
const RELAY_GRACE_MS = 120_000;

export type BannerTone = "good" | "info" | "warn" | "bad";

export interface BannerLine {
  tone: BannerTone;
  text: string;
}

/**
 * The banner's lines, most important first. Offline says everything: the rest
 * describes a machine that is not there. Live, the first line is the
 * machine's state and any further line is a caveat on the controls.
 *
 * `snapshotAt` is the dashboard snapshot's push time, for the idle line.
 */
export function bridgeBanner(
  view: BridgeStatusView,
  { nowMs, snapshotAt, time }: { nowMs: number; snapshotAt: Date | null; time: (at: Date) => string },
): BannerLine[] {
  if (!view.live) {
    const since = view.lastSeenAt === null ? ": it has never connected" : ` since ${time(new Date(view.lastSeenAt))}`;
    return [{ tone: "bad", text: `Machine offline${since}. Everything below is the last known state.` }];
  }
  const lines: BannerLine[] = [];
  if (view.local === "dashboard-down") {
    lines.push({ tone: "bad", text: "Machine up, local dashboard down" });
  } else if (view.local === "redactor-degraded") {
    lines.push({ tone: "warn", text: "Machine up, but its redactor is failing, so nothing new is relayed" });
  } else if (view.snapshots === "hot") {
    const seconds = view.lastSeenAt === null ? 0 : Math.max(0, Math.round((nowMs - Date.parse(view.lastSeenAt)) / 1000));
    lines.push({ tone: "good", text: `Live, machine seen ${seconds} s ago` });
  } else {
    const asOf = snapshotAt === null ? "." : `; showing its state as of ${time(snapshotAt)}.`;
    lines.push({ tone: "info", text: `Connected. Refreshing from the machine${asOf}` });
  }

  const { bridge, app } = view.schema;
  const mismatch = schemaMismatch(bridge, app);
  if (mismatch !== null) lines.push({ tone: "warn", text: mismatch.charAt(0).toUpperCase() + mismatch.slice(1) });
  if (view.wake === "poll-only") lines.push({ tone: "warn", text: "Commands may take up to 30 s" });
  // Disabled for a reason none of the lines above gives: the kill switch.
  if (view.controls === "disabled" && view.local === "ok" && mismatch === null) {
    lines.push({ tone: "warn", text: `Controls off: ${view.why ?? "remote control is disabled"}` });
  }
  return lines;
}

/** The machine's status as the page holds it; `status` null with `error` set means `/api/bridge` itself failed. */
export interface BridgeRead {
  status: BridgeStatusView | null;
  error: string | null;
  /** The dashboard snapshot's push time. */
  snapshotAt: Date | null;
}

export function bridgeLines({ status, error, snapshotAt }: BridgeRead, clock: { nowMs: number; time: (at: Date) => string }): BannerLine[] {
  if (status !== null) return bridgeBanner(status, { ...clock, snapshotAt });
  if (error !== null) return [{ tone: "bad", text: `The machine's status could not be read: ${error}` }];
  return [{ tone: "info", text: "Checking whether the machine is there…" }];
}

/** The lines a phone's strip still says: the dot on the project's mark says the rest. */
export const alarmLines = (lines: readonly BannerLine[]): BannerLine[] => lines.filter(({ tone }) => tone === "bad" || tone === "warn");

/** What the dot on a phone's project mark shows and is called, and what the foot of its sheet says. */
export interface Connection {
  /** Null until the machine's status has been read. */
  tone: "good" | "warn" | "bad" | null;
  /** The dot in words, for the name of the button it sits on. */
  name: string;
  words: string;
}

export function connectionOf(read: BridgeRead, clock: { nowMs: number; time: (at: Date) => string }): Connection {
  const from = read.snapshotAt === null ? "" : ` What you see is from ${clock.time(read.snapshotAt)}.`;
  if (read.status === null && read.error === null) return { tone: null, name: "checking the connection", words: `Checking the connection…${from}` };
  const alarms = alarmLines(bridgeLines(read, clock));
  if (alarms.length === 0) return { tone: "good", name: "connected", words: `Connected.${from}` };
  const tone = alarms.some((line) => line.tone === "bad") ? "bad" : "warn";
  return {
    tone,
    name: read.status?.live === false ? "offline" : tone === "bad" ? "connection problem" : "connected, with a warning",
    words: `${alarms.map(({ text }) => (text.endsWith(".") ? text : `${text}.`)).join(" ")}${from}`,
  };
}

/** The strip's words on a page with nothing read to date. */
export const SESSION_ENDED = "Your session has ended.";

/**
 * What the strip says in place of the machine's status once the session has
 * ended (#860). `readAt` is the page's last good read of the dashboard, null
 * when there was none. A machine that was already offline by then had sent
 * nothing since it was last seen, so that is how old the page is.
 */
export function sessionEndedText({ readAt, bridge, time }: { readAt: Date | null; bridge: BridgeStatusView | null; time: (at: Date) => string }): string {
  if (readAt === null) return SESSION_ENDED;
  const seenAt = bridge !== null && !bridge.live && bridge.lastSeenAt !== null ? new Date(bridge.lastSeenAt) : null;
  return `${SESSION_ENDED} What you see is from ${time(seenAt !== null && seenAt < readAt ? seenAt : readAt)}.`;
}

/**
 * Whether the relayed commands (the loop controls and Mark read among them) are
 * off, and the tooltip saying why. Locally never; remotely until the bridge is
 * known to allow them.
 */
export function controlLock(remote: boolean, view: BridgeStatusView | null): { disabled: boolean; why: string | null } {
  if (!remote) return { disabled: false, why: null };
  if (view === null) return { disabled: true, why: "Checking whether the machine is there…" };
  if (view.controls === "enabled") return { disabled: false, why: null };
  return { disabled: true, why: view.why ?? "Controls are disabled" };
}

/** The push time a remote snapshot response carries; null locally. */
export function snapshotAtOf(headers: Headers): Date | null {
  const value = headers.get("x-ralph-snapshot-at");
  if (value === null) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The function's name for it is in `remote/handler.ts`, which the page does not import. */
const SNAPSHOT_PROBLEM_HEADER = "x-ralph-snapshot-problem";

/** Why the machine can no longer read what this response answers with its last body (#622); null when it can, and locally. */
export function snapshotProblemOf(headers: Headers): string | null {
  return headers.get(SNAPSHOT_PROBLEM_HEADER);
}

/**
 * What "Updated" names: the snapshot's push time when the response said one,
 * else the fetch time. Only a snapshot can be stale; a local read is current.
 */
export function snapshotStamp(fetchedAt: Date, snapshotAt: Date | null, nowMs: number): { at: Date; stale: boolean } {
  if (snapshotAt === null) return { at: fetchedAt, stale: false };
  return { at: snapshotAt, stale: nowMs - snapshotAt.getTime() > STALE_AFTER_MS };
}

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const TERMINAL = new Set<RelayedCommandView["state"]>(["done", "refused", "expired", "failed"]);

/**
 * A finished command as the response the local route would have given: its
 * own status and body when the machine answered, else an error body with the
 * reason, in the `{ error, message }` shape every caller already renders.
 */
export function relayAnswer(view: RelayedCommandView): Response {
  if (view.httpStatus !== null && view.result !== null && view.result !== undefined) return json(view.result, view.httpStatus);
  const error = view.state === "expired" ? "Expired" : view.state === "refused" ? "Refused" : "Failed";
  return json({ error, message: view.why ?? `the command ended ${view.state} without an answer` }, 503);
}

export interface RelayOptions {
  /** `GET /api/commands/:id`, scoped to the page's project. */
  read: (id: string) => Promise<Response>;
  /** Called once when the answer is a relay, before the first read. */
  onQueued?: (relay: RelayAccepted["relay"]) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const isRelay = (body: unknown): body is RelayAccepted => {
  const relay = (body as { relay?: unknown } | null)?.relay as { id?: unknown; expiresAt?: unknown } | undefined;
  return typeof relay === "object" && relay !== null && typeof relay.id === "string" && typeof relay.expiresAt === "string";
};

/**
 * A command POST's answer, settled. The remote function answers `202 { relay }`
 * when the machine has not finished within its wait; this polls the command
 * every second until it ends and answers what it ended with, so a caller
 * treats the result exactly as a local answer. Any other response, including
 * every local one, comes back untouched.
 */
export async function settleRelay(response: Response, options: RelayOptions): Promise<Response> {
  if (response.status !== 202) return response;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (!isRelay(body)) return response;
  const { read, onQueued, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now } = options;
  onQueued?.(body.relay);
  const deadline = Date.parse(body.relay.expiresAt) + RELAY_GRACE_MS;
  while (now() < deadline) {
    await sleep(RELAY_POLL_MS);
    let answer: Response;
    try {
      answer = await read(body.relay.id);
    } catch {
      continue;
    }
    // The command is gone or was never this project's: nothing more will come.
    if (answer.status === 404) return answer;
    if (!answer.ok) continue;
    const view = (await answer.json().catch(() => null)) as RelayedCommandView | null;
    if (view !== null && TERMINAL.has(view.state)) return relayAnswer(view);
  }
  return json(
    { error: "NoAnswer", message: "the machine has not answered yet; the loop's History shows the outcome once it does" },
    504,
  );
}
