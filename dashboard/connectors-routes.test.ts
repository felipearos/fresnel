// @vitest-environment node
/**
 * The project's Connectors, from the page's side (#159): the route through
 * the real handler over the adapter and a recording executor — what crosses
 * the process boundary, how the CLI's report is narrowed, and that a failed
 * read is still a 200 view. Nothing here spawns: `connectors.ts` is the
 * harness's, faked by the executor.
 */
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createHarness } from "./cli-read";
import { createConnectorsAdapter } from "./connectors-adapter";
import { coderRoster, NOT_CHOSEN_PREFIX, type ConnectorsView, type Env, type RuntimeSnapshot } from "./contracts";
import type { Answer } from "./recording-executor";
import { createRecordingExecutor } from "./recording-executor";
import { createHandler, type ProjectScope } from "./server";
import { appCards, trackerSwitchHold } from "./ui/add-connector-model";

const HARNESS = "/opt/ralph";
const ROOT = "/home/dev/acme";
const CONFIG_CHECKOUT = "/home/dev/acme-loop";
const PROJECT = "acme";
const SCRIPT = join(HARNESS, "connectors", "connectors.ts");
const STORE = join(HARNESS, "connectors", "store.ts");
/** A token planted so any echo of it anywhere in a response is caught. */
const TOKEN = "sntrys_acme-planted-token-0123456789";

const REPORT = {
  project: "example-org/acme",
  slots: [
    {
      id: "tracker",
      title: "Tracker",
      several: false,
      connectors: [
        {
          id: "github",
          slot: "tracker",
          name: "GitHub Issues",
          builtin: true,
          state: "connected",
          as: "acme-bot",
          detail: "gh is signed in",
          // Never part of the contract: must not reach the page.
          token: "ghp_secret",
        },
        { id: "linear", slot: "tracker", name: "Linear", builtin: true, state: "sideways", as: null, detail: "" },
      ],
    },
    {
      id: "errors",
      title: "Error monitoring",
      // Not a boolean: reads as one at a time.
      several: "yes",
      connectors: [{ id: "sentry", slot: "errors", name: "Sentry", builtin: false, state: "connected", as: "acme/web", detail: "", via: "sentinel" }],
    },
    {
      id: "chat",
      title: "Chat",
      several: true,
      connectors: [{ id: "discord", slot: "chat", name: "Discord", builtin: false, state: "connected", as: "acme-hook", detail: "" }],
    },
  ],
  problems: ["the dotenv file is missing"],
  token: "top-level-secret",
};

const ok = (body: unknown) => ({ status: 0, stdout: typeof body === "string" ? body : JSON.stringify(body), stderr: "" });

const runtime: RuntimeSnapshot = { roster: coderRoster("ralph"), loops: [], reconciliation: { orphaned: [], prunable: [] } };

function serve(answer: Answer, env?: Env) {
  const recorder = createRecordingExecutor({ fallback: answer });
  const scope: ProjectScope = {
    project: { id: PROJECT, path: ROOT, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: { read: vi.fn(async () => runtime) },
    connectors: createConnectorsAdapter({
      harness: createHarness({ cliDir: HARNESS, bunPath: "/bin/bun", env, exec: recorder.exec }),
      root: ROOT,
      project: PROJECT,
      configCheckout: () => CONFIG_CHECKOUT,
    }),
  };
  return { recorder, handler: createHandler({ projects: () => [scope], shell: "", clock: () => ({ nowMs: 0 }) }) };
}

const request = (method = "GET") =>
  new Request(`http://127.0.0.1/api/p/${PROJECT}/connectors`, {
    method,
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: "{}" }),
  });

