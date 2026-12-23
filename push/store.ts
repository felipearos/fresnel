/**
 * The push devices of this host (#869): the phones and desktops the operator
 * gets alerts on, and the key pair the host signs its pushes with.
 *
 *   $XDG_CONFIG_HOME/ralph/push/   (else ~/.config/ralph/push/, mode 0700)
 *     vapid.json                   the signing keys, made when first needed
 *     devices/<id>.json            one device: its endpoint, keys, name, origin, dates and choices
 *     results/<id>.json            what happened on its last send
 *     lock                         held for the few ms a device is changed
 *
 * A device belongs to the host and not to a project: it is one person's phone,
 * and it hears of every project unless it chose some. One file each, so the loops can send at the
 * same time with no lock; the result is a file apart, so a sender never
 * rewrites a device.
 *
 * An endpoint and its keys are secrets: whoever holds them can reach the
 * phone. So every file is 0600 and a looser one is refused, as in
 * `connectors/store.ts`, and nothing here puts one in a message: a device is
 * named by its id, the start of its endpoint's SHA-256.
 */
import { createECDH, createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { generateVAPIDKeys } from "web-push";

import { readHostPlugins, setHostPlugin } from "../plugins/plugins";
import { type Choices, changed, hostProjects, parseChange, storedChoices } from "./choices";

export type Env = Record<string, string | undefined>;

/** The notify plugin that sends to these devices (#870). On for the host while there is a device. */
export const PUSH_PLUGIN = "webpush";
export const MAX_DEVICES = 20;
const MAX_ENDPOINT_LENGTH = 4096;
const MAX_NAME_LENGTH = 60;

/** A refusal whose message is safe to show: it never quotes an endpoint or a key. */
export class PushError extends Error {}

export interface DeviceInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  name: string;
  /** Which address of the dashboard it was registered from, and so opens. */
  origin: string;
}

export interface Device extends DeviceInput {
  id: string;
  addedAt: string;
  updatedAt: string;
  choices: Choices;
}

export interface SendResult {
  at: string;
  ok: boolean;
  /** Why it failed, in words that never quote the endpoint. Null when it did not. */
  why: string | null;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/* --------------------------------------------------------------------------
 * Files.
 * ----------------------------------------------------------------------- */

export const pushDir = (env: Env = process.env): string =>
  join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "ralph", "push");

const vapidPath = (env: Env): string => join(pushDir(env), "vapid.json");
const devicesDir = (env: Env): string => join(pushDir(env), "devices");
const devicePath = (id: string, env: Env): string => join(devicesDir(env), `${id}.json`);
const resultPath = (id: string, env: Env): string => join(pushDir(env), "results", `${id}.json`);

export const DEVICE_ID = /^[0-9a-f]{16}$/;

/** The page computes the same from its own subscription, so it knows its own row. */
export const deviceId = (endpoint: string): string => createHash("sha256").update(endpoint).digest("hex").slice(0, 16);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

type Reading = { kind: "ok"; value: Record<string, unknown> } | { kind: "missing" } | { kind: "invalid"; why: string };

function readPrivate(path: string): Reading {
  let text: string;
  try {
    const stat = statSync(path);
    // Asked before reading: opening a FIFO blocks until somebody writes to it.
    if (!stat.isFile()) return { kind: "invalid", why: "is not a regular file" };
    const mode = stat.mode & 0o777;
    if ((mode & 0o077) !== 0) return { kind: "invalid", why: `has mode ${mode.toString(8)}, which lets other users read it; run chmod 600 on it` };
    text = readFileSync(path, "utf8");
  } catch (error) {
    return errno(error) === "ENOENT" ? { kind: "missing" } : { kind: "invalid", why: `cannot be read (${errno(error) ?? "unknown error"})` };
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? { kind: "ok", value } : { kind: "invalid", why: "is not a JSON object" };
  } catch {
    // Not the parser's message: it quotes the text it choked on.
    return { kind: "invalid", why: "is not valid JSON" };
  }
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The mode above is only for a folder it makes; one already there may be looser.
  chmodSync(dir, 0o700);
}

/**
 * Whole or not at all, and 0600 from the first byte. `exclusive` links the
 * file into place instead of renaming over it, so the first writer wins and
 * the others get EEXIST.
 */
