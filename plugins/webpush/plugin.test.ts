// @vitest-environment node
/**
 * The web push plugin (#870) on the path a real alert takes: a loop runs
 * `loop/push-notification.ts`, the plugin host runs the plugin, and a fake
 * push service gets what the device then decrypts. Spawned without blocking,
 * because that service lives in this process.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { NOTIFICATION_KINDS } from "../../loop/push-notification";
import { ALERT_KINDS } from "../../push/kinds";
import { runPush } from "../../push/push";
import { SEND_BUDGET_MS } from "../../push/send";
import { pushDir, recordResult } from "../../push/store";
import { ALERT_PULLS } from "../../test-support/alert-pulls";
import { type Browser, browser, fetchPreload, pushService } from "../../test-support/push-service";
import { scratchDir } from "../../test-support/test-scratch";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { readHealth, setHostPlugin } from "../plugins";
import { budgetLeft, notify, plainLine, pullRequest, statusLine } from "./plugin";

subprocessSuite("bun loop/push-notification.ts, which runs the plugin");

const ROOT = dirname(dirname(__dirname));
const MARKER = "planted-body-marker";

type Service = Awaited<ReturnType<typeof pushService>>;

/** A project with no plugins of its own, on a host with these devices. */
async function world(...devices: Browser[]) {
  const root = scratchDir("webpush-project-");
  const env = { XDG_CONFIG_HOME: scratchDir("webpush-config-") };
  for (const device of devices) {
    const { code, stdout } = await runPush(["register"], { env, stdin: () => JSON.stringify(device.input) });
    expect(code, stdout).toBe(0);
  }
  return { root, env };
}
type World = Awaited<ReturnType<typeof world>>;

/** Register these projects on the host, as the dashboard does. */
const setProjects = ({ env }: World, ...ids: string[]): void =>
  writeFileSync(join(env.XDG_CONFIG_HOME, "ralph", "projects.json"), JSON.stringify(ids.map((id) => ({ id }))));

async function choose({ env }: World, device: Browser, choice: unknown): Promise<void> {
  const { code, stdout } = await runPush(["choose", device.id], { env, stdin: () => JSON.stringify(choice) });
  expect(code, stdout).toBe(0);
}

