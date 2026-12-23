// @vitest-environment node
/**
 * The push devices from the page's side (#871): the body parser against the
 * CLI's own rule, the adapter over the real `push/push.ts`, and the two routes
 * over a fake executor, for what they say when the CLI does not answer.
 */
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { PROJECT_ID } from "../loop/project-id";
import { changed, storedChoices } from "../push/choices";
import { ALERT_KINDS } from "../push/kinds";
import { deviceId, endpointProblem } from "../push/store";
import { subprocessSuite } from "../test-support/test-timeouts";

import { isPushEndpoint, parsePushDevice, PUSH_PROJECT_SHAPE } from "./command-requests";
import type { PushDeviceResult, PushView } from "./contracts";
import { createProcessExecutor, type ExecResult, type Invocation } from "./executor";
import { createPushAdapter } from "./push-adapter";
import { PUSH_KINDS, patchPushChoices, type PushChoicesPatch } from "./push-kinds";
import { createHandler } from "./server";
import { deviceId as pageDeviceId } from "./ui/push-model";

subprocessSuite("runs push/push.ts");

const HARNESS = resolve(import.meta.dirname, "..");
const ORIGIN = "https://dashboard.example.test";
const DEVICE = "0123456789abcdef";

it("the page names a device as the host does, so it knows its own row", async () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/an-address";
  expect(await pageDeviceId(endpoint)).toBe(deviceId(endpoint));
});

describe("the copies the page keeps of the host's rules", () => {
  it("the alert kinds, in the same order, and a project id's shape", () => {
    expect(PUSH_KINDS).toEqual(Object.entries(ALERT_KINDS).map(([id, { name, on }]) => ({ id, name, on })));
    expect(PUSH_PROJECT_SHAPE.source).toBe(PROJECT_ID.source);
  });

  it("what a patch leaves a device with", () => {
    const patches: PushChoicesPatch[] = [
      { kinds: { "pr-merged": true, "ci-incident": false } },
      { projects: ["acme-shop", "acme-blog", "acme-shop"] },
      // Back to its default, which is then not kept; the other one stays.
      { kinds: { "pr-merged": false } },
      { kinds: { "gate-failure": true, "rate-limit": true }, projects: null },
      { kinds: {} },
    ];
    let page = patchPushChoices({ kinds: {}, projects: null }, {});
    let host = storedChoices(undefined);
    for (const patch of patches) {
      page = patchPushChoices(page, patch);
      // The host drops a repeated project as it reads the request, before it applies it.
      host = changed(host, { ...patch, ...(patch.projects && { projects: [...new Set(patch.projects)] }) });
      expect([patch, page]).toEqual([patch, host]);
    }
    expect(page).toEqual({ kinds: { "ci-incident": false, "rate-limit": true }, projects: null });
  });
});

