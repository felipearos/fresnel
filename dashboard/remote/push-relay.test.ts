// @vitest-environment node
/**
 * A push device registered from the hosted page (#871), over the in-memory
 * store: the hosted handler, the relay, the local handler and `push.ts`, then
 * the bridge's next push read back through the hosted handler. Only the
 * process around `push.ts` is left out, and the push service is a fake.
 *
 * An endpoint and its keys are secrets, so each registration plants its own
 * and the tests look for them in everything that is kept, answered or logged.
 */
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it, onTestFinished } from "vitest";
import { runPush } from "../../push/push";
import { subprocessSuite } from "../../test-support/test-timeouts";

import { GLOBAL_SNAPSHOT_PROJECT, type PushView, type RelayAccepted } from "../contracts";
import type { Executor } from "../executor";
import { createPushAdapter } from "../push-adapter";
import { createHandler } from "../server";
import { sendCommand } from "../ui/command-model";
import { createBridge } from "./bridge";
import { createRemoteHandler, type RemoteHandlerOptions } from "./handler";
import { createRelay, KILL_SWITCH_WHY, PUSH_UNSETTLED_WHY, RELAY_SQL, type RelayOptions } from "./relay";
import { createTestStore } from "./test-store";

subprocessSuite("boots a PGlite store per test");

const ORIGIN = "https://ralph-dashboard.example.test";
const LOCAL = "http://127.0.0.1:8791";
const WIPED = "command_wipe_push_body";

/** What a browser gives, and the strings of it that must be seen nowhere. */
function phone(name = "Phone") {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const secret = `marker-${randomBytes(12).toString("hex")}`;
  const keys = { p256dh: own.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  return {
    body: { action: "register", endpoint: `https://fcm.googleapis.com/fcm/send/${secret}`, keys, name, origin: ORIGIN },
    secrets: [secret, keys.p256dh, keys.auth],
  };
}

const expectNone = (haystack: string, secrets: readonly string[]): void => {
  for (const secret of secrets) expect(haystack).not.toContain(secret);
};

const read = (name: string): string => readFileSync(join(import.meta.dirname, name), "utf8");
const MIGRATION = read("migrations/20261223-push-device-command.sql");

async function rig(over: Partial<RelayOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), "ralph-push-relay-"));
  mkdirSync(join(home, "ralph"));
  writeFileSync(join(home, "ralph", "projects.json"), JSON.stringify([{ id: "acme-app" }, { id: "acme-shop" }]));
  const store = await createTestStore();
  onTestFinished(async () => {
    await store.close();
    rmSync(home, { recursive: true, force: true });
  });
  await store.lease(600, "bridge-a");

  const machine = { down: false, lost: false, runs: [] as string[] };
  // The CLI's whole behaviour in this process, its two streams as the executor hands them over.
  const exec: Executor = async ({ args, input }) => {
    machine.runs.push(args.slice(1).join(" "));
    const { code, stdout } = await runPush(args.slice(1), { env: { XDG_CONFIG_HOME: home }, stdin: () => input ?? "", fetcher: async () => new Response(null, { status: 201 }) });
    return { status: code, stdout, stderr: "" };
  };
  const local = createHandler({ projects: () => [], shell: "<html></html>", push: createPushAdapter({ cliDir: "/harness", bunPath: "bun", exec }) });
  const paths: string[] = [];
  const fetchLocal = async (url: string, init?: RequestInit): Promise<Response> => {
    paths.push(new URL(url).pathname);
    if (machine.down) throw new TypeError("Unable to connect");
    return local(new Request(url, init));
  };

  const logs: string[] = [];
  const log = (line: string): void => void logs.push(line);
  const bridgeStore = {
    query: async <T>(text: string, params: unknown[]) => {
      if (machine.lost && text === RELAY_SQL.finish) throw new Error("the store hung up");
      return store.as<T>("ralph_bridge", text, params);
    },
  };
  let nowMs = Date.now();
  const bridge = createBridge({
    store: bridgeStore,
    local: { base: LOCAL, fetch: fetchLocal, redact: async (lines) => [...lines] },
    instance: "bridge-a",
    now: () => nowMs,
    log,
  });
  const relay = createRelay({ store: bridgeStore, instance: "bridge-a", base: LOCAL, fetch: fetchLocal, refreshHost: () => bridge.refreshHost(), log, ...over });
  bridge.relay(relay);

  const remote = (options: Partial<RemoteHandlerOptions> = {}) =>
    createRemoteHandler({ sql: (query, params = []) => store.as("ralph_web", query, [...params]), waitMs: 0, pollMs: 5, ...options });
  const post = (body: unknown, options: Partial<RemoteHandlerOptions> = {}, path = "/api/push/devices"): Promise<Response> =>
    remote(options)(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  const rows = () => store.owner<{ id: string; project: string; state: string; body: unknown; why: string | null }>("select * from ralph.command order by created_at, id");
  return {
    home,
    local,
    store,
    bridge,
    relay,
    machine,
    paths,
    logs,
    remote,
    post,
    rows,
    /** Queue a command and answer its row's id. */
    async queue(body: unknown): Promise<string> {
      const response = await post(body);
      expect(response.status).toBe(202);
      return ((await response.json()) as RelayAccepted).relay.id;
    },
    async sweep(): Promise<void> {
      await relay.onSweep();
      await relay.idle();
    },
    row: async (id: string) => (await rows()).find((entry) => entry.id === id)!,
    advance: (ms: number) => void (nowMs += ms),
    /** Everything the store keeps, as one text, with the snapshots unpacked. */
    async kept(): Promise<string> {
      const snapshots = await store.owner<{ body: Uint8Array | null }>("select body from ralph.snapshot");
      const bodies = snapshots.map(({ body }) => (body === null ? "" : gunzipSync(body).toString("utf8")));
      return JSON.stringify([await rows(), bodies, await store.sent(), await store.owner("select * from ralph.bridge")]);
    },
    async published(): Promise<PushView> {
      const response = await remote()(new Request(`${ORIGIN}/api/push`));
      expect(response.status).toBe(200);
      return JSON.parse(gunzipSync(new Uint8Array(await response.arrayBuffer())).toString("utf8")) as PushView;
    },
  };
}

