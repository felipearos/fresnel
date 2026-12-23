#!/usr/bin/env bun
/**
 * The CLI of the push devices (#869), for the dashboard and for an operator.
 *
 *   bun push/push.ts view
 *   bun push/push.ts register        < {"endpoint":…,"keys":{"p256dh":…,"auth":…},"name":…,"origin":…}
 *   bun push/push.ts rename <id>     < {"name":…}
 *   bun push/push.ts choose <id>     < {"kinds":{"pr-merged":true},"projects":["acme-shop"]}
 *   bun push/push.ts remove <id>
 *   bun push/push.ts test
 *
 * `choose` changes only what it names: a kind on or off, and the projects the
 * device hears of, where null is all of them, new ones included.
 *
 * Every answer is one line of JSON on stdout, a refusal too:
 * `{"ok":false,"message":…}`. A device comes on stdin, never argv: argv is
 * readable by every local user through `ps`. No answer holds an endpoint, a
 * device's key or the host's private key. Exit codes: 0 ok · 1 refused · 64
 * usage. `test` exits 0 when a device failed: its row says so.
 */
import { readFileSync } from "node:fs";

import { hostProjects } from "./choices";
import { ALERT_KINDS } from "./kinds";
import { type PushMessage, type SendDeps, sendToDevices } from "./send";
import {
  DEVICE_ID,
  type Device,
  type Env,
  PushError,
  alertsState,
  chooseAlerts,
  lastResult,
  listDevices,
  registerDevice,
  removeDevice,
  renameDevice,
  vapidKeys,
} from "./store";

const USAGE = "usage: bun push/push.ts <view | register | rename <id> | choose <id> | remove <id> | test>";

export interface PushRun {
  code: number;
  stdout: string;
}

export interface PushDeps extends SendDeps {
  /** Read only by the verbs that take one. */
  stdin: () => string;
}

const answer = (value: Record<string, unknown>, code = 0): PushRun => ({ code, stdout: `${JSON.stringify(value)}\n` });
const refused = (message: string, code = 1): PushRun => answer({ ok: false, message }, code);

/** What to tell of an error: ours are safe to show, and the system's name a path at most. */
export function reason(error: unknown): string {
  if (error instanceof PushError) return error.message;
  const { code, path } = (error ?? {}) as NodeJS.ErrnoException;
  return code === undefined ? "the command failed unexpectedly" : `the device store failed: ${code}${path === undefined ? "" : ` on ${path}`}`;
}

function view(env: Env): Record<string, unknown> {
  // The devices are shown even when the keys are broken: removing one still works.
  let publicKey: string | null = null;
  let keyProblem: string | null = null;
  try {
    publicKey = vapidKeys(env).publicKey;
  } catch (error) {
    keyProblem = reason(error);
  }
  const { devices, malformed } = listDevices(env);
  const projects = hostProjects(env);
  return {
    publicKey,
    keyProblem,
    alerts: alertsState(env),
    kinds: Object.entries(ALERT_KINDS).map(([id, { name, on }]) => ({ id, name, on })),
    // Null when the host's list cannot be read: a device can then only be set to all of them.
    projects,
    devices: devices.map(({ id, name, origin, addedAt, updatedAt, choices }) => ({
      id,
      name,
      origin,
      addedAt,
      updatedAt,
      last: lastResult(id, env),
      // A project that has left the host is not shown, and a list with only such ones is empty.
      choices: { kinds: choices.kinds, projects: choices.projects?.filter((project) => projects?.includes(project) ?? true) ?? null },
    })),
    malformed,
  };
}

/** The shape an alert has (Declarative Web Push), so that a test proves the same path. */
const testMessage = (device: Device): PushMessage => ({
  payload: JSON.stringify({
    web_push: 8030,
    notification: { title: "Fresnel test", body: "Alerts reach this device.", navigate: `${device.origin}/`, tag: "fresnel-test" },
  }),
  ttlSeconds: 300,
  urgency: "high",
});

function parseStdin(text: string): Record<string, unknown> {
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    // Said below. The parser's own message quotes the input, which holds the keys.
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PushError("stdin is not a JSON object");
  return value as Record<string, unknown>;
}

/** The CLI's whole behaviour, without the process. */
export async function runPush(argv: string[], deps: PushDeps): Promise<PushRun> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const [verb, id, ...rest] = argv;
  const named = verb === "rename" || verb === "choose" || verb === "remove";
  if (rest.length > 0 || named !== (id !== undefined)) return refused(USAGE, 64);
  // Not quoted back: an endpoint pasted here by mistake would be printed.
  if (named && !DEVICE_ID.test(id!)) return refused("that is not a device id (16 hex digits, as `view` gives them)", 64);
  try {
    switch (verb) {
      case "view":
        return answer(view(env));
      case "register":
        return answer({ ok: true, ...(await registerDevice(parseStdin(deps.stdin()), env, now())) });
      case "rename": {
        const renamed = await renameDevice(id!, parseStdin(deps.stdin()).name, env, now());
        return renamed ? answer({ ok: true, id }) : refused(`there is no device ${id}`);
      }
      case "choose": {
        const choices = await chooseAlerts(id!, parseStdin(deps.stdin()), env, now());
        return choices === null ? refused(`there is no device ${id}`) : answer({ ok: true, id, choices });
      }
      case "remove":
        return answer({ ok: true, id, ...(await removeDevice(id!, env)) });
      case "test":
        return answer({ ok: true, ...(await sendToDevices(testMessage, deps)) });
      default:
        return refused(USAGE, 64);
    }
  } catch (error) {
    return refused(reason(error));
  }
}

if (import.meta.main) {
  const run = await runPush(process.argv.slice(2), { stdin: () => readFileSync(0, "utf8") });
  process.stdout.write(run.stdout);
  process.exitCode = run.code;
}