/** What a browser gives, with every secret of it a string a test can look for. */
function registration() {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const secret = `marker-${randomBytes(12).toString("hex")}`;
  const keys = { p256dh: own.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  return {
    body: { action: "register", endpoint: `https://fcm.googleapis.com/fcm/send/${secret}`, keys, name: "Phone", origin: ORIGIN },
    secrets: [secret, keys.p256dh, keys.auth],
  };
}

function configHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "ralph-push-adapter-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const ask = (handler: (request: Request) => Promise<Response>, path: string, body?: unknown): Promise<Response> =>
  handler(
    new Request(`http://127.0.0.1${path}`, {
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
    }),
  );

const refusalOf = (body: unknown): { status: number; message: string } => {
  try {
    parsePushDevice(body);
  } catch (error) {
    return error as { status: number; message: string };
  }
  throw new Error("the body was accepted");
};

describe("parsePushDevice", () => {
  it("takes each action, without the relay's own stamps", () => {
    const { body } = registration();
    const stamps = { id: "0b7e4a3c-0000-4000-8000-000000000000", via: "remote" };
    for (const request of [
      body,
      { action: "rename", device: DEVICE, name: "Old phone" },
      { action: "choose", device: DEVICE, kinds: { "pr-merged": true } },
      { action: "choose", device: DEVICE, projects: null },
      // Well-formed; whether there is such a kind or project is the CLI's to say.
      { action: "choose", device: DEVICE, kinds: { "no-such-kind": false }, projects: ["acme.shop_2"] },
      { action: "remove", device: DEVICE },
      { action: "test" },
    ]) {
      expect(parsePushDevice({ ...request, ...stamps })).toEqual(request);
    }
  });

  it("judges an endpoint's host as the CLI does", () => {
    const path = "/send/abc";
    for (const host of [
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "web.push.apple.com",
      "wns2-by3p.notify.windows.com",
      "push.apple.com",
      "fcm.googleapis.com.example.test",
      "evilfcm.googleapis.com",
      "example.test",
      "127.0.0.1",
      "fcm.googleapis.com:8443",
      "user:pass@fcm.googleapis.com",
    ]) {
      const endpoint = `https://${host}${path}`;
      expect([endpoint, isPushEndpoint(endpoint)]).toEqual([endpoint, endpointProblem(endpoint) === null]);
    }
    expect(isPushEndpoint(`http://fcm.googleapis.com${path}`)).toBe(false);
    expect(isPushEndpoint("not a url")).toBe(false);
  });

  it("refuses everything else with a 400 that quotes no value", () => {
    const { body } = registration();
    const planted = "planted-marker";
    for (const bad of [
      { ...body, endpoint: `https://example.test/${planted}` },
      { ...body, endpoint: `http://fcm.googleapis.com/${planted}` },
      { ...body, keys: planted },
      { ...body, keys: { ...body.keys, [planted]: "x" } },
      { ...body, keys: { p256dh: planted } },
      { ...body, name: "" },
      { ...body, name: `${planted}\u0000` },
      { ...body, name: `${planted}\ud800` },
      { ...body, keys: { ...body.keys, auth: `${planted}\u0000` } },
      { ...body, origin: 7 },
      { ...body, [planted]: planted },
      { action: planted },
      { action: "rename", device: planted, name: "x" },
      { action: "rename", device: DEVICE },
      { action: "choose", device: DEVICE },
      { action: "choose", device: planted, projects: null },
      { action: "choose", device: DEVICE, kinds: [planted] },
      { action: "choose", device: DEVICE, kinds: null },
      { action: "choose", device: DEVICE, kinds: { "pr-merged": planted } },
      { action: "choose", device: DEVICE, kinds: { [`${planted}/`]: true } },
      { action: "choose", device: DEVICE, kinds: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`${"a".repeat(1 + (i % 60))}${i < 60 ? "" : "-b"}`, true])) },
      { action: "choose", device: DEVICE, projects: [] },
      { action: "choose", device: DEVICE, projects: planted },
      { action: "choose", device: DEVICE, projects: [`../${planted}`] },
      { action: "choose", device: DEVICE, projects: [7] },
      { action: "choose", device: DEVICE, projects: Array.from({ length: 201 }, () => "acme-shop") },
      { action: "choose", device: DEVICE, projects: null, [planted]: planted },
      { action: "remove", device: "../devices" },
      { action: "remove", device: DEVICE, name: planted },
      { action: "test", device: planted },
      [planted],
      null,
    ]) {
      const refusal = refusalOf(bad);
      expect([bad, refusal.status]).toEqual([bad, 400]);
      expect(refusal.message).not.toContain(planted);
    }
  });
});

describe("the push routes over the real CLI", () => {
  it("register, rename and remove a device, answering no address and no key, with the project list unreadable", async () => {
    const seen: Invocation[] = [];
    const real = createProcessExecutor();
    const push = createPushAdapter({
      cliDir: HARNESS,
      bunPath: "bun",
      env: { XDG_CONFIG_HOME: configHome() },
      exec: (invocation) => {
        seen.push(invocation);
        return real(invocation);
      },
    });
    const handler = createHandler({
      projects: () => {
        throw new Error("projects.json is malformed");
      },
      shell: "<html></html>",
      push,
    });
    const answers: string[] = [];
    const said = async <T>(path: string, body?: unknown): Promise<T> => {
      const response = await ask(handler, path, body);
      const text = await response.text();
      answers.push(text);
      expect([text, response.status]).toEqual([text, 200]);
      return JSON.parse(text) as T;
    };

    const { body, secrets } = registration();
    const added = await said<Extract<PushDeviceResult, { action: "register" }>>("/api/push/devices", body);
    expect(added).toEqual({ action: "register", device: expect.stringMatching(/^[0-9a-f]{16}$/), created: true, alerts: { on: true, why: null } });
    expect(await said("/api/push/devices", { action: "rename", device: added.device, name: "Old phone" })).toEqual({ action: "rename", device: added.device });
    const view = await said<PushView>("/api/push");
    expect(view).toEqual({
      publicKey: expect.stringMatching(/^[\w-]{87}$/),
      keyProblem: null,
      alerts: { on: true, why: null },
      kinds: PUSH_KINDS,
      projects: null,
      devices: [
        { id: added.device, name: "Old phone", origin: ORIGIN, addedAt: expect.any(String), updatedAt: expect.any(String), last: null, choices: { kinds: {}, projects: null } },
      ],
      malformed: [],
    });
    expect(await said("/api/push/devices", { action: "remove", device: added.device })).toEqual({
      action: "remove",
      device: added.device,
      removed: true,
      alerts: { on: false, why: null },
    });

    // The CLI's own refusal, in its words.
    const gone = await ask(handler, "/api/push/devices", { action: "rename", device: added.device, name: "Ghost" });
    expect([gone.status, await gone.json()]).toEqual([409, { error: "PushRefused", message: `there is no device ${added.device}` }]);

    for (const secret of secrets) {
      expect(answers.join("\n")).not.toContain(secret);
      // Never in argv, which every local user can read.
      expect(seen.flatMap(({ args }) => args).join("\n")).not.toContain(secret);
    }
  });

  it("change what a device is sent, and refuse a kind or a project the host does not have", async () => {
    const home = configHome();
    mkdirSync(join(home, "ralph"));
    writeFileSync(join(home, "ralph", "projects.json"), JSON.stringify([{ id: "acme-shop" }, { id: "acme-blog" }]));
    const real = createProcessExecutor();
    const argv: string[] = [];
    const push = createPushAdapter({
      cliDir: HARNESS,
      bunPath: "bun",
      env: { XDG_CONFIG_HOME: home },
      exec: (invocation) => {
        argv.push(invocation.args.slice(1).join(" "));
        return real(invocation);
      },
    });
    const handler = createHandler({ projects: () => [], shell: "<html></html>", push });
    const act = async (body: unknown): Promise<[number, unknown]> => {
      const response = await ask(handler, "/api/push/devices", body);
      return [response.status, await response.json()];
    };
    const [, added] = await act(registration().body);
    const { device } = added as { device: string };

    const first = { kinds: { "pr-merged": true }, projects: ["acme-shop"] };
    expect(await act({ action: "choose", device, ...first })).toEqual([200, { action: "choose", device, choices: first }]);
    // A patch: the projects are not named, so they stay.
    const choices = { kinds: { "pr-merged": true, "ci-incident": false }, projects: ["acme-shop"] };
    expect(await act({ action: "choose", device, kinds: { "ci-incident": false } })).toEqual([200, { action: "choose", device, choices }]);
    expect(argv.at(-1)).toBe(`choose ${device}`);

    for (const [patch, message] of [
      [{ kinds: { "no-such-kind": true } }, "'kinds' names a kind of alert that does not exist"],
      [{ projects: ["acme-gone"] }, "'projects' names a project this host does not have"],
    ] as const) {
      expect(await act({ action: "choose", device, ...patch })).toEqual([409, { error: "PushRefused", message }]);
    }
    expect(await (await ask(handler, "/api/push")).json()).toMatchObject({ projects: ["acme-shop", "acme-blog"], devices: [{ id: device, choices }] });
  });

  it("list a device file that cannot be used", async () => {
    const home = configHome();
    const push = createPushAdapter({ cliDir: HARNESS, bunPath: "bun", env: { XDG_CONFIG_HOME: home }, exec: createProcessExecutor() });
    const { body } = registration();
    const added = await push.act(parsePushDevice(body));
    if (!added.ok || added.value.action !== "register") throw new Error("not registered");
    writeFileSync(join(home, "ralph", "push", "devices", `${added.value.device}.json`), "{nope");
    expect(await push.view()).toMatchObject({ ok: true, value: { devices: [], malformed: [{ id: added.value.device, why: "its file is not valid JSON" }] } });
  });
});

