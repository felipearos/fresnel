#!/usr/bin/env bun
/**
 * The web push plugin: a loop's alerts on the operator's own phones and
 * desktops (#870), the devices registered on this host (`push/store.ts`).
 *
 * Run by the plugin host (`plugins/plugins.ts`) as `plugin.ts <hook>` with the
 * payload on stdin, and answers with one JSON line. Only `notify` does
 * anything: an alert becomes one encrypted push to every device that wants its
 * kind and project (`push/choices.ts`). `on-event` and `inbox` answer ok and do
 * nothing. It is on the host's plugin list while there is a device.
 *
 * The alert's body is never sent: it may hold a log or a command's output,
 * and a push lands on a lock screen. The subject, the kind and where to look
 * are enough. A `why` never holds an endpoint or a key: it lands in logs and
 * on the dashboard.
 *
 * `plugin.ts status` prints the plugin's own panel line, for `status.sh`.
 */
import { readFileSync } from "node:fs";
import { projectRoot } from "../../loop/paths";
import { isAlertKind, registeredProject, wants } from "../../push/choices";
import { ALERT_KINDS } from "../../push/kinds";
import { reason } from "../../push/push";
import { type PushMessage, SEND_BUDGET_MS, type SendDeps, sendToDevices } from "../../push/send";
import { type Device, type Env, lastResult, listDevices } from "../../push/store";
import { ticketRef } from "../slack/plugin";

interface Answer {
  ok: boolean;
  why?: string;
  /** Why nobody was sent it, though nothing failed. */
  unsent?: string;
}

const SUBJECT_LIMIT = 120;
/** How many failed devices a reason names; the rest are counted. */
const NAMED_FAILURES = 3;
const MIN_BUDGET_MS = 1_000;

/** A whole escape sequence: a window title or link (OSC), a colour or cursor move (CSI), or a two-character one. */
// oxlint-disable-next-line no-control-regex -- the escape character is what it looks for
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[@-Z\\^_]/g;
/** The joiner inside an emoji such as a family is part of it; anywhere else it is one more invisible character. */
const STRAY_JOINER = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D|\u200D(?!\p{Extended_Pictographic})/gu;

/** `text` on one line, with nothing a screen would not show or would reorder the rest by. */
export function plainLine(text: string): string {
  return text
    .replace(ANSI, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/(?!\u200D)[\p{Cf}\p{Cs}]/gu, "")
    .replace(STRAY_JOINER, "")
    .replace(/ +/g, " ")
    .trim();
}

function fitSubject(text: string): string {
  const chars = Array.from(plainLine(text));
  return chars.length <= SUBJECT_LIMIT ? chars.join("") : `${chars.slice(0, SUBJECT_LIMIT - 1).join("")}…`;
}

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

/**
 * The PR an alert is about: a body that is nothing but its link (`pr-opened`),
 * else the one its subject names. `alertPull` in `dashboard/ui/feed-model.ts`
 * is the same rule, written again because the dashboard may not import this:
 * change both, and the cases both suites run (`test-support/alert-pulls.ts`).
 */