type Rig = Awaited<ReturnType<typeof rig>>;

/** Send from the page's own command client, which follows the relay's 202, while the relay sweeps. */
async function click(r: Rig, body: unknown) {
  const handler = r.remote();
  const answers: string[] = [];
  let settled = false;
  const sending = sendCommand("/api/push/devices", body, {
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("sec-fetch-site", "same-origin");
      const response = await handler(new Request(new URL(String(url), ORIGIN), { ...init, headers }));
      answers.push(await response.clone().text());
      return response;
    },
    remote: true,
    // The project on screen, which has nothing to do with the devices.
    project: "acme-app",
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  } as Parameters<typeof sendCommand>[2]).finally(() => (settled = true));
  while (!settled) {
    await r.sweep();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { result: await sending, answers };
}

describe("a device registered from the hosted page", () => {
  it("travels the relay to the local handler and the CLI, and is in the next published read", async () => {
    const r = await rig();
    await r.bridge.tick();
    expect((await r.published()).devices).toEqual([]);

    const { body, secrets } = phone();
    const { result, answers } = await click(r, body);
    expect(result).toMatchObject({ ok: true, value: { action: "register", created: true, alerts: { on: true } } });

    // A second later, well before the key's own cadence comes round.
    r.advance(1_000);
    await r.bridge.tick();
    const view = await r.published();
    expect(view.devices).toMatchObject([{ name: "Phone", origin: ORIGIN, last: null }]);
    expect(view.publicKey).toMatch(/^[\w-]{87}$/);

    // The host's own path, and no project's.
    expect(r.paths.filter((path) => path.includes("push"))).toEqual(["/api/push", "/api/push/devices", "/api/push"]);
    const [row] = await r.rows();
    expect(row).toMatchObject({ project: GLOBAL_SNAPSHOT_PROJECT, state: "done", body: {} });
    expectNone([answers.join(), JSON.stringify(result), JSON.stringify(view), await r.kept(), r.logs.join("\n"), r.machine.runs.join("\n")].join("\n"), secrets);
  });

  it("is renamed, tested and removed the same way", async () => {
    const r = await rig();
    const added = await click(r, phone().body);
    const device = (added.result as { value: { device: string } }).value.device;
    expect((await click(r, { action: "rename", device, name: "Old phone" })).result).toMatchObject({ ok: true, value: { action: "rename", device } });
    expect((await click(r, { action: "test" })).result).toMatchObject({ ok: true, value: { action: "test", sent: [{ id: device, name: "Old phone", outcome: "delivered" }] } });
    expect((await click(r, { action: "remove", device })).result).toMatchObject({ ok: true, value: { removed: true, alerts: { on: false } } });
    // The machine's refusal comes back as it was said.
    expect((await click(r, { action: "rename", device, name: "Ghost" })).result).toMatchObject({ ok: false, error: { kind: "PushRefused", message: `there is no device ${device}` } });
  });

  it("is sent what was chosen for it: on the host, in the next published read and in the local one", async () => {
    const r = await rig();
    const added = await click(r, phone().body);
    const device = (added.result as { value: { device: string } }).value.device;
    const choices = { kinds: { "pr-merged": true, "ci-incident": false }, projects: ["acme-shop"] };
    expect((await click(r, { action: "choose", device, ...choices })).result).toMatchObject({ ok: true, value: { action: "choose", device, choices } });
    expect(r.machine.runs.at(-1)).toBe(`choose ${device}`);

    expect(JSON.parse(readFileSync(join(r.home, "ralph", "push", "devices", `${device}.json`), "utf8"))).toMatchObject({ choices });
    await r.bridge.tick();
    const published = await r.published();
    expect(published).toMatchObject({ projects: ["acme-app", "acme-shop"], devices: [{ id: device, choices }] });
    expect(published.kinds).toContainEqual({ id: "pr-merged", name: "PR merged", on: false });
    expect(await (await r.local(new Request(`${LOCAL}/api/push`))).json()).toEqual(published);

    // What the host does not have is the machine's refusal, not the hosted function's.
    expect((await click(r, { action: "choose", device, projects: ["acme-gone"] })).result).toMatchObject({
      ok: false,
      error: { kind: "PushRefused", message: "'projects' names a project this host does not have" },
    });
  });

  it("runs the host's commands one at a time and in order, whatever name a body carries", async () => {
    const r = await rig();
    const first = phone("First");
    const second = phone("Second");
    await r.queue(first.body);
    await r.queue(second.body);
    await r.queue({ action: "test" });
    await r.sweep();
    expect(r.machine.runs).toEqual(["register", "register", "test"]);
    expect((await r.rows()).map(({ state }) => state)).toEqual(["done", "done", "done"]);
  });

  it("takes the same body twice within 3 s as one click, and another device's as another", async () => {
    const r = await rig();
    const { body } = phone();
    expect(await r.queue(body)).toBe(await r.queue(body));
    // The same name and action: only the address says it is another phone.
    await r.queue(phone().body);
    expect(await r.rows()).toHaveLength(2);
  });
});