describe("GET /api/connectors", () => {
  it("runs exactly the declared surface in the config checkout", async () => {
    const { recorder, handler } = serve(ok(REPORT));
    expect((await handler(request())).status).toBe(200);
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]!.invocation).toMatchObject({ command: "/bin/bun", args: [SCRIPT, "--json"], cwd: CONFIG_CHECKOUT, timeoutMs: 30_000 });
    expect(recorder.calls[0]!.invocation.input).toBeUndefined();
    // The credentials the CLI reads are filed under the project id, so it is named, never guessed from the checkout.
    expect(recorder.calls[0]!.invocation.env).toMatchObject({ RALPH_PROJECT_ID: PROJECT });
  });

  it("passes the report through narrowed, dropping fields outside the contract", async () => {
    const { handler } = serve(ok(REPORT));
    const response = await handler(request());
    const text = await response.clone().text();
    expect(text).not.toContain("secret");
    expect((await response.json()) as ConnectorsView).toEqual({
      project: "example-org/acme",
      slots: [
        {
          id: "tracker",
          title: "Tracker",
          several: false,
          connectors: [
            { id: "github", slot: "tracker", name: "GitHub Issues", builtin: true, state: "connected", as: "acme-bot", detail: "gh is signed in" },
            // A state the page does not know is one it cannot vouch for.
            { id: "linear", slot: "tracker", name: "Linear", builtin: true, state: "unknown", as: null, detail: "" },
          ],
        },
        {
          id: "errors",
          title: "Error monitoring",
          several: false,
          // Which role's token connects it reaches the page: Disconnect is offered on the sentinel's alone (#160).
          connectors: [{ id: "sentry", slot: "errors", name: "Sentry", builtin: false, state: "connected", as: "acme/web", detail: "", via: "sentinel" }],
        },
        {
          // Chat holds several (Slack and Discord together, ADR 0001); the flag reaches the page.
          id: "chat",
          title: "Chat",
          several: true,
          connectors: [{ id: "discord", slot: "chat", name: "Discord", builtin: false, state: "connected", as: "acme-hook", detail: "" }],
        },
      ],
      problems: ["the dotenv file is missing"],
    });
  });

  it.each([
    ["a non-zero exit", { status: 3, stdout: "", stderr: "connectors: no project root\n" }, "no project root"],
    ["a silent non-zero exit", { status: 3, stdout: "", stderr: "" }, "connectors.ts exited 3 without saying why"],
    ["a run that never finished", { status: null, stdout: "", stderr: "" }, "connectors.ts did not finish"],
    ["garbage on stdout", ok("planted-secret"), "connectors.ts answered something other than JSON"],
    ["JSON of the wrong shape", ok({ slots: "planted-secret" }), "connectors.ts printed an unexpected shape"],
    ["an executor that rejects", { throw: new Error("spawn bun ENOENT") }, "spawn bun ENOENT"],
  ] as const)("answers %s with a 200 view and a problem", async (_name, answer, problem) => {
    const { handler } = serve(answer as Answer);
    const response = await handler(request());
    expect(response.status).toBe(200);
    const view = (await response.json()) as ConnectorsView;
    expect(view.project).toBe(PROJECT);
    expect(view.slots).toEqual([]);
    expect(view.problems).toEqual([problem]);
  });

  it("leaves a malformed slot out with a problem naming its place, never its content", async () => {
    const { handler } = serve(ok({ ...REPORT, slots: [{ title: "acme-planted-slot" }, REPORT.slots[0]] }));
    const view = (await (await handler(request())).json()) as ConnectorsView;
    expect(view.slots.map((slot) => slot.id)).toEqual(["tracker"]);
    expect(view.problems).toEqual(["the dotenv file is missing", "connectors.ts printed a malformed slot (entry 1) and left it out"]);
    expect(JSON.stringify(view)).not.toContain("acme-planted-slot");
  });

  it("leaves a malformed connector out with a problem naming its slot and place, never its content", async () => {
    const [github] = REPORT.slots[0]!.connectors;
    const slots = [{ id: "tracker", title: "Tracker", connectors: [github, { id: "acme-planted-connector", state: "connected" }] }];
    const { handler } = serve(ok({ ...REPORT, slots }));
    const view = (await (await handler(request())).json()) as ConnectorsView;
    expect(view.slots[0]!.connectors.map((connector) => connector.id)).toEqual(["github"]);
    expect(view.problems).toEqual(["the dotenv file is missing", "connectors.ts printed a malformed connector in slot tracker (entry 2) and left it out"]);
    expect(JSON.stringify(view)).not.toContain("acme-planted-connector");
  });

  // A tracker the config does not choose whose credential is still stored:
  // the card keeps its Disconnect and holds the other tracker's Connect.
  const storedJira = (stored: unknown) => ({
    ...REPORT,
    slots: [
      {
        id: "tracker",
        title: "Tracker",
        connectors: [
          { id: "linear", slot: "tracker", name: "Linear", builtin: false, state: "not-connected", as: null, detail: `${NOT_CHOSEN_PREFIX}no credential` },
          { id: "jira", slot: "tracker", name: "Jira", builtin: false, state: "not-connected", as: null, detail: `${NOT_CHOSEN_PREFIX}the config names no tracker`, stored },
        ],
      },
    ],
  });

  it("keeps a stored-not-chosen tracker's stored flag, so its card can disconnect and hold the switch", async () => {
    const { handler } = serve(ok(storedJira(true)));
    const view = (await (await handler(request())).json()) as ConnectorsView;
    expect(view.slots[0]!.connectors.find((connector) => connector.id === "jira")).toMatchObject({ stored: true });
    expect(appCards(view).find((card) => card.id === "jira")!.disconnectable).toBe(true);
    expect(trackerSwitchHold("linear", view)).toMatch(/Remove the stored Jira credential first/);
  });

  it.each([["the string \"true\"", "true"], ["a number", 1], ["false", false]])("drops a stored flag that is %s", async (_name, stored) => {
    const { handler } = serve(ok(storedJira(stored)));
    const view = (await (await handler(request())).json()) as ConnectorsView;
    expect(view.slots[0]!.connectors.find((connector) => connector.id === "jira")).not.toHaveProperty("stored");
    expect(trackerSwitchHold("linear", view)).toBeNull();
  });

  it("refuses anything but GET with a 405 and runs nothing", async () => {
    const { recorder, handler } = serve(ok(REPORT));
    const response = await handler(request("POST"));
    expect(response.status).toBe(405);
    expect(recorder.calls).toHaveLength(0);
  });
});

