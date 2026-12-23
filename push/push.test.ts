// @vitest-environment node
/**
 * The push devices (#869), driven through the CLI against a fake push service:
 * what a device receives is decrypted here with its own keys, by RFC 8291 and
 * not by the library that encrypted it. The endpoint and the keys are looked
 * for in everything the CLI prints.
 */
import { spawn } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { hostPluginsPath, offer, readHostPlugins } from "../plugins/plugins";
import type { Fetch } from "../reporter/types";
import { type Browser, browser, fetchPreload, pushService } from "../test-support/push-service";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { runPush } from "./push";
import { SEND_BUDGET_MS, VAPID_CONTACT, sendToDevices } from "./send";
import { MAX_DEVICES, endpointProblem, pushDir } from "./store";

subprocessSuite("bun push/push.ts");

const ROOT = dirname(__dirname);
const CLI = join(__dirname, "push.ts");

type Env = { XDG_CONFIG_HOME: string };
const scratchEnv = (): Env => ({ XDG_CONFIG_HOME: scratchDir("push-") });

const run = async (env: Env, argv: string[], stdin: unknown = "", deps: { fetcher?: Fetch; budgetMs?: number } = {}) => {
  const { code, stdout } = await runPush(argv, { env, stdin: () => (typeof stdin === "string" ? stdin : JSON.stringify(stdin)), ...deps });
  return { code, stdout, json: JSON.parse(stdout) };
};

const register = async (env: Env, device: Browser, change: Record<string, unknown> = {}) => run(env, ["register"], { ...device.input, ...change });