describe("a push command's stored body", () => {
  it("is emptied when the command is done or refused by the machine", async () => {
    const r = await rig();
    const done = await r.queue(phone().body);
    // Well-formed for the parser, refused by the CLI: the origin is not an address.
    const bad = phone("Refused");
    const refused = await r.queue({ ...bad.body, origin: "nowhere" });
    await r.sweep();
    expect(await r.row(done)).toMatchObject({ state: "done", body: {} });
    expect(await r.row(refused)).toMatchObject({ state: "refused", body: {} });
    expectNone(await r.kept(), bad.secrets);
  });

  it("is emptied when the kill switch refuses it", async () => {
    const r = await rig({ controls: "off" });
    const id = await r.queue(phone().body);
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "refused", why: KILL_SWITCH_WHY, body: {} });
    expect(r.machine.runs).toEqual([]);
  });

  it("is emptied when the machine could not be reached", async () => {
    const r = await rig();
    const { body, secrets } = phone();
    const id = await r.queue(body);
    r.machine.down = true;
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "failed", body: {} });
    expectNone([await r.kept(), r.logs.join("\n")].join("\n"), secrets);
  });

  it("is emptied when it expires, by the app as `ralph_web` or by the bridge", async () => {
    const r = await rig();
    const byApp = await r.queue(phone().body);
    const byBridge = await r.queue(phone("Second").body);
    const [ttl] = await r.store.owner<{ ttl: number }>("select round(extract(epoch from expires_at - created_at))::int as ttl from ralph.command limit 1");
    expect(ttl!.ttl).toBe(60);
    await r.store.owner("update ralph.command set created_at = created_at - interval '2 minutes', expires_at = expires_at - interval '2 minutes'");

    // The hosted function's own expiry, as its page asks for the command again.
    const response = await r.remote()(new Request(`${ORIGIN}/api/p/${GLOBAL_SNAPSHOT_PROJECT}/commands/${byApp}`));
    expect(await response.json()).toMatchObject({ state: "expired", why: "the machine did not pick it up within 60 s" });
    expect(await r.row(byApp)).toMatchObject({ state: "expired", body: {} });
    await r.sweep();
    expect(await r.row(byBridge)).toMatchObject({ state: "expired", body: {} });
    expect(r.machine.runs).toEqual([]);
  });

  it("is kept until then, and any other command's always", async () => {
    const r = await rig();
    const { body } = phone();
    const id = await r.queue(body);
    await r.store.owner("update ralph.command set state = 'claimed', claimed_by = 'bridge-a' where id = $1", [id]);
    expect((await r.row(id)).body).toMatchObject(body);
    const [other] = await r.store.owner<{ body: unknown }>(
      `insert into ralph.command (project, kind, body, expires_at) values ('acme-app', 'control', '{"loop":"ralph"}', now() + interval '1 minute') returning id, body`,
    );
    await r.store.owner("update ralph.command set state = 'done' where kind = 'control'");
    expect((await r.rows()).find(({ project }) => project === "acme-app")!.body).toEqual(other!.body);
  });

  it("is emptied, and the command not run again, when another bridge died holding it", async () => {
    const r = await rig();
    const id = await r.queue(phone().body);
    await r.store.owner("update ralph.command set state = 'claimed', claimed_by = 'bridge-dead', claimed_at = now() where id = $1", [id]);
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "failed", why: PUSH_UNSETTLED_WHY, body: {} });
    // It may have run already, and the device may have been removed since. No loop's History is asked.
    expect(r.paths).toEqual([]);
  });

  it("is emptied within minutes when the end could not be written, without a restart", async () => {
    const r = await rig();
    const id = await r.queue(phone().body);
    r.machine.lost = true;
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "claimed" });
    r.machine.lost = false;
    // Still within the time a slow command may take.
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "claimed" });
    await r.store.owner("update ralph.command set claimed_at = claimed_at - interval '3 minutes'");
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "failed", why: PUSH_UNSETTLED_WHY, body: {} });
    expect(r.machine.runs).toEqual(["register"]);
  });
});

