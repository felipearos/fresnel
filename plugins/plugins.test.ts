// @vitest-environment node
/**
 * The plugin host: what a plugin is offered, and what it can never do to a loop.
 *
 * The fake plugins here are real processes run by the real host, because the
 * properties that matter are process properties: a plugin that hangs is
 * killed, one that crashes or answers garbage is recorded against itself, and
 * none of them can hold, stop or fail the caller. A mocked spawn could not
 * show any of that.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  PLUGIN_HEALTH_RELATIVE_PATH,
  availablePlugins,
  enabledPlugins,
  eventFromFlags,
  healthLine,
  hostPluginsPath,
  offer,
  offerEvents,
  parsePluginHealth,
  parsePluginList,
  pluginsForHook,
  readHostPlugins,
  runPlugin,
} from "./plugins";
import { DISABLE_REPAIR, repair, runDoctor } from "./plugin-doctor";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs plugin hooks through bash and bun");

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

interface Host {
  root: string;
  dir: string;
  env: Record<string, string>;
  /** The scratch `XDG_CONFIG_HOME`, so no test reads the operator's own list. */
  config: string;
  /** Write a project config that turns these plugins on. */
  project: (plugins: string[]) => void;
  /** Write the host's list: a value as JSON, or a string as it is. Returns its path. */
  hostList: (value: unknown) => string;
  /** Write `plugins/<name>/plugin.ts` with this body. */
  plugin: (name: string, body: string) => void;
  /** What the plugin wrote to its marker file, one line per invocation. */
  seen: (name: string) => string[];
  health: () => ReturnType<typeof parsePluginHealth>;
}

function host(label: string): Host {
  const root = mkdtempSync(join(tmpdir(), `ralph-plugins-${label}-`));
  scratch.push(root);
  const dir = join(root, "plugins");
  mkdirSync(join(root, ".ralph", "logs"), { recursive: true });
  mkdirSync(dir);
  const config = join(root, "xdg");
  return {
    root,
    dir,
    config,
    project: (plugins) =>
      writeFileSync(
        join(root, ".ralph", "config.json"),
        JSON.stringify({
          repo: "o/r",
          owner: "o",
          baseBranch: "main",
          displayName: "P",
          secrets: { runner: "none", withhold: [] },
          refuseFiles: [],
          envCheck: [],
          requiredChecks: [],
          gates: {},
          promptFragment: ".ralph/prompt.md",
          coderFragment: ".ralph/coder.md",
          plan: ".ralph/plan.md",
          journal: { dir: "journal" },
          loops: ["ralph"],
          plugins,
        }),
      ),
    hostList: (value) => {
      const path = join(config, "ralph", "plugins.json");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
      return path;
    },
    env: { XDG_CONFIG_HOME: config, PATH: process.env.PATH ?? "", RALPH_PLUGINS_DIR: dir, RALPH_STATE_ROOT: root, RALPH_RUN_ID: "run-1" },
    plugin: (name, body) => {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "plugin.ts"), body);
    },
    seen: (name) => {
      const path = join(root, `${name}.seen`);
      return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
    },
    health: () => {
      const path = join(root, PLUGIN_HEALTH_RELATIVE_PATH);
      return existsSync(path) ? parsePluginHealth(readFileSync(path, "utf8")) : null;
    },
  };
}

/** A plugin that appends `<hook> <stdin>` to `<root>/<name>.seen`, then answers. */
const recording = (name: string, answer = '{"ok":true}', extra = ""): string =>
  [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'const input = readFileSync(0, "utf8");',
    `appendFileSync(process.env.RALPH_STATE_ROOT + "/${name}.seen", process.argv[2] + " " + input.replace(/\\n/g, " ") + "\\n");`,
    extra,
    `console.log('noise a loop must never see');`,
    `console.log(${JSON.stringify(answer)});`,
  ].join("\n");

const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim() || "bun";
const cli = (h: Host, args: string[], env: Record<string, string> = {}) =>
  spawnSync(BUN, [join(dirname(__dirname), "plugins/plugins.ts"), ...args], {
    encoding: "utf8",
    cwd: h.root,
    env: { ...process.env, ...h.env, RALPH_LOOP_NAME: "ralph", ...env },
    timeout: 30_000,
  });