function writePrivate(path: string, value: unknown, exclusive = false): void {
  // The temporary name is unique per write, not per process: two sends of one
  // process can record a result for the same device at once.
  const partial = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(partial, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    if (exclusive) linkSync(partial, path);
    else renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
}

const LOCK_STALE_MS = 10_000;
/** Longer than the stale limit, so a dead holder's lock is broken before a command gives up. */
const LOCK_WAIT_MS = 12_000;

/**
 * Clear a lock left by a process that died holding it. Moved, not deleted, and
 * then looked at: another waiter may have cleared it and taken its own lock
 * since this one was judged stale, and that one is put back.
 */
function takeOverStale(lock: string, mine: string): boolean {
  const moved = `${lock}.${mine}`;
  try {
    const holder = readFileSync(lock, "utf8");
    if (Date.now() - statSync(lock).mtimeMs <= LOCK_STALE_MS) return false;
    renameSync(lock, moved);
    const cleared = readFileSync(moved, "utf8") === holder;
    if (!cleared) linkSync(moved, lock);
    return cleared;
  } catch {
    // Released, or cleared by another waiter: wait for the next turn.
    return false;
  } finally {
    rmSync(moved, { force: true });
  }
}

/**
 * Run `body` while no other process changes a device. Adding, renaming and
 * removing each read before they write, and the last removal also takes the
 * plugin off the host's list. `body` is synchronous and takes milliseconds.
 */
async function withLock<T>(env: Env, waitMs: number, body: () => T): Promise<T> {
  ensureDir(pushDir(env));
  const lock = join(pushDir(env), "lock");
  const mine = randomUUID();
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, mine, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if (errno(error) !== "EEXIST") throw error;
    }
    if (takeOverStale(lock, mine)) continue;
    if (Date.now() >= deadline) throw new PushError("the device list is locked by another command; try again");
    await sleep(20);
  }
  try {
    return body();
  } finally {
    try {
      if (readFileSync(lock, "utf8") === mine) rmSync(lock);
    } catch {
      // Taken over as stale: it is another process's now.
    }
  }
}

/* --------------------------------------------------------------------------
 * What is accepted.
 * ----------------------------------------------------------------------- */

const PUSH_HOSTS = /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)+(?:push\.services\.mozilla|push\.apple|notify\.windows)\.com)$/;

/**
 * Why an endpoint is refused, or null. The host sends to the push services of
 * Google, Mozilla, Apple and Microsoft and to nothing else, so a registered
 * address cannot make it call one of somebody's choosing.
 */
export function endpointProblem(endpoint: unknown): string | null {
  if (typeof endpoint !== "string" || endpoint === "") return "the endpoint must be a non-empty string";
  if (endpoint.length > MAX_ENDPOINT_LENGTH) return "the endpoint is too long";
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "the endpoint is not a URL";
  }
  if (url.protocol !== "https:") return "the endpoint must be https";
  if (!PUSH_HOSTS.test(url.hostname) || url.port !== "") return "the endpoint is not on a known push service (Google, Mozilla, Apple or Microsoft)";
  // A browser gives the address in its normal form. Anything else would be
  // hashed as one string here and requested as another.
  if (url.href !== endpoint || url.username !== "" || url.password !== "" || url.hash !== "" || url.pathname === "/") {
    return "the endpoint is not a push address as a browser gives it";
  }
  return null;
}

function originProblem(origin: unknown): string | null {
  if (typeof origin !== "string") return "the origin must be a string";
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return "the origin is not a URL";
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return "the origin must be https, or http on this machine";
  return url.origin === origin ? null : "the origin must be only a scheme, a host and a port";
}

function nameProblem(name: unknown): string | null {
  if (typeof name !== "string" || name.trim() === "") return "the name must be a non-empty string";
  if ([...name.trim()].length > MAX_NAME_LENGTH) return `the name must be at most ${MAX_NAME_LENGTH} characters`;
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) return "the name must not contain control characters";
  // A name is shown everywhere, so an address pasted into it would be too.
  return /https?:\/\/|\.com\//i.test(name) ? "the name must not contain an address" : null;
}

/** Bytes of a base64 or base64url string, or null. */
function decoded(value: unknown): Buffer | null {
  return typeof value === "string" && /^[A-Za-z0-9+/_-]+={0,2}$/.test(value) ? Buffer.from(value, "base64url") : null;
}

/** Whether the bytes are a public key on the push curve, by using them as one. */
function isCurvePoint(point: Buffer): boolean {
  try {
    const own = createECDH("prime256v1");
    own.generateKeys();
    own.computeSecret(point);
    return point.length === 65;
  } catch {
    return false;
  }
}