/** The CLI as the dashboard runs it. */
function cli(env: Env, argv: string[], stdin = "", bunArgs: string[] = [], extra: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("bun", [...bunArgs, CLI, ...argv], { cwd: ROOT, env: { ...process.env, ...env, ...extra } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

const modeOf = (path: string): string => (statSync(path).mode & 0o777).toString(8);
const deviceFile = (env: Env, id: string): string => join(pushDir(env), "devices", `${id}.json`);

function expectNoSecret(text: string, env: Env, ...devices: Browser[]): void {
  const { privateKey } = JSON.parse(readFileSync(join(pushDir(env), "vapid.json"), "utf8"));
  for (const secret of [privateKey, "planted-endpoint-secret", ...devices.flatMap(({ endpoint, keys }) => [endpoint, keys.p256dh, keys.auth])]) {
    expect(text).not.toContain(secret);
  }
}

describe("a device", () => {
  it("is registered from the CLI in private files, and shown with no secret", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    const registered = await cli(env, ["register"], JSON.stringify(phone.input));
    expect(registered.code, registered.stderr).toBe(0);
    expect(JSON.parse(registered.stdout)).toEqual({ ok: true, id: phone.id, created: true, alerts: { on: true, why: null } });

    const viewed = await cli(env, ["view"]);
    const view = JSON.parse(viewed.stdout);
    expect(Buffer.from(view.publicKey, "base64url")).toHaveLength(65);
    expect(view).toMatchObject({
      keyProblem: null,
      alerts: { on: true, why: null },
      devices: [{ id: phone.id, name: "phone", origin: "https://fresnel.example", last: null }],
      malformed: [],
    });
    expectNoSecret(registered.stdout + registered.stderr + viewed.stdout + viewed.stderr, env, phone);

    const dir = pushDir(env);
    expect([dir, join(dir, "devices")].map(modeOf)).toEqual(["700", "700"]);
    expect([join(dir, "vapid.json"), deviceFile(env, phone.id)].map(modeOf)).toEqual(["600", "600"]);
    expect(readdirSync(dir).sort()).toEqual(["devices", "vapid.json"]);
  });

  it("is updated when its endpoint is registered again, and keeps the day it was added", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const [before] = (await run(env, ["view"])).json.devices;
    const again = await register(env, phone, { name: "new name", origin: "http://localhost:8791" });
    expect(again.json).toMatchObject({ created: false, id: phone.id });
    const { devices } = (await run(env, ["view"])).json;
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ name: "new name", origin: "http://localhost:8791", addedAt: before.addedAt });
  });

  it("is renamed and removed by its id", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    expect((await run(env, ["rename", phone.id], { name: " kitchen tablet " })).json).toEqual({ ok: true, id: phone.id });
    expect((await run(env, ["view"])).json.devices[0].name).toBe("kitchen tablet");
    expect((await run(env, ["remove", phone.id])).json).toMatchObject({ ok: true, removed: true });
    expect((await run(env, ["remove", phone.id])).json).toMatchObject({ ok: true, removed: false });
    expect((await run(env, ["rename", phone.id], { name: "x" })).code).toBe(1);
    expect((await run(env, ["view"])).json.devices).toEqual([]);
  });

  it.each([
    ["another host", "https://push.example.com/send/x"],
    ["a look-alike host", "https://fcm.googleapis.com.example.com/send/x"],
    ["a suffix with no dot", "https://evilpush.apple.com/x"],
    ["the bare suffix", "https://push.apple.com/x"],
    ["plain http", "http://fcm.googleapis.com/fcm/send/x"],
    ["an IPv4 address", "https://127.0.0.1/fcm/send/x"],
    ["an IPv6 address", "https://[::1]/fcm/send/x"],
    ["another port", "https://fcm.googleapis.com:8443/fcm/send/x"],
    ["a user in the address", "https://fcm.googleapis.com@example.com/x"],
    ["a login on a known host", "https://user:pass@fcm.googleapis.com/x"],
    ["no path", "https://fcm.googleapis.com/"],
    ["a space around it", " https://fcm.googleapis.com/fcm/send/x"],
    ["no URL", "planted"],
    ["no string", 7],
  ])("is refused on %s, without quoting it", async (_what, endpoint) => {
    const env = scratchEnv();
    const refused = await register(env, browser("phone"), { endpoint });
    expect(refused.code).toBe(1);
    expect(refused.json).toEqual({ ok: false, message: expect.stringContaining("endpoint") });
    expect(refused.stdout).not.toContain(String(endpoint));
    expect(existsSync(join(pushDir(env), "devices"))).toBe(false);
    expect(readHostPlugins(env).names).toEqual([]);
  });

  it.each([
    "https://fcm.googleapis.com/fcm/send/abc:DEF",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGuQ",
    "https://db5p.notify.windows.com/w/?token=BQYA%2b",
  ])("is accepted on %s", (endpoint) => {
    expect(endpointProblem(endpoint)).toBeNull();
  });

  it.each([
    ["an origin on plain http", { origin: "http://fresnel.example" }, "origin"],
    ["an origin with a path", { origin: "https://fresnel.example/p" }, "origin"],
    ["no name", { name: "  " }, "name"],
    ["a name with a line break", { name: "a\nb" }, "name"],
    ["a name that is an address", { name: "https://fcm.googleapis.com/x" }, "name"],
    ["a name that is an address with no scheme", { name: "fcm.googleapis.com/fcm/send/x" }, "name"],
    ["no keys", { keys: undefined }, "keys.p256dh"],
    ["a key off the curve", { keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: "AAAAAAAAAAAAAAAAAAAAAA" } }, "keys.p256dh"],
  ])("is refused with %s", async (_what, change, named) => {
    const refused = await register(scratchEnv(), browser("phone"), change);
    expect(refused.code).toBe(1);
    expect(refused.json.message).toContain(named);
  });

  it("is refused past the limit, but one that is known is still updated", async () => {
    const env = scratchEnv();
    const devices = Array.from({ length: MAX_DEVICES }, (_, index) => browser(`d${index}`));
    for (const device of devices) expect((await register(env, device)).code).toBe(0);
    expect((await register(env, browser("late"))).json.message).toContain(String(MAX_DEVICES));
    expect((await register(env, devices[0]!)).code).toBe(0);
  });

  it("does not echo a broken stdin, nor an endpoint given as an id", async () => {
    const env = scratchEnv();
    const broken = await run(env, ["register"], `{"endpoint":"planted-endpoint-secret`);
    const misplaced = await run(env, ["remove", "https://fcm.googleapis.com/planted-endpoint-secret"]);
    expect([broken.code, misplaced.code]).toEqual([1, 64]);
    expect(broken.stdout + misplaced.stdout).not.toContain("planted");
    expect((await run(env, ["send"])).code).toBe(64);
    expect((await run(env, ["remove"])).code).toBe(64);
  });
});