describe("which plugins are enabled", () => {
  it("is none by default", () => {
    const h = host("default");
    h.plugin("board", recording("board"));
    expect(enabledPlugins(h.root, { XDG_CONFIG_HOME: h.config, RALPH_PLUGINS_DIR: h.dir }).names).toEqual([]);
  });

  it("is what the project turned on", () => {
    const h = host("project");
    h.plugin("board", recording("board"));
    h.project(["board"]);
    expect(enabledPlugins(h.root, { XDG_CONFIG_HOME: h.config, RALPH_PLUGINS_DIR: h.dir })).toMatchObject({
      names: ["board"],
      source: "project",
    });
    // The per-run override wins, in both directions: an empty one turns the
    // project's plugins off for this run.
    expect(enabledPlugins(h.root, { RALPH_PLUGINS_DIR: h.dir, RALPH_PLUGINS: "" }).names).toEqual([]);
  });

  it("takes a per-run override, and names what it could not find", () => {
    const h = host("override");
    h.plugin("board", recording("board"));
    expect(enabledPlugins(h.root, { RALPH_PLUGINS_DIR: h.dir, RALPH_PLUGINS: "board, ghost" })).toEqual({
      names: ["board"],
      unknown: ["ghost"],
      source: "run",
    });
  });

  it("parses a list the way an operator types one", () => {
    expect(parsePluginList(" a,b  c,,a ")).toEqual(["a", "b", "c"]);
    expect(parsePluginList("none")).toEqual([]);
  });

  it("finds plugins by directory, and only well-named ones", () => {
    const h = host("available");
    h.plugin("board", recording("board"));
    h.plugin("Bad Name", recording("bad"));
    mkdirSync(join(h.dir, "empty"));
    expect(availablePlugins(h.dir)).toEqual(["board"]);
  });
});