/** A device out of untrusted input, its texts normalized; throws a PushError that says what is wrong. */
export function parseDevice(value: unknown): DeviceInput {
  if (!isRecord(value)) throw new PushError("a device must be a JSON object");
  const problem = endpointProblem(value.endpoint) ?? originProblem(value.origin) ?? nameProblem(value.name);
  if (problem !== null) throw new PushError(problem);
  const keys = isRecord(value.keys) ? value.keys : {};
  const p256dh = decoded(keys.p256dh);
  const auth = decoded(keys.auth);
  if (p256dh === null || !isCurvePoint(p256dh)) throw new PushError("keys.p256dh is not a device's public key");
  if (auth === null || auth.length !== 16) throw new PushError("keys.auth is not a device's 16-byte secret");
  const name = (value.name as string).trim();
  const encoded = { p256dh: p256dh.toString("base64url"), auth: auth.toString("base64url") };
  if (name.includes(encoded.p256dh) || name.includes(encoded.auth)) throw new PushError("the name must not contain a key");
  return { endpoint: value.endpoint as string, keys: encoded, name, origin: value.origin as string };
}

/* --------------------------------------------------------------------------
 * The signing keys.
 * ----------------------------------------------------------------------- */

function parseVapid(value: Record<string, unknown>): VapidKeys | null {
  const { publicKey, privateKey } = value;
  if (typeof publicKey !== "string" || typeof privateKey !== "string") return null;
  try {
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(Buffer.from(privateKey, "base64url"));
    return pair.getPublicKey().toString("base64url") === publicKey ? { publicKey, privateKey } : null;
  } catch {
    return null;
  }
}

/**
 * The host's key pair, made the first time it is needed. Every device is bound
 * to the key it was registered with, so a new pair would silence them all: a
 * broken file, or a missing one while there are devices, is an error.
 */
export function vapidKeys(env: Env = process.env): VapidKeys {
  const path = vapidPath(env);
  // Asked before the keys are read: a device is only written after them, so
  // one seen here means the keys were there first.
  const bound = deviceIds(env).length > 0;
  const read = (): VapidKeys | null => {
    const file = readPrivate(path);
    if (file.kind === "missing") return null;
    const keys = file.kind === "ok" ? parseVapid(file.value) : null;
    if (keys === null) throw new PushError(`the signing keys ${path} ${file.kind === "invalid" ? file.why : "are not a key pair"}`);
    return keys;
  };
  const existing = read();
  if (existing !== null) return existing;
  if (bound) throw new PushError(`the signing keys ${path} are missing, and the devices are tied to them; remove the devices and register them again`);
  ensureDir(dirname(path));
  try {
    writePrivate(path, generateVAPIDKeys(), true);
  } catch (error) {
    // Another process made the pair first: that one is the host's.
    if (errno(error) !== "EEXIST") throw error;
  }
  const made = read();
  if (made === null) throw new PushError(`the signing keys ${path} were removed while they were being made`);
  return made;
}

/* --------------------------------------------------------------------------
 * The devices.
 * ----------------------------------------------------------------------- */

export interface DeviceList {
  /** Oldest first. */
  devices: Device[];
  /** Files that hold no usable device. Skipped, and named so that they can be removed. */
  malformed: { id: string; why: string }[];
}

const isDate = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

function readDevice(id: string, env: Env): Device | { why: string } | null {
  const file = readPrivate(devicePath(id, env));
  if (file.kind === "missing") return null;
  if (file.kind === "invalid") return { why: `its file ${file.why}` };
  try {
    const input = parseDevice(file.value);
    if (deviceId(input.endpoint) !== id) return { why: "its file holds another device's endpoint" };
    const { addedAt, updatedAt } = file.value;
    if (!isDate(addedAt) || !isDate(updatedAt)) return { why: "its file has no valid dates" };
    return { ...input, id, addedAt, updatedAt, choices: storedChoices(file.value.choices) };
  } catch (error) {
    if (error instanceof PushError) return { why: error.message };
    throw error;
  }
}

/** The ids that have a file, whether or not it can be used. */
function deviceIds(env: Env): string[] {
  let files: string[];
  try {
    files = readdirSync(devicesDir(env));
  } catch (error) {
    if (errno(error) === "ENOENT") return [];
    throw error;
  }
  return files
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .filter((id) => DEVICE_ID.test(id))
    .sort();
}

export function listDevices(env: Env = process.env): DeviceList {
  const list: DeviceList = { devices: [], malformed: [] };
  for (const id of deviceIds(env)) {
    const device = readDevice(id, env);
    // Null: removed since the folder was listed.
    if (device === null) continue;
    if ("why" in device) list.malformed.push({ id, why: device.why });
    else list.devices.push(device);
  }
  list.devices.sort((a, b) => Date.parse(a.addedAt) - Date.parse(b.addedAt));
  return list;
}

/** Whether the host's plugin list offers its alerts to the devices. */
export interface AlertsState {
  on: boolean;
  /** Why the list could not be read or changed, or null. */
  why: string | null;
}