describe("a device's choices", () => {
  /** A host with these projects, as the dashboard registers them. */
  const setProjects = (env: Env, ...ids: string[]): void => {
    mkdirSync(join(env.XDG_CONFIG_HOME, "ralph"), { recursive: true });
    writeFileSync(join(env.XDG_CONFIG_HOME, "ralph", "projects.json"), JSON.stringify(ids.map((id) => ({ id, path: `/work/${id}`, addedAt: "2026-12-01T00:00:00.000Z", source: "local" }))));
  };
  const everything = { kinds: {}, projects: null };
  const chosen = async (env: Env): Promise<unknown> => (await run(env, ["view"])).json.devices[0].choices;
  const setup = async (...projects: string[]) => {
    const env = scratchEnv();
    if (projects.length > 0) setProjects(env, ...projects);
    const phone = browser("phone");
    await register(env, phone);
    return { env, phone };
  };

  it("start as every default, and are listed with the kinds and the host's projects", async () => {
    const { env } = await setup("acme-shop", "acme-blog");
    const { json } = await run(env, ["view"]);
    expect(json.devices[0].choices).toEqual(everything);
    expect(json.projects).toEqual(["acme-shop", "acme-blog"]);
    expect(json.kinds).toContainEqual({ id: "ticket-blocked", name: "Ticket blocked", on: true });
    expect(json.kinds).toContainEqual({ id: "pr-merged", name: "PR merged", on: false });
  });

  it("change only what is named, keep only what differs, and outlive a rename and a new registration", async () => {
    const { env, phone } = await setup("acme-shop", "acme-blog");
    const first = await cli(env, ["choose", phone.id], JSON.stringify({ kinds: { "ticket-blocked": false, "gate-failure": true, "pr-merged": true } }));
    const kinds = { "ticket-blocked": false, "pr-merged": true };
    expect(JSON.parse(first.stdout)).toEqual({ ok: true, id: phone.id, choices: { kinds, projects: null } });
    await run(env, ["choose", phone.id], { projects: ["acme-blog"] });
    await run(env, ["rename", phone.id], { name: "Pocket" });
    await register(env, phone);
    expect(await chosen(env)).toEqual({ kinds, projects: ["acme-blog"] });
    expect(JSON.parse(readFileSync(deviceFile(env, phone.id), "utf8")).choices).toEqual({ kinds, projects: ["acme-blog"] });
    expect(modeOf(deviceFile(env, phone.id))).toBe("600");

    await run(env, ["choose", phone.id], { kinds: { "ticket-blocked": true, "pr-merged": false }, projects: null });
    expect(await chosen(env)).toEqual(everything);
  });

  it.each([
    ["an unknown kind", { kinds: { "planted-kind": true } }, "names a kind of alert that does not exist"],
    ["a name every object has", { kinds: { toString: true } }, "names a kind of alert that does not exist"],
    ["a kind that is neither on nor off", { kinds: { "pr-merged": "yes" } }, "true or false"],
    ["an unknown project", { projects: ["acme-shop", "planted-project"] }, "names a project this host does not have"],
    ["no project at all", { projects: [] }, "at least one project"],
    ["nothing", {}, "needs 'kinds' or 'projects'"],
    ["another field", { projects: null, planted: 1 }, "takes only"],
  ])("refuse %s, quote nothing and change nothing", async (_what, change, message) => {
    const { env, phone } = await setup("acme-shop");
    const { code, stdout, json } = await run(env, ["choose", phone.id], change);
    expect({ code, ok: json.ok }).toEqual({ code: 1, ok: false });
    expect(json.message).toContain(message);
    expect(stdout).not.toContain("planted");
    expect(await chosen(env)).toEqual(everything);
  });

  it("are refused for a device that is not there, and for a project when the host's list cannot be read", async () => {
    const { env, phone } = await setup();
    expect((await run(env, ["choose", "0".repeat(16)], { projects: null })).json.message).toContain("there is no device");
    expect((await run(env, ["choose", phone.id], { projects: ["acme-shop"] })).json.message).toContain("cannot be read");
    expect((await run(env, ["choose", phone.id], { kinds: { "pr-merged": true } })).code).toBe(0);
    expect((await run(env, ["view"])).json.projects).toBeNull();
  });

  it("are the default where the file cannot be understood, and leave out a kind or project that is gone", async () => {
    const { env, phone } = await setup("acme-shop");
    const file = JSON.parse(readFileSync(deviceFile(env, phone.id), "utf8"));
    const store = (choices: unknown): void => writeFileSync(deviceFile(env, phone.id), JSON.stringify({ ...file, choices }));
    for (const broken of [undefined, null, 7, [], { kinds: 1, projects: "acme-shop" }, { kinds: { "pr-merged": "yes" }, projects: [3, ""] }]) {
      store(broken);
      expect(await chosen(env), JSON.stringify(broken)).toEqual(everything);
    }
    store({ kinds: { "no-such-kind": true, "pr-merged": true }, projects: ["gone", "acme-shop"] });
    expect(await chosen(env)).toEqual({ kinds: { "pr-merged": true }, projects: ["acme-shop"] });
    // Not widened to all: the operator had limited it.
    store({ projects: ["gone"] });
    expect(await chosen(env)).toEqual({ kinds: {}, projects: [] });
  });

  it("do not hold back a test", async () => {
    const { env, phone } = await setup("acme-shop");
    const kinds = Object.fromEntries((await run(env, ["view"])).json.kinds.map(({ id }: { id: string }) => [id, false]));
    await run(env, ["choose", phone.id], { kinds });
    const { fetcher } = await pushService();
    expect((await run(env, ["test"], "", { fetcher })).json.sent).toMatchObject([{ id: phone.id, outcome: "delivered" }]);
  });
});