describe("offering a hook", () => {
  it("makes no subprocess at all when nothing is enabled", () => {
    const h = host("none");
    h.plugin("board", recording("board"));
    expect(offer(h.root, "on-event", { events: [] }, { env: h.env })).toEqual([]);
    expect(h.seen("board")).toEqual([]);
    expect(h.health()).toBeNull();
  });

  it("hands the payload to every enabled plugin and records it healthy", () => {
    const h = host("ok");
    h.plugin("board", recording("board"));
    const results = offer(h.root, "on-event", { events: [{ name: "iteration-start" }] }, {
      env: { ...h.env, RALPH_PLUGINS: "board" },
    });
    expect(results).toEqual([{ plugin: "board", ran: true, ok: true, why: null }]);
    const seen = h.seen("board");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^on-event /);
    expect(JSON.parse(seen[0]!.slice("on-event ".length))).toMatchObject({
      hook: "on-event",
      events: [{ name: "iteration-start" }],
    });
    expect(h.health()?.plugins.board?.hooks["on-event"]).toMatchObject({ ok: true, why: null });
    expect(h.health()?.plugins.board?.degraded).toBeNull();
  });

  it("kills a plugin that hangs, records it degraded, and backs off from it", () => {
    const h = host("hang");
    h.plugin("slow", recording("slow", '{"ok":true}', "await new Promise((r) => setTimeout(r, 60_000));"));
    const env = { ...h.env, RALPH_PLUGINS: "slow", RALPH_PLUGIN_TIMEOUT_SECONDS: "1" };
    const started = Date.now();
    const [result] = offer(h.root, "on-event", { events: [] }, { env });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({ plugin: "slow", ran: true, ok: false });
    expect(result?.why).toMatch(/timed out/);
    const health = h.health()?.plugins.slow;
    expect(health?.degraded?.why).toMatch(/timed out/);
    expect(health?.degraded?.retryAt).not.toBeNull();

    // Inside the back-off it is not run again, so a hung plugin costs one
    // timeout per window rather than one per event.
    const before = h.seen("slow").length;
    expect(offer(h.root, "on-event", { events: [] }, { env })).toEqual([
      { plugin: "slow", ran: false, ok: false, why: expect.stringMatching(/backing off/) },
    ]);
    expect(h.seen("slow")).toHaveLength(before);
  });

  it("still offers the loop's ending to a plugin it is backing off from", () => {
    const h = host("urgent");
    h.plugin("board", recording("board"));
    const env = { ...h.env, RALPH_PLUGINS: "board" };
    const future = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      join(h.root, PLUGIN_HEALTH_RELATIVE_PATH),
      JSON.stringify({
        version: 1,
        plugins: {
          board: { hooks: {}, degraded: { hook: "on-event", why: "timed out", at: future, retryAt: future } },
        },
      }),
    );
    expect(offer(h.root, "on-event", { events: [] }, { env })[0]?.ran).toBe(false);
    expect(offer(h.root, "on-event", { events: [] }, { env, urgent: true })[0]).toMatchObject({ ran: true, ok: true });
    // Answering again clears the back-off.
    expect(h.health()?.plugins.board?.degraded).toBeNull();
  });

  it("records a crash and a garbage answer against the plugin, never the caller", () => {
    const h = host("crash");
    h.plugin("crash", 'throw new Error("boom");');
    h.plugin("garbage", 'console.log("{not json");');
    h.plugin("silent", "");
    const env = { ...h.env, RALPH_PLUGINS: "crash garbage silent" };
    const results = offer(h.root, "notify", { alert: {} }, { env });
    expect(results.map((row) => [row.plugin, row.ok])).toEqual([
      ["crash", false],
      ["garbage", false],
      ["silent", false],
    ]);
    expect(results[0]?.why).toMatch(/exited 1/);
    expect(results[1]?.why).toMatch(/not a hook answer/);
    expect(results[2]?.why).toMatch(/not a hook answer/);
    const health = h.health()!;
    for (const name of ["crash", "garbage", "silent"]) {
      expect(health.plugins[name]?.degraded?.hook).toBe("notify");
      // Fast failures cost the loop nothing, so they are not backed off from.
      expect(health.plugins[name]?.degraded?.retryAt).toBeNull();
    }
  });

  it("goes by how a plugin ended when it never read its input, not by the failed write (#806)", () => {
    const h = host("unread");
    h.plugin("crash", "process.exit(7);");
    h.plugin("killed", 'process.kill(process.pid, "SIGTERM"); setInterval(() => {}, 1000);');
    h.plugin("fine", `console.log('{"ok":true}');`);
    const env = { ...h.env, RALPH_PLUGINS: "crash killed fine" };
    // More than any pipe buffer holds, so the write cannot finish and always
    // fails once the plugin is gone.
    const results = offer(h.root, "notify", { alert: { body: "x".repeat(4 * 1024 * 1024) } }, { env });
    expect(results.map((row) => [row.plugin, row.ok, row.why])).toEqual([
      ["crash", false, "notify exited 7"],
      ["killed", false, "notify exited SIGTERM"],
      ["fine", true, null],
    ]);
    expect(h.health()?.plugins.fine?.degraded).toBeNull();
  });

  it("still says a plugin could not run when it never started, or timed out, with input it did not read", () => {
    const h = host("unstarted");
    h.plugin("hang", "setInterval(() => {}, 1000);");
    const payload = { alert: { body: "x".repeat(4 * 1024 * 1024) } };
    // A working directory that does not exist fails the spawn itself.
    const unstarted = runPlugin(join(h.root, "missing"), "hang", "notify", payload, h.env, 30_000);
    expect(unstarted).toMatchObject({ ok: false, why: "notify could not run (ENOENT)", slow: false });
    const late = runPlugin(h.root, "hang", "notify", payload, h.env, 1000);
    expect(late).toMatchObject({ ok: false, why: "notify timed out after 1s", slow: true });
  });

  it("still hands an alert to the second notify plugin when the first fails (several chat Connectors, ADR 0001)", () => {
    const h = host("fan-out");
    h.plugin("first", 'throw new Error("webhook refused");');
    h.plugin("second", recording("second"));
    const env = { ...h.env, RALPH_PLUGINS: "first second" };
    const results = offer(h.root, "notify", { alert: { kind: "ticket-blocked" } }, { env });
    expect(results.map((row) => [row.plugin, row.ran, row.ok])).toEqual([
      ["first", true, false],
      ["second", true, true],
    ]);
    const seen = h.seen("second");
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0]!.slice("notify ".length))).toMatchObject({ hook: "notify", alert: { kind: "ticket-blocked" } });
  });

  it("backs off from a plugin that fails slowly, not only one that times out", () => {
    const h = host("slow-fail");
    h.plugin("sluggish", 'await new Promise((r) => setTimeout(r, 1_500)); console.log(\'{"ok":false,"why":"late and wrong"}\');');
    const env = { ...h.env, RALPH_PLUGINS: "sluggish", RALPH_PLUGIN_SLOW_SECONDS: "1" };
    expect(offer(h.root, "on-event", { events: [] }, { env })[0]).toMatchObject({ ran: true, ok: false });
    expect(h.health()?.plugins.sluggish?.degraded?.retryAt).not.toBeNull();
    expect(offer(h.root, "on-event", { events: [] }, { env })[0]?.ran).toBe(false);
  });

  it("offers a settled control command even to a plugin it is backing off from", () => {
    const h = host("control-urgent");
    h.plugin("board", recording("board"));
    const env = { ...h.env, RALPH_PLUGINS: "board" };
    const future = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      join(h.root, PLUGIN_HEALTH_RELATIVE_PATH),
      JSON.stringify({ version: 1, plugins: { board: { hooks: {}, degraded: { hook: "on-event", why: "timed out", at: future, retryAt: future } } } }),
    );
    const event = { name: "control", at: "T", run: "run-1", loop: "ralph", session: null, pid: null };
    expect(offerEvents(h.root, [event], env)[0]?.ran).toBe(false);
    expect(offerEvents(h.root, [{ ...event, control: { command: "stop" } }], env)[0]?.ran).toBe(true);
  });

  it("records a plugin's own degraded answer with its reason", () => {
    const h = host("says");
    h.plugin("board", recording("board", '{"ok":false,"why":"board unreachable"}'));
    const [result] = offer(h.root, "inbox", {}, { env: { ...h.env, RALPH_PLUGINS: "board" } });
    expect(result).toMatchObject({ ok: false, why: "board unreachable" });
    expect(healthLine(h.health(), ["board"])).toContain("board degraded (inbox) — board unreachable");
  });

  it("records a plugin that is enabled but not installed", () => {
    const h = host("ghost");
    const [result] = offer(h.root, "on-event", { events: [] }, { env: { ...h.env, RALPH_PLUGINS: "ghost" } });
    expect(result).toMatchObject({ plugin: "ghost", ran: false, ok: false });
    expect(h.health()?.plugins.ghost?.degraded?.why).toMatch(/not installed/);
  });
});