describe("what the hosted function refuses before a row is stored", () => {
  it("is a foreign endpoint, an unknown action, a body over the limit, and a project's path", async () => {
    const r = await rig();
    const { body, secrets } = phone();
    const foreign = await r.post({ ...body, endpoint: `https://example.test/${secrets[0]}` });
    const unknown = await r.post({ ...body, action: "reboot" });
    const large = await r.post({ ...body, name: "x".repeat(5_000) });
    const scoped = await r.post(body, {}, "/api/p/acme-app/push/devices");
    expect([foreign.status, unknown.status, large.status, scoped.status]).toEqual([400, 400, 413, 404]);
    expectNone((await Promise.all([foreign, unknown, large, scoped].map((response) => response.text()))).join("\n"), secrets);
    expect(await r.rows()).toEqual([]);
  });

  it("is both routes, on the open intake deployment", async () => {
    const r = await rig();
    for (const path of ["/api/push", "/api/p/acme-app/push"]) {
      expect((await r.remote({ surface: "intake" })(new Request(`${ORIGIN}${path}`))).status).toBe(404);
    }
    for (const path of ["/api/push/devices", "/api/p/acme-app/push/devices"]) {
      expect((await r.post(phone().body, { surface: "intake" }, path)).status).toBe(404);
    }
    expect(await r.rows()).toEqual([]);
  });
});

describe("a store made before the push devices", () => {
  /** As the last migration before this one left it. */
  const older = async (r: Rig): Promise<void> => {
    await r.store.db.exec(`drop trigger ${WIPED} on ralph.command; drop function ralph.${WIPED}();`);
    await r.store.db.exec(read("migrations/20261201-settings-propose-command.sql"));
  };

  it("answers a register in plain words, without trying the insert, and takes every other command", async () => {
    const r = await rig();
    await older(r);
    const { body, secrets } = phone();
    const tried: string[] = [];
    const response = await r.post(body, {
      sql: (query, params = []) => {
        tried.push(query);
        return r.store.as("ralph_web", query, [...params]);
      },
    });
    const text = await response.text();
    expect([response.status, JSON.parse(text)]).toEqual([503, { error: "StoreOutdated", message: expect.stringContaining("the hosted store needs an update first") }]);
    expectNone(text, secrets);
    // A refused insert would put the row in the database's own log.
    expect(tried.filter((query) => query.includes("insert into ralph.command"))).toEqual([]);
    expect((await r.post({ loop: "ralph", action: "pause" }, {}, "/api/p/acme-app/control")).status).toBe(202);
  });

  it("is refused too when only half of the update is there", async () => {
    const r = await rig();
    await r.store.db.exec(`alter table ralph.command disable trigger ${WIPED}`);
    expect((await r.post(phone().body)).status).toBe(503);
    await r.store.db.exec(`alter table ralph.command enable trigger ${WIPED}`);
    await r.store.db.exec(read("migrations/20261201-settings-propose-command.sql"));
    expect((await r.post(phone().body)).status).toBe(503);
    expect(await r.rows()).toEqual([]);
  });

  it("takes the migration, twice, with a command of its own already in it", async () => {
    const r = await rig();
    await older(r);
    await r.store.db.exec(MIGRATION);
    const waiting = await r.queue(phone().body);
    await r.store.db.exec(MIGRATION);
    await r.sweep();
    expect(await r.row(waiting)).toMatchObject({ state: "done", body: {} });
    // The same as a new store's, name order included: it fires after the rule for `ralph_web`.
    const triggers = await r.store.owner<{ tgname: string }>("select tgname from pg_trigger where tgrelid = 'ralph.command'::regclass and not tgisinternal order by tgname");
    expect(triggers.map(({ tgname }) => tgname)).toEqual(["command_admit", "command_wake", "command_web_expire_only", WIPED]);
  });
});