describe("several processes at once", () => {
  it("end with one key pair, all devices and no leftovers", async () => {
    const env = scratchEnv();
    const devices = [browser("a"), browser("b"), browser("c")];
    const runs = await Promise.all([
      cli(env, ["view"]),
      cli(env, ["view"]),
      cli(env, ["view"]),
      ...devices.map((device) => cli(env, ["register"], JSON.stringify(device.input))),
    ]);
    expect(runs.map(({ code }) => code)).toEqual(runs.map(() => 0));
    const { publicKey, devices: listed } = (await run(env, ["view"])).json;
    for (const { stdout } of runs.slice(0, 3)) expect(JSON.parse(stdout).publicKey).toBe(publicKey);
    expect(listed.map(({ id }: { id: string }) => id).sort()).toEqual(devices.map(({ id }) => id).sort());
    expect(readdirSync(pushDir(env)).sort()).toEqual(["devices", "vapid.json"]);
  });

  it("leave valid files when two sends overlap", async () => {
    const env = scratchEnv();
    const devices = [browser("a"), browser("b")];
    for (const device of devices) await register(env, device);
    const service = await pushService({ b: 500 });
    await Promise.all(Array.from({ length: 4 }, () => run(env, ["test"], "", service)));
    expect(service.received).toHaveLength(8);
    const view = (await run(env, ["view"])).json;
    expect(view.malformed).toEqual([]);
    expect(view.devices.map(({ last }: { last: { ok: boolean } }) => last.ok).sort()).toEqual([false, true]);
    const results = join(pushDir(env), "results");
    expect([results, ...readdirSync(results).map((file) => join(results, file))].map(modeOf)).toEqual(["700", "600", "600"]);
    expect(readdirSync(results).sort()).toEqual(devices.map(({ id }) => `${id}.json`).sort());
  });

  it("are not held by a lock whose holder died", async () => {
    const env = scratchEnv();
    mkdirSync(pushDir(env), { recursive: true });
    const lock = join(pushDir(env), "lock");
    writeFileSync(lock, "gone");
    utimesSync(lock, new Date(0), new Date(0));
    expect((await register(env, browser("phone"))).code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("the signing keys", () => {
  it.each([
    ["broken", "{", 0o600],
    ["not a pair", '{"publicKey":"AA","privateKey":"AA"}', 0o600],
    ["readable by others", "{}", 0o644],
  ])("are reported and kept when the file is %s, and the devices are still shown", async (_what, content, mode) => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const path = join(pushDir(env), "vapid.json");
    writeFileSync(path, content);
    chmodSync(path, mode);
    const view = (await run(env, ["view"])).json;
    expect(view).toMatchObject({ publicKey: null, keyProblem: expect.stringContaining("signing keys"), devices: [{ id: phone.id }] });
    expect(readFileSync(path, "utf8")).toBe(content);
    expect((await run(env, ["test"])).json).toEqual({ ok: false, message: view.keyProblem });
  });
});

describe("missing signing keys", () => {
  it("are reported and not made again while a device is tied to the old ones", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const path = join(pushDir(env), "vapid.json");
    rmSync(path);
    expect((await run(env, ["view"])).json).toMatchObject({ publicKey: null, keyProblem: expect.stringContaining("missing") });
    expect((await run(env, ["test"])).code).toBe(1);
    expect((await register(env, browser("other"))).code).toBe(1);
    expect(existsSync(path)).toBe(false);
    await run(env, ["remove", phone.id]);
    expect((await register(env, phone)).code).toBe(0);
  });
});

describe("a send", () => {
  it("reaches the device from the CLI, encrypted for it and signed by the host", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const service = await pushService();
    // Bun runs the real thing: its crypto and its fetch, with only the host swapped.
    const tested = await cli(env, ["test"], "", ["--preload", fetchPreload()], { FAKE_PUSH: service.origin });
    expect(tested.code, tested.stderr).toBe(0);
    expect(JSON.parse(tested.stdout)).toEqual({ ok: true, sent: [{ id: phone.id, name: "phone", outcome: "delivered", why: null }], skipped: [] });
    expectNoSecret(tested.stdout + tested.stderr, env, phone);

    const [push] = service.received;
    expect(JSON.parse(phone.decrypt(push!.body))).toEqual({
      web_push: 8030,
      notification: { title: "Fresnel test", body: "Alerts reach this device.", navigate: "https://fresnel.example/", tag: "fresnel-test" },
    });
    expect(push!.headers).toMatchObject({ ttl: "300", urgency: "high", "content-encoding": "aes128gcm" });

    const { publicKey, devices } = (await run(env, ["view"])).json;
    expect(devices[0].last).toMatchObject({ ok: true, why: null });
    const [, jwt, key] = /^vapid t=([^,]+), ?k=(.+)$/.exec(push!.headers.authorization!)!;
    expect(key).toBe(publicKey);
    const [head, claims, signature] = jwt!.split(".");
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toMatchObject({ aud: "https://fcm.googleapis.com", sub: VAPID_CONTACT });
    const point = Buffer.from(publicKey, "base64url");
    const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  it("removes a device the service no longer knows, and keeps the others with a reason", async () => {
    const env = scratchEnv();
    const answers = { e404: 404, e410: 410, e429: 429, e500: 500, e302: 302 };
    const devices = [...Object.keys(answers), "fine"].map((label) => browser(label));
    for (const device of devices) await register(env, device);
    const service = await pushService(answers);
    const tested = await run(env, ["test"], "", service);
    const outcomes = Object.fromEntries(tested.json.sent.map(({ name, outcome }: { name: string; outcome: string }) => [name, outcome]));
    expect(outcomes).toEqual({ e404: "gone", e410: "gone", e429: "failed", e500: "failed", e302: "failed", fine: "delivered" });

    const view = await run(env, ["view"]);
    const last = Object.fromEntries(view.json.devices.map((device: { name: string; last: { why: string | null } }) => [device.name, device.last.why]));
    expect(last).toEqual({
      e429: "the push service answered 429",
      e500: "the push service answered 500",
      e302: "the push service answered with a redirect (302), which is not followed",
      fine: null,
    });
    // One request per device: no retry, and nobody went to `/redirected`.
    expect(service.received).toHaveLength(devices.length);
    expect(service.received.map(({ url }) => url)).not.toContain("/redirected");
    expectNoSecret(tested.stdout + view.stdout, env, ...devices);
    expect(existsSync(deviceFile(env, devices[0]!.id))).toBe(false);
  });

  it("keeps a device whose service refuses the connection, by the error's code alone", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    const refused = await run(env, ["test"], "", { fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}/`, init) });
    expect(refused.json.sent[0]).toMatchObject({ outcome: "failed", why: "the push service could not be reached (ECONNREFUSED)" });

    const quoting = await run(env, ["test"], "", { fetcher: (url) => Promise.reject(new Error(`cannot reach ${url}`)) });
    expect(quoting.json.sent[0].why).toBe("the push service could not be reached");
    expect((await run(env, ["view"])).json.devices[0].last.why).toBe("the push service could not be reached");
  });

  it("ends at its budget when a service never answers, and the others still get theirs", async () => {
    const env = scratchEnv();
    for (const label of ["silent", "fine"]) await register(env, browser(label));
    let signal: AbortSignal | null | undefined;
    // Ignores its signal, so only the budget can end the send.
    const fetcher: Fetch = (url, init) => {
      if (!url.includes("silent")) return Promise.resolve(new Response(null, { status: 201 }));
      signal = init.signal;
      return new Promise(() => {});
    };
    const { sent } = (await run(env, ["test"], "", { fetcher, budgetMs: 200 })).json;
    const byName = Object.fromEntries(sent.map((row: { name: string }) => [row.name, row]));
    expect(byName.fine.outcome).toBe("delivered");
    expect(byName.silent).toMatchObject({ outcome: "failed", why: "the push service did not answer within 0.2 s" });
    expect(signal?.aborted).toBe(true);
    expect((await run(env, ["view"])).json.devices).toHaveLength(2);
    // Under the 10 s at which the plugin host calls an answer slow.
    expect(SEND_BUDGET_MS).toBeLessThan(10_000);
  });

  it("ends at its budget when a gone device cannot be removed, and removes it the next time", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const lock = join(pushDir(env), "lock");
    writeFileSync(lock, "another command");
    const fetcher: Fetch = () => Promise.resolve(new Response(null, { status: 410 }));
    const held = (await run(env, ["test"], "", { fetcher, budgetMs: 100 })).json.sent[0];
    expect(held).toMatchObject({ outcome: "gone", why: expect.stringContaining("could not be removed yet") });
    expect(readFileSync(lock, "utf8")).toBe("another command");
    rmSync(lock);
    await run(env, ["test"], "", { fetcher });
    expect((await run(env, ["view"])).json.devices).toEqual([]);
  });

  it("leaves no result for a device removed while it was being sent to", async () => {
    const env = scratchEnv();
    const phone = browser("phone");
    await register(env, phone);
    const fetcher: Fetch = async () => {
      await run(env, ["remove", phone.id]);
      return new Response(null, { status: 201 });
    };
    expect((await run(env, ["test"], "", { fetcher })).json.sent[0].outcome).toBe("delivered");
    expect(existsSync(join(pushDir(env), "results"))).toBe(false);
  });

  it("skips a malformed device, names it in the view, and lets it be removed", async () => {
    const env = scratchEnv();
    const fine = browser("fine");
    const moved = browser("moved", "https://push.example.com/planted-endpoint-secret");
    await register(env, fine);
    const files: Record<string, string> = {
      "00000000000000aa": "{ planted-endpoint-secret",
      "00000000000000bb": JSON.stringify({ ...browser("other").input, addedAt: new Date(), updatedAt: new Date() }),
      // Its id is right, so only the check of the host keeps the send away from it.
      [moved.id]: JSON.stringify({ ...moved.input, addedAt: new Date(), updatedAt: new Date() }),
    };
    for (const [id, content] of Object.entries(files)) writeFileSync(deviceFile(env, id), content, { mode: 0o600 });
    const loose = browser("loose");
    await register(env, loose);
    chmodSync(deviceFile(env, loose.id), 0o644);
    writeFileSync(join(pushDir(env), "devices", "notes.txt"), "not a device");

    const broken = [...Object.keys(files), loose.id].sort();
    const view = await run(env, ["view"]);
    expect(view.json.devices.map(({ id }: { id: string }) => id)).toEqual([fine.id]);
    expect(view.json.malformed.map(({ id }: { id: string }) => id)).toEqual(broken);
    expect(view.stdout).not.toContain("planted");

    const requested: string[] = [];
    const fetcher: Fetch = (url) => {
      requested.push(url);
      return Promise.resolve(new Response(null, { status: 201 }));
    };
    const { sent, skipped } = await sendToDevices(() => ({ payload: "x", ttlSeconds: 1, urgency: "normal" }), { env, fetcher });
    expect(requested).toEqual([fine.endpoint]);
    expect(sent.map(({ outcome }) => outcome)).toEqual(["delivered"]);
    expect(skipped.map(({ id }) => id)).toEqual(broken);

    for (const id of broken) expect((await run(env, ["remove", id])).json.removed).toBe(true);
    expect((await run(env, ["view"])).json.malformed).toEqual([]);
  });
});

describe("the host's plugin list", () => {
  it("has webpush while there is a device, and the host carries on without the plugin", async () => {
    const env = scratchEnv();
    const [a, b] = [browser("a"), browser("b")];
    mkdirSync(dirname(hostPluginsPath(env)), { recursive: true });
    writeFileSync(hostPluginsPath(env), JSON.stringify({ version: 1, plugins: ["pager"] }));
    await register(env, a);
    await register(env, b);
    expect(readHostPlugins(env).names).toEqual(["pager", "webpush"]);

    const root = scratchDir("push-project-");
    const none = { ...env, RALPH_PLUGINS_DIR: scratchDir("push-no-plugins-") };
    expect(offer(root, "notify", {}, { env: none })).toContainEqual(expect.objectContaining({ plugin: "webpush", ran: false, ok: false }));

    await run(env, ["remove", a.id]);
    expect(readHostPlugins(env).names).toEqual(["pager", "webpush"]);
    // The last one goes by itself, and takes the plugin with it.
    await run(env, ["test"], "", await pushService({ b: 410 }));
    expect(readHostPlugins(env).names).toEqual(["pager"]);
  });

  it("costs the switch and not the device when it is broken", async () => {
    const env = scratchEnv();
    mkdirSync(dirname(hostPluginsPath(env)), { recursive: true });
    writeFileSync(hostPluginsPath(env), "{");
    const phone = browser("phone");
    const registered = await register(env, phone);
    expect(registered.json).toMatchObject({ ok: true, alerts: { on: false, why: expect.stringContaining("malformed") } });
    const view = (await run(env, ["view"])).json;
    expect(view.devices).toHaveLength(1);
    expect(view.alerts).toMatchObject({ on: false, why: expect.stringContaining("malformed") });
    expect((await run(env, ["remove", phone.id])).json).toMatchObject({ removed: true, alerts: { on: false } });
    expect(readFileSync(hostPluginsPath(env), "utf8")).toBe("{");
  });

  it("is reported as it is after an operator took the plugin off", async () => {
    const env = scratchEnv();
    const [a, b] = [browser("a"), browser("b")];
    for (const device of [a, b]) await register(env, device);
    writeFileSync(hostPluginsPath(env), JSON.stringify({ version: 1, plugins: [] }));
    expect((await run(env, ["remove", a.id])).json.alerts).toEqual({ on: false, why: null });
    expect((await run(env, ["view"])).json.alerts).toEqual({ on: false, why: null });
    expect((await register(env, b)).json.alerts).toEqual({ on: true, why: null });
  });
});