describe("the CLI a supervisor calls", () => {
  it("hands a recorded event over, prints nothing, and exits 0 whatever the plugin did", () => {
    const h = host("cli");
    h.plugin("board", recording("board"));
    h.plugin("crash", 'process.exit(7);');
    const ran = cli(h, ["event", "--event", "iteration-start", "--stage", "iteration", "--iteration", "2", "--max", "5"], {
      RALPH_PLUGINS: "board crash",
      RALPH_SESSION_ID: "sess-1",
    });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toBe("");
    const input = JSON.parse(h.seen("board")[0]!.slice("on-event ".length));
    expect(input.events).toEqual([
      expect.objectContaining({
        name: "iteration-start",
        stage: "iteration",
        iteration: 2,
        max: 5,
        run: "run-1",
        loop: "ralph",
        session: "sess-1",
      }),
    ]);
    expect(h.health()?.plugins.crash?.degraded?.why).toMatch(/exited 7/);
  });

  it("does not hand over an event the durable record refused", () => {
    expect(eventFromFlags(["--event", "x", "--stage", "nonsense"], {}, "ralph")).toBeNull();
    expect(eventFromFlags(["--event", "x", "--stop", "maybe"], {}, "ralph")).toBeNull();
    expect(eventFromFlags(["--stage", "iteration"], {}, "ralph")).toBeNull();
  });

  it("ends a pulse watcher at once when nothing is enabled", () => {
    const h = host("pulse");
    const ran = cli(h, ["pulse", "--watch"], { RALPH_SUPERVISOR_PID: String(process.pid) });
    expect(ran.status).toBe(0);
    expect(ran.signal).toBeNull();
  });

  it("does not pulse for a supervisor that is gone", () => {
    // A pulse cannot prove a loop is alive once its supervisor is gone, so it
    // must not say one is: no pid is the same answer as a dead one.
    const h = host("pulse-dead");
    h.plugin("board", recording("board"));
    for (const pid of ["", String(2 ** 22)]) {
      const ran = cli(h, ["pulse", "--watch"], { RALPH_PLUGINS: "board", RALPH_SUPERVISOR_PID: pid });
      expect(ran.status).toBe(0);
    }
    expect(h.seen("board")).toEqual([]);

    // A live one is pulsed, as an ordinary `on-event`.
    cli(h, ["pulse"], { RALPH_PLUGINS: "board", RALPH_SUPERVISOR_PID: String(process.pid) });
    const pulse = JSON.parse(h.seen("board")[0]!.slice("on-event ".length));
    expect(pulse.events).toEqual([expect.objectContaining({ name: "pulse", run: "run-1", pid: process.pid })]);
  });

  it("says which plugins are on, and how they are", () => {
    const h = host("status");
    h.plugin("board", recording("board"));
    expect(cli(h, ["status", "--line"]).stdout.trim()).toBe("Plugins: none enabled");
    cli(h, ["event", "--event", "supervisor-start"], { RALPH_PLUGINS: "board" });
    expect(cli(h, ["status", "--line"], { RALPH_PLUGINS: "board" }).stdout.split("\n")[0]).toBe("Plugins: board ok");
    // A plugin's own panel lines, under the health line.
    h.plugin("panel", 'if (process.argv[2] === "status") console.log("panel: showing run 7");');
    expect(cli(h, ["status", "--line"], { RALPH_PLUGINS: "panel" }).stdout).toBe("Plugins: panel ok\n  panel: showing run 7\n");
  });
});