const post = (path: string, body: unknown, method = "POST") =>
  new Request(`http://127.0.0.1/api/p/${PROJECT}/connectors/${path}`, {
    method,
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });

describe("POST /api/connectors/{test,save,remove}", () => {
  it("tests a token through the store CLI, the token on stdin and never in argv", async () => {
    const { recorder, handler } = serve(ok({ ok: true, as: "acme-org", message: "Sentry took the token", extra: "dropped" }));
    const response = await handler(post("test", { connector: "sentry", token: TOKEN, org: "acme-org" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, as: "acme-org", message: "Sentry took the token" });
    expect(recorder.calls).toHaveLength(1);
    const invocation = recorder.calls[0]!.invocation;
    expect(invocation).toMatchObject({ command: "/bin/bun", args: [STORE, "test", "sentry", "--project", PROJECT], cwd: CONFIG_CHECKOUT, timeoutMs: 30_000 });
    expect(invocation.env).toMatchObject({ RALPH_PROJECT_ID: PROJECT });
    expect(invocation.args.join(" ")).not.toContain(TOKEN);
    expect(JSON.parse(invocation.input!)).toEqual({ token: TOKEN, org: "acme-org" });
  });

  it("saves a token and narrows the report", async () => {
    const { recorder, handler } = serve(ok({ saved: true, as: "acme-org", configured: true, message: "saved" }));
    const response = await handler(post("save", { connector: "sentry", token: TOKEN, project: "acme-web" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: true, as: "acme-org", configured: true, message: "saved" });
    const invocation = recorder.calls[0]!.invocation;
    expect(invocation.args).toEqual([STORE, "save", "sentry", "--project", PROJECT]);
    expect(JSON.parse(invocation.input!)).toEqual({ token: TOKEN, project: "acme-web" });
  });

  it("passes PostHog's project and host to the store on stdin (#163)", async () => {
    const { recorder, handler } = serve(ok({ saved: true, as: "project 4242 on https://eu.posthog.com", configured: false, message: "saved" }));
    const response = await handler(post("save", { connector: "posthog", token: TOKEN, project: "4242", host: " https://eu.posthog.com " }));
    expect(response.status).toBe(200);
    const invocation = recorder.calls[0]!.invocation;
    expect(invocation.args).toEqual([STORE, "save", "posthog", "--project", PROJECT]);
    expect(JSON.parse(invocation.input!)).toEqual({ token: TOKEN, project: "4242", host: "https://eu.posthog.com" });
  });

  it("refuses a host that is not a string", async () => {
    const { recorder, handler } = serve(ok({ ok: true, as: "x", message: "" }));
    const response = await handler(post("test", { connector: "posthog", token: TOKEN, project: "4242", host: 42 }));
    expect(response.status).toBe(400);
    expect(recorder.calls).toHaveLength(0);
  });

  it("removes a stored token with nothing on stdin", async () => {
    const { recorder, handler } = serve(ok({ removed: true }));
    const response = await handler(post("remove", { connector: "sentry" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ removed: true });
    expect(recorder.calls[0]!.invocation.args).toEqual([STORE, "remove", "sentry", "--project", PROJECT]);
    expect(recorder.calls[0]!.invocation.input).toBeUndefined();
  });

  it("answers a refused token with a 200 and the CLI's message, redacted of the token", async () => {
    // The planted-token trick: a vendor error that echoes the token back.
    const { handler } = serve({ status: 1, stdout: JSON.stringify({ ok: false, message: `Sentry refused ${TOKEN}: 401` }), stderr: "" });
    for (const path of ["test", "save"]) {
      const response = await handler(post(path, { connector: "sentry", token: TOKEN }));
      expect(response.status).toBe(200);
      const text = await response.clone().text();
      expect(text).not.toContain(TOKEN);
      expect(await response.json()).toEqual({ ok: false, message: "Sentry refused <redacted>: 401" });
    }
  });

  it("passes Buildkite's retry token and Slack's channel on stdin, trimmed, and drops them when blank (#162)", async () => {
    const RETRY = "bkua_acme_retry_secret";
    const { recorder, handler } = serve(ok({ saved: true, as: "acme-org", configured: true, message: "saved" }));
    await handler(post("save", { connector: "buildkite", token: TOKEN, retryToken: ` ${RETRY} ` }));
    expect(JSON.parse(recorder.calls[0]!.invocation.input!)).toEqual({ token: TOKEN, retryToken: RETRY });
    expect(recorder.calls[0]!.invocation.args.join(" ")).not.toContain(RETRY);
    await handler(post("test", { connector: "slack", token: TOKEN, channel: " C0ACME123 " }));
    expect(JSON.parse(recorder.calls[1]!.invocation.input!)).toEqual({ token: TOKEN, channel: "C0ACME123" });
    await handler(post("test", { connector: "slack", token: TOKEN, channel: "  ", retryToken: "" }));
    expect(JSON.parse(recorder.calls[2]!.invocation.input!)).toEqual({ token: TOKEN });
  });

  it("passes Netlify's site on stdin, trimmed, and never the token in the answer (#164)", async () => {
    const { recorder, handler } = serve(ok({ saved: true, as: "acme-web", configured: false, message: "saved" }));
    const response = await handler(post("save", { connector: "netlify", token: TOKEN, site: " acme-web " }));
    expect(JSON.parse(recorder.calls[0]!.invocation.input!)).toEqual({ token: TOKEN, site: "acme-web" });
    expect(recorder.calls[0]!.invocation.args).toContain("netlify");
    expect(recorder.calls[0]!.invocation.args.join(" ")).not.toContain(TOKEN);
    expect(await response.text()).not.toContain(TOKEN);
    await handler(post("test", { connector: "netlify", token: TOKEN, site: "  " }));
    expect(JSON.parse(recorder.calls[1]!.invocation.input!)).toEqual({ token: TOKEN });
  });

  it("passes Discord's webhook URL as its only field, on stdin and never argv (#165)", async () => {
    const WEBHOOK = `https://discord.com/api/webhooks/123456789012345678/${"a".repeat(68)}`;
    const { recorder, handler } = serve(ok({ saved: true, as: "acme-hook", configured: true, message: "saved" }));
    const response = await handler(post("save", { connector: "discord", token: ` ${WEBHOOK} ` }));
    expect(response.status).toBe(200);
    expect(JSON.parse(recorder.calls[0]!.invocation.input!)).toEqual({ token: WEBHOOK });
    expect(recorder.calls[0]!.invocation.args).toContain("discord");
    expect(recorder.calls[0]!.invocation.args.join(" ")).not.toContain(WEBHOOK);
  });

  it("redacts the retry token a report echoes back, as it does the token (#162)", async () => {
    const RETRY = "bkua_acme_retry_secret";
    const { handler } = serve({ status: 1, stdout: JSON.stringify({ ok: false, message: `Buildkite refused ${RETRY} and ${TOKEN}` }), stderr: "" });
    for (const path of ["test", "save"]) {
      const response = await handler(post(path, { connector: "buildkite", token: TOKEN, retryToken: RETRY }));
      expect(await response.json()).toEqual({ ok: false, message: "Buildkite refused <redacted> and <redacted>" });
    }
  });

  it("redacts the token from a success report too", async () => {
    const { handler } = serve(ok({ ok: true, as: TOKEN, message: `connected with ${TOKEN}` }));
    const text = await (await handler(post("test", { connector: "sentry", token: TOKEN }))).text();
    expect(text).not.toContain(TOKEN);
  });

  it.each([
    ["a usage exit", { status: 64, stdout: "", stderr: "connectors/store: missing --project <id>\nusage: bun connectors/store.ts <test|save|remove>\n" }, "missing --project <id>"],
    ["a silent failure", { status: 1, stdout: "", stderr: "" }, "store.ts <verb> exited 1 without saying why"],
    ["a crash that says why", { status: 1, stdout: "", stderr: "error: EACCES: permission denied\n      at main (/h/connectors/store.ts:1:1)\n" }, "error: EACCES: permission denied"],
    ["a run that never finished", { status: null, stdout: "", stderr: "" }, "store.ts <verb> did not finish"],
    ["garbage on stdout", ok("not json"), "store.ts <verb> answered something other than JSON"],
    ["JSON of the wrong shape", ok({ other: true }), "store.ts <verb> printed an unexpected shape"],
    ["an executor that rejects", { throw: new Error("spawn bun ENOENT") }, "spawn bun ENOENT"],
  ] as const)("answers %s with ok:false and the reason", async (_name, answer, message) => {
    const { handler } = serve(answer as Answer);
    for (const verb of ["test", "save", "remove"]) {
      const response = await handler(post(verb, { connector: "sentry", token: TOKEN }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: false, message: message.replace("<verb>", verb) });
    }
  });

  // Every way a command can answer, each printing the token everywhere it can.
  const LONGER = `${TOKEN}-and-more`;
  const QUOTED = 'acme"quoted\\secret';
  const LINES = "acme-first-line\nacme-second-line";
  it.each([
    ["a refusal", (said: string) => ({ status: 1, stdout: JSON.stringify({ ok: false, message: said }), stderr: said })],
    ["its own line", (said: string) => ({ status: 2, stdout: said, stderr: `connectors/store: refused ${said}` })],
    ["the last line", (said: string) => ({ status: 2, stdout: "", stderr: `progress\n${said}` })],
    ["a heading", (said: string) => ({ status: 2, stdout: "", stderr: `store: refused:\n  - ${said}\n  - ${said}` })],
    ["a printed JSON body", (said: string) => ({ status: 2, stdout: "", stderr: JSON.stringify({ sent: said }) })],
    ["output that is not JSON", (said: string) => ok(said)],
    ["an unexpected shape", (said: string) => ok({ [said]: said })],
    ["a run that never finished", (said: string) => ({ status: null, stdout: said, stderr: said })],
    ["an executor that rejects", (said: string) => ({ throw: new Error(`could not run ${said}`) })],
  ] satisfies [string, (said: string) => Answer][])("never shows a token in a reason, from %s", async (_name, answerWith) => {
    for (const body of [
      { token: TOKEN },
      // One secret inside the other: neither may leave the rest of the longer on show.
      { token: TOKEN, retryToken: LONGER },
      { token: LONGER, retryToken: TOKEN },
      { token: QUOTED },
      { token: LINES },
    ]) {
      const secrets = Object.values(body);
      const { handler } = serve(answerWith(secrets.join(" ")));
      for (const verb of ["test", "save"]) {
        const answer = (await (await handler(post(verb, { connector: "buildkite", ...body }))).json()) as { ok: boolean; message: string };
        expect(answer.ok).toBe(false);
        expect(answer.message).not.toBe("");
        for (const part of ["-and-more", ...secrets, JSON.stringify(QUOTED).slice(1, -1), ...LINES.split("\n")]) {
          expect(answer.message, `${verb} with ${JSON.stringify(body)}`).not.toContain(part);
        }
      }
    }
  });

  it.each([
    ["an unknown connector", "test", { connector: "acme-vendor", token: TOKEN }],
    ["no connector", "remove", {}],
    ["a missing token", "test", { connector: "sentry" }],
    ["an empty token", "save", { connector: "sentry", token: "  " }],
    ["a token that is not a string", "save", { connector: "sentry", token: 42 }],
    ["an over-long token", "save", { connector: "sentry", token: `${TOKEN}${"x".repeat(4096)}` }],
    ["an org that is not a string", "test", { connector: "sentry", token: TOKEN, org: 7 }],
    ["an over-long retry token", "save", { connector: "buildkite", token: "bkua_short", retryToken: `${TOKEN}${"x".repeat(4096)}` }],
    ["a retry token that is not a string", "save", { connector: "buildkite", token: "bkua_short", retryToken: 9 }],
    ["a channel that is not a string", "test", { connector: "slack", token: TOKEN, channel: 5 }],
    ["an over-long channel", "test", { connector: "slack", token: TOKEN, channel: `#${"c".repeat(64)}` }],
    ["a site that is not a string", "test", { connector: "netlify", token: TOKEN, site: 5 }],
    ["an over-long site", "save", { connector: "netlify", token: TOKEN, site: "s".repeat(129) }],
    ["a body that is not an object", "test", [TOKEN]],
  ] as const)("refuses %s with a 400 that never echoes the token, running nothing", async (_name, path, body) => {
    const { recorder, handler } = serve(ok({ ok: true, as: "acme-org", message: "" }));
    const response = await handler(post(path, body));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(TOKEN);
    expect(recorder.calls).toHaveLength(0);
  });

  it.each(["test", "save", "remove"])("refuses GET on %s with a 405 and runs nothing", async (path) => {
    const { recorder, handler } = serve(ok({ removed: true }));
    const response = await handler(post(path, null, "GET"));
    expect(response.status).toBe(405);
    expect(recorder.calls).toHaveLength(0);
  });
});

describe("the environment the Connector CLIs run in (#1269)", () => {
  const CALLS = [
    { call: "the list", ask: () => request() },
    { call: "test", ask: () => post("test", { connector: "discord", token: TOKEN }) },
    { call: "save", ask: () => post("save", { connector: "discord", token: TOKEN }) },
    { call: "remove", ask: () => post("remove", { connector: "discord" }) },
  ];

  // A stale RALPH_PLUGINS would have the list call a chosen Connector not chosen, and the store refuse its Disconnect.
  it.each(CALLS.flatMap((row) => [{ ...row, from: "process.env" }, { ...row, from: "the adapter's env" }]))("never hands $call a RALPH_PLUGINS from $from", async ({ ask, from }) => {
    const inherited = from === "process.env";
    if (inherited) vi.stubEnv("RALPH_PLUGINS", "discord");
    try {
      const { recorder, handler } = serve(ok({}), inherited ? undefined : { RALPH_PLUGINS: "discord" });
      await handler(ask());
      expect(recorder.calls).toHaveLength(1);
      const { cwd, env } = recorder.calls[0]!.invocation;
      expect(cwd).toBe(CONFIG_CHECKOUT);
      expect(env).toMatchObject({ RALPH_STATE_ROOT: ROOT, RALPH_PROJECT: CONFIG_CHECKOUT, RALPH_PROJECT_ID: PROJECT });
      expect(env).not.toHaveProperty("RALPH_PLUGINS");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