export function alertsState(env: Env = process.env): AlertsState {
  const { names, status, why } = readHostPlugins(env);
  return { on: names.includes(PUSH_PLUGIN), why: status === "malformed" || status === "unreadable" ? why : null };
}

/** Switch the plugin, and say how it then is. A broken list costs the switch, never the device. */
function switchAlerts(on: boolean, env: Env): AlertsState {
  try {
    setHostPlugin(PUSH_PLUGIN, on, env);
    return alertsState(env);
  } catch (error) {
    return { on: alertsState(env).on, why: error instanceof Error ? error.message : "the host's plugin list could not be changed" };
  }
}

/**
 * Add a device, or update the one with this endpoint. Either turns the alerts
 * on: the operator asked for them, and a switch that failed before is repaired.
 * What a known device had chosen stays.
 */
export async function registerDevice(
  value: unknown,
  env: Env = process.env,
  now = new Date(),
): Promise<{ id: string; created: boolean; alerts: AlertsState }> {
  const input = parseDevice(value);
  const id = deviceId(input.endpoint);
  // Before the device is written: see `vapidKeys`.
  vapidKeys(env);
  return withLock(env, LOCK_WAIT_MS, () => {
    const ids = deviceIds(env);
    const created = !ids.includes(id);
    if (created && ids.length >= MAX_DEVICES) throw new PushError(`there are already ${MAX_DEVICES} devices; remove one first`);
    const known = created ? null : readDevice(id, env);
    const at = now.toISOString();
    const kept = known !== null && "addedAt" in known ? { addedAt: known.addedAt, choices: known.choices } : { addedAt: at };
    ensureDir(devicesDir(env));
    // What an earlier registration of this address left is not this one's.
    if (created) rmSync(resultPath(id, env), { force: true });
    writePrivate(devicePath(id, env), { ...input, ...kept, updatedAt: at });
    return { id, created, alerts: switchAlerts(true, env) };
  });
}

/** False when there is no such device. */
export function renameDevice(id: string, name: unknown, env: Env = process.env, now = new Date()): Promise<boolean> {
  return withLock(env, LOCK_WAIT_MS, () => {
    const device = readDevice(id, env);
    if (device === null) return false;
    if ("why" in device) throw new PushError(`device ${id} cannot be renamed: ${device.why}`);
    const input = parseDevice({ ...device, name });
    writePrivate(devicePath(id, env), { ...input, addedAt: device.addedAt, choices: device.choices, updatedAt: now.toISOString() });
    return true;
  });
}

/** Change which alerts a device gets. Null when there is no such device. */
export async function chooseAlerts(id: string, value: unknown, env: Env = process.env, now = new Date()): Promise<Choices | null> {
  const change = parseChange(value, hostProjects(env));
  if ("problem" in change) throw new PushError(change.problem);
  return withLock(env, LOCK_WAIT_MS, () => {
    const device = readDevice(id, env);
    if (device === null) return null;
    if ("why" in device) throw new PushError(`device ${id} cannot be changed: ${device.why}`);
    const { id: _id, ...file } = device;
    const choices = changed(device.choices, change);
    writePrivate(devicePath(id, env), { ...file, choices, updatedAt: now.toISOString() });
    return choices;
  });
}

/** Remove a device, a malformed one too. A sender passes what is left of its budget as `waitMs`. */
export function removeDevice(id: string, env: Env = process.env, waitMs = LOCK_WAIT_MS): Promise<{ removed: boolean; alerts: AlertsState }> {
  return withLock(env, waitMs, () => {
    const removed = deviceIds(env).includes(id);
    rmSync(devicePath(id, env), { force: true });
    rmSync(resultPath(id, env), { force: true });
    return { removed, alerts: deviceIds(env).length === 0 ? switchAlerts(false, env) : alertsState(env) };
  });
}

/* --------------------------------------------------------------------------
 * The last send.
 * ----------------------------------------------------------------------- */

export function recordResult(id: string, result: SendResult, env: Env = process.env): void {
  // Removed while it was being sent to: a note would outlive it.
  if (!existsSync(devicePath(id, env))) return;
  const path = resultPath(id, env);
  ensureDir(dirname(path));
  writePrivate(path, result);
}

/** Null when nothing was sent yet, and when what was recorded cannot be read: it is only a note. */
export function lastResult(id: string, env: Env = process.env): SendResult | null {
  const file = readPrivate(resultPath(id, env));
  if (file.kind !== "ok") return null;
  const { at, ok, why } = file.value;
  if (!isDate(at) || typeof ok !== "boolean" || (why !== null && typeof why !== "string")) return null;
  return { at, ok, why };
}