describe("the host's list (#868)", () => {
  const list = (...plugins: string[]) => ({ version: 1, plugins });
  const MALFORMED: [string, unknown][] = [
    ["not JSON", "{nope"],
    ["empty", ""],
    ["an array", ["pager"]],
    ["null", null],
    ["another version", { version: 2, plugins: ["pager"] }],
    ["no version", { plugins: ["pager"] }],
    ["a name for a list", { version: 1, plugins: "pager" }],
    ["one bad name among good ones", list("pager", "../escape")],
    ["a name that is not text", { version: 1, plugins: ["pager", 7] }],
  ];

  it("lives in the host's config folder", () => {
    expect(hostPluginsPath({ XDG_CONFIG_HOME: "/x" })).toBe("/x/ralph/plugins.json");
    expect(hostPluginsPath({ XDG_CONFIG_HOME: " " })).toMatch(/\/\.config\/ralph\/plugins\.json$/);
  });

  it("gives a plugin only it names the alerts, and nothing else", () => {
    const h = host("host-only");
    h.plugin("pager", recording("pager"));
    h.hostList(list("pager", "pager", "ghost"));
    const enabled = enabledPlugins(h.root, h.env);
    expect(enabled).toEqual({ names: ["pager"], unknown: ["ghost"], source: "default", hostOnly: ["pager", "ghost"], hostWhy: null });
    expect(pluginsForHook(enabled, "on-event")).toEqual({ names: [], unknown: [] });
    expect(pluginsForHook(enabled, "notify")).toEqual({ names: ["pager"], unknown: ["ghost"] });

    expect(offer(h.root, "on-event", { events: [] }, { env: h.env, urgent: true })).toEqual([]);
    expect(offer(h.root, "inbox", {}, { env: h.env })).toEqual([]);
    expect(h.seen("pager")).toEqual([]);
    expect(h.health()).toBeNull();

    expect(offer(h.root, "notify", { alert: {} }, { env: h.env })).toEqual([
      { plugin: "ghost", ran: false, ok: false, why: expect.stringMatching(/not installed/) },
      { plugin: "pager", ran: true, ok: true, why: null },
    ]);
    expect(h.seen("pager")).toHaveLength(1);
    expect(h.seen("pager")[0]).toMatch(/^notify /);
  });

  it("starts no pulse for a plugin only it names", () => {
    const h = host("host-pulse");
    h.plugin("pager", recording("pager"));
    h.hostList(list("pager"));
    const ran = cli(h, ["pulse", "--watch"], { RALPH_SUPERVISOR_PID: String(process.pid) });
    expect(ran.status).toBe(0);
    expect(ran.signal).toBeNull();
    expect(h.seen("pager")).toEqual([]);
  });

  it("leaves a plugin in both lists the project's: every hook, once per alert", () => {
    const h = host("host-both");
    h.plugin("board", recording("board"));
    h.plugin("pager", recording("pager"));
    h.project(["board"]);
    h.hostList(list("pager", "board"));
    expect(enabledPlugins(h.root, h.env)).toMatchObject({ names: ["board", "pager"], source: "project", hostOnly: ["pager"] });
    offer(h.root, "notify", { alert: {} }, { env: h.env });
    offer(h.root, "on-event", { events: [] }, { env: h.env });
    offer(h.root, "inbox", {}, { env: h.env });
    expect(h.seen("board").map((line) => line.split(" ")[0])).toEqual(["notify", "on-event", "inbox"]);
    expect(h.seen("pager").map((line) => line.split(" ")[0])).toEqual(["notify"]);
  });

  it("is ignored whenever RALPH_PLUGINS is set, valid or not", () => {
    const h = host("host-override");
    h.plugin("board", recording("board"));
    h.plugin("pager", recording("pager"));
    for (const value of [list("pager"), "{nope"]) {
      h.hostList(value);
      expect(enabledPlugins(h.root, { ...h.env, RALPH_PLUGINS: "" })).toEqual({ names: [], unknown: [], source: "run" });
      expect(enabledPlugins(h.root, { ...h.env, RALPH_PLUGINS: "board" })).toEqual({ names: ["board"], unknown: [], source: "run" });
      expect(cli(h, ["status", "--line"], { RALPH_PLUGINS: "" }).stdout).toBe("Plugins: none enabled\n");
    }
  });

  it("is added to the project's list as the run started with it", () => {
    const h = host("host-started");
    for (const name of ["board", "extra", "pager"]) h.plugin(name, recording(name));
    h.project(["board"]);
    h.hostList(list("pager"));
    const started = (value: string) => enabledPlugins(h.root, { ...h.env, RALPH_PROJECT_PLUGINS: value });
    expect(started("extra board")).toMatchObject({ names: ["extra", "board", "pager"], source: "project", hostOnly: ["pager"] });
    expect(started("")).toMatchObject({ names: ["pager"], source: "default", hostOnly: ["pager"] });
    expect(started("pager")).toMatchObject({ names: ["pager"], source: "project", hostOnly: [] });
  });

  it("still counts when the project's config is broken", () => {
    const h = host("host-broken-project");
    h.plugin("pager", recording("pager"));
    h.hostList(list("pager"));
    writeFileSync(join(h.root, ".ralph", "config.json"), "{nope");
    expect(enabledPlugins(h.root, h.env)).toMatchObject({ names: ["pager"], source: "default", hostOnly: ["pager"] });
  });

  it("costs only its own names when it is missing, malformed or unreadable, or names a plugin nobody installed", () => {
    const h = host("host-broken");
    h.plugin("board", recording("board"));
    h.plugin("pager", recording("pager"));
    h.project(["board"]);
    let alerts = 0;
    const delivers = (status: string): void => {
      expect(readHostPlugins(h.env).status).toBe(status);
      expect(offer(h.root, "notify", { alert: {} }, { env: h.env })).toContainEqual({ plugin: "board", ran: true, ok: true, why: null });
      alerts += 1;
      // Alerts only: `status` runs the plugin too, for its panel.
      expect(h.seen("board").filter((line) => line.startsWith("notify "))).toHaveLength(alerts);
      expect(h.seen("pager")).toEqual([]);
    };
    delivers("missing");
    for (const [label, value] of MALFORMED) {
      const path = h.hostList(value);
      const read = readHostPlugins(h.env);
      expect(read, label).toMatchObject({ names: [], status: "malformed" });
      expect(read.why, label).toContain(path);
      expect(read.why, label).not.toContain("\n");
      delivers("malformed");
    }
    const broken = cli(h, ["status", "--line"]);
    expect(broken.status).toBe(0);
    expect(broken.stdout.split("\n")[0]).toBe("Plugins: board ok");
    expect(broken.stdout.split("\n")[1]).toMatch(/^ {2}the host's plugin list .* is malformed/);

    const path = h.hostList(list("ghost"));
    delivers("ok");
    expect(cli(h, ["enabled"])).toMatchObject({ status: 0, stdout: "board\n" });

    rmSync(path);
    mkdirSync(path);
    delivers("unreadable");
    expect(cli(h, ["status"])).toMatchObject({ status: 0, stdout: expect.stringContaining("is unreadable: not a regular file") });
  });

  it("does not wait on a FIFO in its place", () => {
    const h = host("host-fifo");
    const path = h.hostList("");
    rmSync(path);
    expect(spawnSync("mkfifo", [path]).status).toBe(0);
    const ran = cli(h, ["enabled"]);
    expect(ran.signal).toBeNull();
    expect(ran).toMatchObject({ status: 0, stdout: "\n", stderr: expect.stringContaining("is unreadable") });
  });

  it("is edited one name at a time, keeping the others and their order", () => {
    const h = host("host-edit");
    for (const name of ["board", "pager"]) h.plugin(name, recording(name));
    const path = hostPluginsPath(h.env);
    const read = (): unknown => JSON.parse(readFileSync(path, "utf8"));
    const run = (...args: string[]): string => {
      const ran = cli(h, args);
      expect(ran).toMatchObject({ status: 0, stderr: "" });
      expect(ran.stdout.trim().split("\n")).toHaveLength(1);
      expect(ran.stdout).toContain(path);
      return ran.stdout;
    };

    expect(run("host-remove", "pager")).toContain("nothing changed");
    expect(existsSync(path)).toBe(false);
    expect(run("host-add", "pager")).toContain("added 'pager'");
    expect(read()).toEqual(list("pager"));
    expect(run("host-add", "pager")).toContain("nothing changed");
    expect(read()).toEqual(list("pager"));

    // A listed plugin that is not installed here is kept, and can be taken out.
    h.hostList(list("zeta", "pager", "alpha"));
    run("host-add", "board");
    expect(read()).toEqual(list("zeta", "pager", "alpha", "board"));
    expect(run("host-add", "zeta")).toContain("nothing changed");
    expect(run("host-remove", "pager")).toContain("removed 'pager'");
    expect(run("host-remove", "pager")).toContain("nothing changed");
    run("host-remove", "zeta");
    expect(read()).toEqual(list("alpha", "board"));
  });

  it("is edited where it points when it is a symlink", () => {
    const h = host("host-symlink");
    h.plugin("pager", recording("pager"));
    const path = h.hostList("");
    const target = join(h.root, "dotfiles.json");
    writeFileSync(target, JSON.stringify(list()));
    rmSync(path);
    symlinkSync(target, path);
    expect(cli(h, ["host-add", "pager"]).status).toBe(0);
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(list("pager"));

    // A link made before its file: the first add creates the file it names.
    rmSync(target);
    expect(cli(h, ["host-add", "pager"]).status).toBe(0);
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(list("pager"));
  });

  it("refuses an edit it cannot make safely, says why, and leaves the file alone", () => {
    const h = host("host-refuse");
    h.plugin("pager", recording("pager"));
    const refused = (args: string[], why: RegExp): void => {
      const ran = cli(h, args);
      expect(ran).toMatchObject({ status: 1, stdout: "" });
      expect(ran.stderr).toMatch(why);
    };
    refused(["host-add", "ghost"], /not installed/);
    expect(existsSync(hostPluginsPath(h.env))).toBe(false);

    const good = '{ "version": 1,   "plugins": ["pager"] }';
    const path = h.hostList(good);
    refused(["host-add", "ghost"], /not installed/);
    refused(["host-add", "Bad Name"], /not a plugin name/);
    refused(["host-add"], /usage/);
    refused(["host-remove"], /usage/);
    expect(readFileSync(path, "utf8")).toBe(good);

    const broken = '{"version":1,"plugins":["pager","Bad Name"]}';
    h.hostList(broken);
    refused(["host-add", "pager"], /malformed/);
    refused(["host-remove", "pager"], /malformed/);
    expect(readFileSync(path, "utf8")).toBe(broken);

    rmSync(path);
    mkdirSync(path);
    refused(["host-add", "pager"], /unreadable/);
    refused(["host-remove", "pager"], /unreadable/);
  });

  it("reports a write that failed", () => {
    const h = host("host-write");
    h.plugin("pager", recording("pager"));
    // `ralph` dangles into a folder that is not there: the list reads as
    // missing, and creating its folder fails, whoever runs the test.
    mkdirSync(h.config);
    symlinkSync(join(h.root, "nowhere", "ralph"), join(h.config, "ralph"));
    const ran = cli(h, ["host-add", "pager"]);
    expect(ran).toMatchObject({ status: 1, stdout: "" });
    expect(ran.stderr).toMatch(/^host-add: /);
  });

  it("is named wherever the enabled list is shown", () => {
    const h = host("host-shown");
    h.plugin("board", 'if (process.argv[2] === "status") console.log("board: panel");');
    h.plugin("pager", recording("pager"));
    h.project(["board"]);

    // No list on this host: the form every loop prints at start is unchanged.
    expect(cli(h, ["status", "--line"]).stdout).toBe("Plugins: board ok\n  board: panel\n");
    expect(cli(h, ["status"]).stdout).toMatch(
      /^Plugins: board ok\n {2}board: panel\n {2}from \.ralph\/config\.json: board\n {2}the host's plugin list .* is missing\n$/,
    );

    const path = h.hostList(list());
    expect(cli(h, ["status", "--line"]).stdout).toBe("Plugins: board ok\n  board: panel\n");

    h.hostList(list("board", "pager"));
    expect(cli(h, ["status", "--line"]).stdout.split("\n").slice(0, 3)).toEqual([
      "Plugins: board ok; pager ok",
      `  from the host's ${path}, notify only: pager`,
      "  board: panel",
    ]);
    const full = cli(h, ["status"]).stdout;
    expect(full).toContain("  from .ralph/config.json: board\n");
    expect(full).toContain(`  from the host's ${path}: board (already the project's), pager (notify only)\n`);
    expect(JSON.parse(cli(h, ["status", "--json"]).stdout).enabled).toEqual({
      names: ["board", "pager"],
      unknown: [],
      source: "project",
      hostOnly: ["pager"],
      hostWhy: null,
    });

    const enabled = cli(h, ["enabled"]);
    expect(enabled.stdout).toBe("board pager\n");
    expect(enabled.stderr).toContain("from .ralph/config.json: board");
    expect(enabled.stderr).toContain("pager (notify only)");
    const run = cli(h, ["enabled"], { RALPH_PLUGINS: "board" });
    expect(run.stdout).toBe("board\n");
    expect(run.stderr).toBe("from RALPH_PLUGINS for this run: board\n");
    expect(cli(h, ["status"], { RALPH_PLUGINS: "board" }).stdout).toContain("  from RALPH_PLUGINS for this run: board\n");
  });

  it("is in the doctor's list, and named by the repair that turns a plugin off", () => {
    const h = host("host-doctor");
    const check = {
      id: "reach",
      label: "Reach",
      status: "fail",
      detail: "no answer",
      repairs: [{ id: DISABLE_REPAIR, label: "Turn it off", default: false }],
    };
    h.plugin("pager", `console.log(${JSON.stringify(JSON.stringify({ ok: true, title: "Pager", checks: [check] }))});`);
    const path = h.hostList(list("pager"));
    const off = (env: Record<string, string> = {}) =>
      repair(h.root, "pager", "reach", DISABLE_REPAIR, { env: { ...h.env, ...env } }).step;

    expect(runDoctor(h.root, [], h.env)).toMatchObject({ enabled: ["pager"], plugins: [{ plugin: "pager", supported: true }] });

    // Only the host's, whether the project's config is absent or fine.
    for (const prepare of [() => {}, () => h.project([])]) {
      prepare();
      const step = off();
      expect(step.result).toBe("not-repairable");
      expect(step.why).toContain(path);
      expect(step.why).toContain("plugins.ts host-remove pager");
      expect(step.why).not.toContain("RALPH_PLUGINS");
    }
    expect(off({ RALPH_PLUGINS: "pager" }).why).toContain("RALPH_PLUGINS");
    // Out of the config since the loop started, and not the host's either.
    const started = off({ RALPH_PROJECT_PLUGINS: "pager", XDG_CONFIG_HOME: join(h.root, "no-list") });
    expect(started).toMatchObject({ result: "not-repairable", why: expect.stringContaining("this loop started with it") });

    // In both: out of the project's, and the host's part is said to remain.
    h.project(["pager"]);
    const both = off();
    expect(both.result).toBe("repaired");
    expect(both.why).toContain(path);
    expect(both.why).toContain("alerts");
    expect(JSON.parse(readFileSync(join(h.root, ".ralph", "config.json"), "utf8"))).not.toHaveProperty("plugins");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(list("pager"));
  });
});