export function pullRequest(subject: string, body: string): number | null {
  return positive(/^https:\/\/\S+\/pull\/(\d+)$/.exec(body.trim())?.[1]) ?? positive(/\bPR #(\d+)\b/.exec(subject)?.[1]);
}

/** The push for one alert, whose tap opens the dashboard at the address the device was registered from. */
function messageFor(root: string, project: string, kind: keyof typeof ALERT_KINDS, alert: Record<string, unknown>, env: Env): (device: Device) => PushMessage {
  const loop = env.RALPH_LOOP_NAME?.trim() || null;
  const subject = String(alert.subject ?? "");
  const pr = pullRequest(subject, String(alert.body ?? ""));
  const ticket = positive(alert.ticket);
  const about = pr !== null ? `PR #${pr}` : ticket !== null ? ticketRef(root, ticket) : null;
  const query = pr !== null ? `?pull=${pr}` : ticket !== null ? `?ticket=${ticket}` : "";
  const path = `/p/${encodeURIComponent(project)}/${loop === null ? "notifications" : `loops/${encodeURIComponent(loop)}${query}`}`;
  const notification = {
    title: loop === null ? project : `${project} · ${loop}`,
    body: `${fitSubject(subject)}\n${ALERT_KINDS[kind].name}${about === null ? "" : ` · ${about}`}`.trim(),
    // A repeat replaces the one on the screen. A pull request with no ticket is
    // named, or two that wait at once would replace each other.
    tag: [project, kind, ticket ?? (pr !== null ? `pull-${pr}` : loop)].filter((part) => part !== null).join("/"),
  };
  const high = alert.priority === "high";
  return (device) => ({
    payload: JSON.stringify({ web_push: 8030, notification: { ...notification, navigate: `${device.origin}${path}` } }),
    ttlSeconds: (high ? 24 : 4) * 3600,
    urgency: high ? "high" : "normal",
  });
}

/**
 * What is left of the send's budget `upMs` after the process started. The
 * plugin host counts Bun's start too, which on a busy host takes seconds. In
 * whole tenths of a second, because a reason quotes it.
 */
export const budgetLeft = (upMs: number): number => Math.max(MIN_BUDGET_MS, Math.floor((SEND_BUDGET_MS - upMs) / 100) * 100);

const unusable = (count: number): string => `${count} device file${count === 1 ? "" : "s"} cannot be used`;

/** Never throws: whatever goes wrong is the answer's reason. */
export async function notify(root: string, alert: Record<string, unknown>, deps: SendDeps = {}): Promise<Answer> {
  const env = deps.env ?? process.env;
  try {
    const kind = String(alert.kind ?? "");
    if (!isAlertKind(kind)) return { ok: false, why: `there is no alert kind '${fitSubject(kind)}' in push/kinds.ts` };
    const project = registeredProject(root, env);
    const message = messageFor(root, project, kind, alert, env);
    const asked = (device: Device): PushMessage | null => (wants(device.choices, kind, project) ? message(device) : null);
    const { sent, skipped } = await sendToDevices(asked, { budgetMs: budgetLeft(process.uptime() * 1000), ...deps, env });
    if (sent.some(({ outcome }) => outcome === "delivered")) return { ok: true };
    // What a broken file chose is unknown, so it counts as the default.
    const broken = ALERT_KINDS[kind].on ? skipped.length : 0;
    if (sent.length + broken === 0) return { ok: true, unsent: "no device asked for it" };
    const reasons = sent.slice(0, NAMED_FAILURES).map(({ name, why }) => `${name}: ${why}`);
    if (sent.length > NAMED_FAILURES) reasons.push(`${sent.length - NAMED_FAILURES} more devices failed`);
    if (broken > 0) reasons.push(unusable(broken));
    return { ok: false, why: reasons.join("; ") };
  } catch (error) {
    return { ok: false, why: reason(error) };
  }
}

/** The `status` hook's line: how many devices, and the last send that failed. */
export function statusLine(env: Env = process.env): string {
  try {
    const { devices, malformed } = listDevices(env);
    const parts = [devices.length === 0 ? "no devices" : `${devices.length} device${devices.length === 1 ? "" : "s"}`];
    const failed = devices
      .flatMap(({ id, name }) => {
        const last = lastResult(id, env);
        return last === null || last.ok ? [] : [{ name, ...last }];
      })
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (failed !== undefined) parts.push(`last failure at ${failed.at} on ${failed.name}: ${failed.why ?? "no reason recorded"}`);
    if (malformed.length > 0) parts.push(unusable(malformed.length));
    return plainLine(`webpush: ${parts.join("; ")}`);
  } catch (error) {
    return `webpush: ${reason(error)}`;
  }
}

async function main(): Promise<string> {
  const hook = process.argv[2];
  if (hook === "status") return statusLine();
  const answer = async (): Promise<Answer> => {
    const input = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
    if (hook === "on-event" || hook === "inbox") return { ok: true };
    if (hook !== "notify") return { ok: false, why: `unknown hook '${String(hook)}'` };
    return notify(process.env.RALPH_STATE_ROOT ?? projectRoot(), (input.alert ?? {}) as Record<string, unknown>);
  };
  return JSON.stringify(await answer().catch((error: unknown): Answer => ({ ok: false, why: reason(error) })));
}

if (import.meta.main) {
  // Ended by hand once the line is out: a socket to a push service that never
  // answered would keep the process, and the loop waiting on it, alive.
  process.stdout.write(`${await main()}\n`, () => process.exit(0));
}