function bun(args: string[], env: Record<string, string>, stdin = ""): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("bun", args, { cwd: ROOT, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

/** Raise one alert as a loop does. */
async function raise({ root, env }: World, service: Service, flags: Record<string, string>, extra: Record<string, string> = {}): Promise<void> {
  const alert = { kind: "gate-failure", occurrence: "one", subject: "The gate failed", body: MARKER, ...flags };
  const argv = Object.entries(alert).flatMap(([name, value]) => [`--${name}`, value]);
  const { code, stderr } = await bun(["loop/push-notification.ts", "push", ...argv], {
    ...env,
    RALPH_STATE_ROOT: root,
    RALPH_PROJECT_ID: "acme-shop",
    BUN_OPTIONS: `--preload ${fetchPreload()}`,
    FAKE_PUSH: service.origin,
    ...extra,
  });
  expect(code, stderr).toBe(0);
}

interface Delivery {
  event: string;
  channel?: string;
  name?: string;
  ok?: boolean;
  ran?: boolean;
  why?: string | null;
  unsent?: string;
}

/** How each plugin took the project's alerts, as the feed has it. */
const deliveries = ({ root }: World): Delivery[] =>
  readFileSync(join(root, ".ralph/logs/notifications.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Delivery)
    .filter(({ event, channel }) => event === "delivery" && channel === "plugin");

const loop = { RALPH_LOOP_NAME: "runa" };

describe("an alert", () => {
  it.each([
    {
      what: "about a pull request, which wins over its ticket",
      flags: { subject: "CI is red on PR #41", ticket: "7", priority: "high" },
      env: loop,
      shown: { title: "acme-shop · runa", body: "CI is red on PR #41\nGate failed · PR #41", navigate: "https://fresnel.example/p/acme-shop/loops/runa?pull=41", tag: "acme-shop/gate-failure/7" },
      headers: { ttl: "86400", urgency: "high" },
    },
    {
      what: "about a pull request its body links to",
      flags: { body: "https://github.com/example-org/acme-shop/pull/42" },
      env: loop,
      shown: { title: "acme-shop · runa", body: "The gate failed\nGate failed · PR #42", navigate: "https://fresnel.example/p/acme-shop/loops/runa?pull=42", tag: "acme-shop/gate-failure/pull-42" },
      headers: { ttl: "14400", urgency: "normal" },
    },
    {
      what: "about a ticket, whose body only mentions a pull request",
      flags: { ticket: "7", body: `${MARKER}\nhttps://github.com/example-org/acme-shop/pull/42\n${MARKER}` },
      env: loop,
      shown: { title: "acme-shop · runa", body: "The gate failed\nGate failed · #7", navigate: "https://fresnel.example/p/acme-shop/loops/runa?ticket=7", tag: "acme-shop/gate-failure/7" },
      headers: { ttl: "14400", urgency: "normal" },
    },
    {
      what: "about a loop, whose name needs escaping in an address",
      flags: {},
      env: { RALPH_LOOP_NAME: "runa/2 ?" },
      shown: { title: "acme-shop · runa/2 ?", body: "The gate failed\nGate failed", navigate: "https://fresnel.example/p/acme-shop/loops/runa%2F2%20%3F", tag: "acme-shop/gate-failure/runa/2 ?" },
      headers: { ttl: "14400", urgency: "normal" },
    },
    {
      what: "from no loop",
      flags: {},
      env: {},
      shown: { title: "acme-shop", body: "The gate failed\nGate failed", navigate: "https://fresnel.example/p/acme-shop/notifications", tag: "acme-shop/gate-failure" },
      headers: { ttl: "14400", urgency: "normal" },
    },
  ])("$what reaches the device, without its body", async ({ flags, env, shown, headers }) => {
    const phone = browser("phone");
    const host = await world(phone);
    const service = await pushService();
    await raise(host, service, flags as Record<string, string>, env as Record<string, string>);
    expect(deliveries(host)).toMatchObject([{ name: "webpush", ok: true, why: null }]);
    expect(service.received).toHaveLength(1);
    const text = phone.decrypt(service.received[0]!.body);
    expect(JSON.parse(text)).toEqual({ web_push: 8030, notification: shown });
    expect(text).not.toContain(MARKER);
    expect(service.received[0]!.headers).toMatchObject(headers);
  });

  it("reaches only the device that did not turn its kind off", async () => {
    const [phone, laptop] = [browser("phone"), browser("laptop")];
    const host = await world(phone, laptop);
    await choose(host, phone, { kinds: { "gate-failure": false } });
    const service = await pushService();
    await raise(host, service, {}, loop);
    expect(service.received.map(({ url }) => url)).toEqual([expect.stringContaining("/laptop:")]);
    expect(deliveries(host)).toMatchObject([{ name: "webpush", ran: true, ok: true, why: null }]);
    expect(deliveries(host)[0]).not.toHaveProperty("unsent");
  });

  it("of a kind that is off is sent nowhere, and is no failure", async () => {
    const host = await world(browser("phone"));
    const service = await pushService();
    await raise(host, service, { kind: "run-finished" }, loop);
    expect(service.received).toEqual([]);
    expect(deliveries(host)).toMatchObject([{ name: "webpush", ran: true, ok: true, why: null, unsent: "no device asked for it" }]);
    expect(readHealth(host.root).plugins.webpush).toMatchObject({ hooks: { notify: { ok: true } }, degraded: null });
  });

  it("is given up in time when a service never answers, so the next plugin still gets it", async () => {
    const host = await world(browser("silent"));
    const dir = scratchDir("webpush-plugins-");
    symlinkSync(__dirname, join(dir, "webpush"));
    mkdirSync(join(dir, "pager"));
    writeFileSync(join(dir, "pager", "plugin.ts"), `console.log(JSON.stringify({ ok: true }));\n`);
    setHostPlugin("pager", true, host.env);
    const service = await pushService({ silent: null });
    // Twice the host's own limit, for a host too busy to start Bun in time. A
    // process its socket kept alive would still pass it; the budget that keeps
    // to the real limit is pinned below and in `push/push.test.ts`.
    await raise(host, service, {}, { ...loop, RALPH_PLUGINS_DIR: dir, RALPH_PLUGIN_SLOW_SECONDS: "20" });
    expect(service.received).toHaveLength(1);
    expect(deliveries(host)).toMatchObject([
      { name: "webpush", ran: true, ok: false, why: expect.stringMatching(/^silent: the push service did not answer within \d(\.\d)? s$/) },
      { name: "pager", ran: true, ok: true },
    ]);
    // No back-off: the next alert is offered to the devices again.
    expect(readHealth(host.root).plugins.webpush!.degraded).toMatchObject({ hook: "notify", retryAt: null });
  });

  it("that no device got says why, without an endpoint", async () => {
    const devices = [browser("phone"), browser("laptop")];
    const host = await world(...devices);
    await raise(host, await pushService({ phone: 500, laptop: 410 }), {}, loop);
    const [delivery] = deliveries(host);
    expect(delivery).toMatchObject({ name: "webpush", ok: false });
    expect(delivery!.why).toContain("phone: the push service answered 500");
    expect(delivery!.why).toContain("laptop: the push service no longer knows this device (410)");
    expect(delivery!.why).not.toMatch(/https?:|planted/);
  });
});

describe("a host that cannot send", () => {
  it.each([
    ["no devices", (dir: string) => rmSync(dir, { recursive: true }), { ok: true, why: null }],
    ["no signing keys", (dir: string) => rmSync(join(dir, "vapid.json")), { ok: false, why: expect.stringContaining("signing keys") }],
    [
      "a broken store",
      (dir: string) => {
        rmSync(join(dir, "devices"), { recursive: true });
        writeFileSync(join(dir, "devices"), "");
      },
      { ok: false, why: expect.stringContaining("the device store failed: ENOTDIR") },
    ],
  ])("with %s does not fail the loop", async (_what, damage, answer) => {
    const host = await world(browser("phone"));
    damage(pushDir(host.env));
    const service = await pushService();
    await raise(host, service, {}, loop);
    expect(service.received).toEqual([]);
    expect(deliveries(host)).toMatchObject([{ name: "webpush", ran: true, ...answer }]);
  });
});

describe("notify", () => {
  const env = (host: World) => ({ ...host.env, RALPH_PROJECT_ID: "acme-shop" });

  it("is a success when one device of several got it, and a failure when only broken files are left", async () => {
    const [phone, laptop] = [browser("phone"), browser("laptop")];
    const host = await world(phone, laptop);
    const { fetcher } = await pushService({ phone: 500 });
    const alert = { kind: "gate-failure", subject: "x" };
    expect(await notify(host.root, alert, { env: env(host), fetcher })).toEqual({ ok: true });
    for (const { id } of [phone, laptop]) writeFileSync(join(pushDir(host.env), "devices", `${id}.json`), "{");
    expect(await notify(host.root, alert, { env: env(host), fetcher })).toEqual({ ok: false, why: "2 device files cannot be used" });
  });

  /** The labels of the devices an alert reached. */
  const reached = async (host: World, kind: string, project: string): Promise<string[]> => {
    const { received, fetcher } = await pushService();
    expect(await notify(host.root, { kind, subject: "x" }, { env: { ...host.env, RALPH_PROJECT_ID: project }, fetcher })).toMatchObject({ ok: true });
    return received.map(({ url }) => /send\/(\w+):/.exec(url)![1]!).sort();
  };

  it("keeps a device to its projects, and gives one on all of them a project added later", async () => {
    const [phone, laptop] = [browser("phone"), browser("laptop")];
    const host = await world(phone, laptop);
    setProjects(host, "acme-shop", "acme-blog");
    await choose(host, phone, { projects: ["acme-shop"] });
    expect(await reached(host, "gate-failure", "acme-shop")).toEqual(["laptop", "phone"]);
    expect(await reached(host, "gate-failure", "acme-blog")).toEqual(["laptop"]);
    setProjects(host, "acme-shop", "acme-blog", "acme-new");
    expect(await reached(host, "gate-failure", "acme-new")).toEqual(["laptop"]);
    // The phone's one project leaves the host: the phone still gets nothing else, and can be set again.
    setProjects(host, "acme-blog");
    expect(await reached(host, "gate-failure", "acme-blog")).toEqual(["laptop"]);
    await choose(host, phone, { projects: null });
    expect(await reached(host, "gate-failure", "acme-blog")).toEqual(["laptop", "phone"]);
  });

  it("does not hold back by project the alert that is raised once for the whole host", async () => {
    const phone = browser("phone");
    const host = await world(phone);
    setProjects(host, "acme-shop", "acme-blog");
    await choose(host, phone, { projects: ["acme-shop"] });
    expect(await reached(host, "gate-blind", "acme-blog")).toEqual(["phone"]);
    await choose(host, phone, { kinds: { "gate-blind": false } });
    expect(await reached(host, "gate-blind", "acme-blog")).toEqual([]);
  });

  it("knows a project by its id on the host when the loop was not told it", async () => {
    const phone = browser("phone");
    const host = await world(phone);
    // A second repository whose folder has the first one's name.
    const root = join(host.root, "acme-api");
    mkdirSync(root);
    writeFileSync(join(host.env.XDG_CONFIG_HOME, "ralph", "projects.json"), JSON.stringify([{ id: "acme-api", path: "/elsewhere/acme-api" }, { id: "acme-api-2", path: root }]));
    await choose(host, phone, { projects: ["acme-api-2"] });
    const { received, fetcher } = await pushService();
    expect(await notify(root, { kind: "gate-failure", subject: "x" }, { env: host.env, fetcher })).toEqual({ ok: true });
    expect(JSON.parse(phone.decrypt(received[0]!.body)).notification.navigate).toBe("https://fresnel.example/p/acme-api-2/notifications");
  });

  it("gives a kind added to the catalogue its own default, on a device saved before it", async () => {
    const phone = browser("phone");
    const host = await world(phone);
    await choose(host, phone, { kinds: { "gate-failure": false, "pr-merged": true } });
    const catalogue = ALERT_KINDS as Record<string, { name: string; on: boolean }>;
    onTestFinished(() => {
      delete catalogue["new-trouble"];
      delete catalogue["new-news"];
    });
    catalogue["new-trouble"] = { name: "New trouble", on: true };
    catalogue["new-news"] = { name: "New news", on: false };
    expect(await reached(host, "new-trouble", "acme-shop")).toEqual(["phone"]);
    expect(await reached(host, "new-news", "acme-shop")).toEqual([]);
    expect(await reached(host, "pr-merged", "acme-shop")).toEqual(["phone"]);
  });

  it("counts a broken device file as the default, and needs no keys when nobody wants the alert", async () => {
    const phone = browser("phone");
    const host = await world(phone, browser("laptop"));
    rmSync(join(pushDir(host.env), "vapid.json"));
    writeFileSync(join(pushDir(host.env), "devices", `${phone.id}.json`), "{");
    expect(await notify(host.root, { kind: "pr-merged" }, { env: env(host) })).toEqual({ ok: true, unsent: "no device asked for it" });
  });

  it("names a kind the catalogue does not know, and does not pass a store that cannot be read as nobody asking", async () => {
    const host = await world();
    mkdirSync(dirname(pushDir(host.env)), { recursive: true });
    writeFileSync(pushDir(host.env), "not a folder");
    expect(await notify(host.root, { kind: "toString" }, { env: env(host) })).toEqual({ ok: false, why: expect.stringContaining("'toString'") });
    expect(await notify(host.root, { kind: "pr-opened" }, { env: env(host) })).toMatchObject({ ok: false });
    expect(await notify(host.root, { kind: "gate-failure" }, { env: env(host) })).toMatchObject({ ok: false });
  });

  it("sends a long subject cut, and markup as the text it is", async () => {
    const phone = browser("phone");
    const host = await world(phone);
    const service = await pushService();
    await notify(host.root, { kind: "gate-failure", subject: `<b>red</b>\u001b[31m\n${"😀".repeat(200)}` }, { env: env(host), fetcher: service.fetcher });
    const [subject] = JSON.parse(phone.decrypt(service.received[0]!.body)).notification.body.split("\n");
    expect(subject).toBe(`<b>red</b> ${"😀".repeat(108)}…`);
    expect([...subject]).toHaveLength(120);
  });

  it("takes Bun's start off the send's budget, down to a floor", () => {
    expect([0, 1_234, 60_000].map(budgetLeft)).toEqual([SEND_BUDGET_MS, SEND_BUDGET_MS - 1_300, 1_000]);
  });
});

describe("the pull request an alert is about", () => {
  // The dashboard's copy of the rule runs the same cases (`dashboard/ui/feed-model.test.ts`).
  it.each(ALERT_PULLS)("$what: $pull", ({ subject, body, pull }) => {
    expect(pullRequest(subject, body)).toBe(pull);
  });
});

describe("plainLine", () => {
  it.each([
    ["colours", "\u001b[1;31mred\u001b[0m \u009b32mgreen", "red green"],
    ["a terminal link and a title", "\u001b]8;;https://x.example\u001b\\link\u001b]0;title\u0007 end", "link end"],
    ["line breaks and control characters", "a\r\nb\u2028c\u0000d\te\u0007", "a b c d e"],
    ["bidi and zero-width characters", "a\u202Eb\u2066c\u200Bd\u200De", "abcde"],
    ["an emoji family", "👨‍👩‍👧 👩🏽‍💻 🏳️‍🌈", "👨‍👩‍👧 👩🏽‍💻 🏳️‍🌈"],
    ["markup", "<b>*x*</b> &amp;", "<b>*x*</b> &amp;"],
  ])("handles %s", (_what, raw, plain) => {
    expect(plainLine(raw)).toBe(plain);
  });
});

describe("the executable", () => {
  it("answers the other hooks, a broken stdin and `status`, and always exits 0", async () => {
    const host = await world(browser("phone"));
    const plugin = (hook: string, stdin: string) => bun(["plugins/webpush/plugin.ts", hook], { ...host.env, RALPH_STATE_ROOT: host.root }, stdin);
    const [event, inbox, broken, unknown, status] = await Promise.all([
      plugin("on-event", "{}"),
      plugin("inbox", "{}"),
      plugin("notify", `{"alert":"${MARKER}`),
      plugin("dance", "{}"),
      plugin("status", ""),
    ]);
    expect([event, inbox, broken, unknown, status].map(({ code }) => code)).toEqual([0, 0, 0, 0, 0]);
    expect([event, inbox].map(({ stdout }) => stdout)).toEqual(['{"ok":true}\n', '{"ok":true}\n']);
    expect(JSON.parse(broken.stdout)).toMatchObject({ ok: false });
    expect(broken.stdout).not.toContain(MARKER);
    expect(JSON.parse(unknown.stdout)).toEqual({ ok: false, why: "unknown hook 'dance'" });
    expect(status.stdout).toBe("webpush: 1 device\n");
  });
});

describe("the status line", () => {
  it("counts the devices and names the last one that failed", async () => {
    const devices = [browser("phone"), browser("laptop"), browser("tablet")];
    const { env } = await world(...devices);
    const [phone, laptop, tablet] = devices as [Browser, Browser, Browser];
    recordResult(phone.id, { at: "2026-12-01T10:00:00.000Z", ok: false, why: "old" }, env);
    recordResult(laptop.id, { at: "2026-12-02T10:00:00.000Z", ok: false, why: "the push service answered 500" }, env);
    recordResult(tablet.id, { at: "2026-12-03T10:00:00.000Z", ok: true, why: null }, env);
    writeFileSync(join(pushDir(env), "devices", "00000000000000aa.json"), "{");
    expect(statusLine(env)).toBe("webpush: 3 devices; last failure at 2026-12-02T10:00:00.000Z on laptop: the push service answered 500; 1 device file cannot be used");
  });

  it("survives a store that is missing or broken", async () => {
    const { env } = await world();
    expect(statusLine(env)).toBe("webpush: no devices");
    expect(existsSync(pushDir(env))).toBe(false);
    mkdirSync(pushDir(env), { recursive: true });
    writeFileSync(join(pushDir(env), "devices"), "");
    expect(statusLine(env)).toContain("webpush: the device store failed: ENOTDIR");
  });
});

describe("the catalogue", () => {
  it("has every kind of alert, and no other", () => {
    expect(NOTIFICATION_KINDS.filter((kind) => !Object.hasOwn(ALERT_KINDS, kind)), "kinds missing from push/kinds.ts").toEqual([]);
    expect(Object.keys(ALERT_KINDS).filter((kind) => !(NOTIFICATION_KINDS as readonly string[]).includes(kind))).toEqual([]);
  });

  it("is on for what needs a person", () => {
    const on = Object.entries(ALERT_KINDS).filter(([, kind]) => kind.on).map(([kind]) => kind);
    expect(on.sort()).toEqual(
      [
        "ticket-blocked", "gate-failure", "credential-expiry", "ci-incident", "loop-restart-capped", "loop-retry-capped", "preflight-stalled",
        "migration-applied-stalled", "shared-blocker", "verifier-alert", "sentinel-alert", "gate-hold-exhausted", "gate-blind", "control-blind", "harness-behind",
      ].sort(),
    );
  });
});