describe("the push routes when the CLI does not answer", () => {
  const over = (result: ExecResult | Error) =>
    createHandler({
      projects: () => [],
      shell: "<html></html>",
      push: createPushAdapter({
        cliDir: HARNESS,
        bunPath: "bun",
        exec: async () => {
          if (result instanceof Error) throw result;
          return result;
        },
      }),
    });

  it("say so in a 502 that repeats neither its output nor its stderr", async () => {
    const { body, secrets } = registration();
    const leak = secrets.join(" ");
    for (const result of [
      new Error(`spawn failed on ${leak}`),
      { status: null, stdout: "", stderr: leak },
      { status: 1, stdout: leak, stderr: leak },
      { status: 0, stdout: leak, stderr: "" },
      { status: 0, stdout: JSON.stringify({ ok: true, id: 7, leak }), stderr: "" },
      { status: 0, stdout: JSON.stringify([leak]), stderr: "" },
    ]) {
      for (const response of [await ask(over(result), "/api/push"), await ask(over(result), "/api/push/devices", body)]) {
        const text = await response.text();
        expect([text, response.status]).toEqual([text, 502]);
        expect(JSON.parse(text)).toMatchObject({ error: "PushUnavailable" });
        for (const secret of secrets) expect(text).not.toContain(secret);
      }
    }
  });

  it("copy only the contract's fields out of an answer", async () => {
    const extra = { endpoint: "https://fcm.googleapis.com/fcm/send/x" };
    const device = { id: DEVICE, name: "Phone", origin: ORIGIN, addedAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T00:00:00.000Z", last: null };
    const choices = { kinds: { "pr-merged": true }, projects: ["acme-shop"] };
    const kind = { id: "pr-merged", name: "PR merged", on: false };
    const view = { publicKey: "B", keyProblem: null, alerts: { on: true, why: null }, kinds: [kind], projects: ["acme-shop"], devices: [{ ...device, choices }], malformed: [] };
    const stdout = JSON.stringify({ ...view, ...extra, kinds: [{ ...kind, ...extra }], devices: [{ ...device, ...extra, choices: { ...choices, ...extra } }] });
    expect(await (await ask(over({ status: 0, stdout, stderr: "" }), "/api/push")).json()).toEqual(view);
  });

  it("are not served without the adapter", async () => {
    const bare = createHandler({ projects: () => [], shell: "<html></html>" });
    expect((await ask(bare, "/api/push")).status).toBe(404);
    expect((await ask(bare, "/api/push/devices", { action: "test" })).status).toBe(405);
  });
});
