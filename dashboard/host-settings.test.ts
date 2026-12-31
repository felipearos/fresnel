import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Env } from "./contracts";
import { canonicalTimeZone, HostSettingsError, hostSettingsFile, readHostSettings, writeHostSettings } from "./host-settings";
import { ProjectRegistryError } from "./projects";
import { createHandler, type HandlerOptions } from "./server";

const PATH = "/api/host-settings";

let dir: string;
let env: Env;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "host-settings-"));
  env = { XDG_CONFIG_HOME: dir, HOME: "/nonexistent-home" };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const store = (text: string): void => {
  const file = hostSettingsFile(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const post = (body: string): Request =>
  new Request(`http://127.0.0.1${PATH}`, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
  });

describe("hostSettingsFile", () => {
  it("honours XDG_CONFIG_HOME", () => {
    expect(hostSettingsFile({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/acme" })).toBe("/xdg/ralph/host-settings.json");
  });

  it("falls back to HOME/.config", () => {
    expect(hostSettingsFile({ HOME: "/home/acme" })).toBe("/home/acme/.config/ralph/host-settings.json");
    expect(hostSettingsFile({ XDG_CONFIG_HOME: "  ", HOME: "/home/acme" })).toBe("/home/acme/.config/ralph/host-settings.json");
  });
});

describe("canonicalTimeZone", () => {
  it("accepts a known zone and rejects the rest", () => {
    expect(canonicalTimeZone("America/Santiago")).toBe("America/Santiago");
    expect(canonicalTimeZone("Mars/Olympus")).toBeNull();
    expect(canonicalTimeZone("")).toBeNull();
    expect(canonicalTimeZone(42)).toBeNull();
    expect(canonicalTimeZone(null)).toBeNull();
  });
});

describe("readHostSettings", () => {
  it("reads a missing file as Automatic", () => {
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("reads corrupt JSON as Automatic", () => {
    store("{not json");
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("reads a wrong version as Automatic", () => {
    store(JSON.stringify({ version: 2, timeZone: "America/Santiago" }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("reads a stored unknown zone as Automatic", () => {
    store(JSON.stringify({ version: 1, timeZone: "Mars/Olympus" }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("reads a file from before loopMemory as the default limit", () => {
    store(JSON.stringify({ version: 1, timeZone: "America/Santiago" }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
  });

  it.each<[string, unknown]>([
    ["a high below the range", { high: "9%", swap: "25%" }],
    ["a swap above the range", { high: "50%", swap: "101%" }],
    ["a missing swap", { high: "50%" }],
    ["an unknown word", "on"],
    ["a number", 50],
    ["an array", ["50%", "25%"]],
  ])("reads %s as the default limit and keeps the zone", (_what, loopMemory) => {
    store(JSON.stringify({ version: 1, timeZone: "America/Santiago", loopMemory }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
  });

  it("keeps a good loopMemory beside an unknown zone", () => {
    store(JSON.stringify({ version: 1, timeZone: "Mars/Olympus", loopMemory: { high: "12G", swap: "0G" } }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: { high: "12G", swap: "0G" }, ticketApps: true });
  });
});

describe("writeHostSettings", () => {
  it("round-trips a zone and Automatic", () => {
    expect(writeHostSettings(env, { timeZone: "America/Santiago" })).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
    expect(JSON.parse(readFileSync(hostSettingsFile(env), "utf8"))).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });

    expect(writeHostSettings(env, { timeZone: null })).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("refuses an unknown zone and leaves the file as it was", () => {
    writeHostSettings(env, { timeZone: "America/Santiago" });
    const before = readFileSync(hostSettingsFile(env), "utf8");
    expect(() => writeHostSettings(env, { timeZone: "Mars/Olympus" })).toThrow(HostSettingsError);
    expect(readFileSync(hostSettingsFile(env), "utf8")).toBe(before);
  });

  it("changes only the field it is given", () => {
    const loopMemory = { high: "60%", swap: "10%" };
    writeHostSettings(env, { loopMemory });
    expect(writeHostSettings(env, { timeZone: "America/Santiago" })).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory, ticketApps: true });
    expect(writeHostSettings(env, { loopMemory: "off" })).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: "off", ticketApps: true });
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: "off", ticketApps: true });
  });

  it("resets the limit on an explicit null", () => {
    writeHostSettings(env, { timeZone: "America/Santiago", loopMemory: "off" });
    expect(writeHostSettings(env, { loopMemory: null })).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
    expect(readHostSettings(env).loopMemory).toBeNull();
  });

  it("refuses a limit out of range, saying why, and leaves the file as it was", () => {
    writeHostSettings(env, { loopMemory: { high: "60%", swap: "10%" } });
    const before = readFileSync(hostSettingsFile(env), "utf8");
    const write = () => writeHostSettings(env, { timeZone: "America/Santiago", loopMemory: { high: "3G", swap: "101%" } });
    expect(write).toThrow(HostSettingsError);
    expect(write).toThrow(/Memory must be .* Swap must be /);
    expect(readFileSync(hostSettingsFile(env), "utf8")).toBe(before);
  });
});

describe("the host settings route", () => {
  const handlerOf = (projects: HandlerOptions["projects"] = () => [], withEnv = true) =>
    createHandler({ projects, shell: "<html>shell</html>", ...(withEnv ? { hostSettingsEnv: env } : {}) });
  const get = (): Request => new Request(`http://127.0.0.1${PATH}`);
  const send = (method: string): Request => new Request(`http://127.0.0.1${PATH}`, { method, headers: { "sec-fetch-site": "same-origin" } });

  it("answers GET with the view", async () => {
    const response = await handlerOf()(get());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("answers POST with the new view", async () => {
    const response = await handlerOf()(post(JSON.stringify({ timeZone: "America/Santiago" })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
    expect(readHostSettings(env).timeZone).toBe("America/Santiago");
  });

  it("turns the app marks off, keeps the rest, and refuses anything but true or false", async () => {
    writeHostSettings(env, { timeZone: "America/Santiago" });
    const response = await handlerOf()(post(JSON.stringify({ ticketApps: false })));
    expect(await response.json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: false });
    expect(writeHostSettings(env, { loopMemory: "off" }).ticketApps).toBe(false);
    expect((await handlerOf()(post(JSON.stringify({ ticketApps: "no" })))).status).toBe(400);
    expect(readHostSettings(env).ticketApps).toBe(false);
  });

  it("saves a body with only loopMemory", async () => {
    writeHostSettings(env, { timeZone: "America/Santiago" });
    const loopMemory = { high: "12G", swap: "0%" };
    const response = await handlerOf()(post(JSON.stringify({ loopMemory })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory, ticketApps: true });
  });

  it("names both fields when the body has neither, and the range when the limit is out of it", async () => {
    const messageOf = async (body: unknown) => ((await (await handlerOf()(post(JSON.stringify(body)))).json()) as { message: string }).message;
    expect(await messageOf({})).toMatch(/'timeZone'.*'loopMemory'/);
    expect(await messageOf({ loopMemory: { high: "9%", swap: "25%" } })).toContain("Memory must be 10% to 100%");
  });

  it.each([
    ["an unknown zone", JSON.stringify({ timeZone: "Mars/Olympus" })],
    ["a body with neither field", "{}"],
    ["a limit out of range", JSON.stringify({ loopMemory: { high: "9%", swap: "25%" } })],
    ["a limit without swap", JSON.stringify({ loopMemory: { high: "50%" } })],
    ["a limit that is another word", JSON.stringify({ loopMemory: "on" })],
    ["a good zone beside a bad limit", JSON.stringify({ timeZone: "America/Santiago", loopMemory: 7 })],
    ["a non-string zone", JSON.stringify({ timeZone: 7 })],
    ["a body that is not JSON", "not json"],
  ])("answers POST with %s as 400", async (_what, body) => {
    const response = await handlerOf()(post(body));
    expect(response.status).toBe(400);
    const answer = (await response.json()) as { error: string; message: string };
    expect(answer.error).toBe("ControlRequestError");
    expect(answer.message.length).toBeGreaterThan(0);
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
  });

  it("answers other methods with 405", async () => {
    const response = await handlerOf()(send("DELETE"));
    expect(response.status).toBe(405);
  });

  it.each<[string, HandlerOptions["projects"]]>([
    ["no project registered", () => []],
    [
      "an unreadable project list",
      async () => {
        throw new Error("EACCES: permission denied, open 'projects.json'");
      },
    ],
    [
      "a malformed project list",
      async () => {
        throw new ProjectRegistryError("projects.json is not a project list");
      },
    ],
  ])("still answers GET and POST with %s", async (_what, projects) => {
    const handler = handlerOf(projects);
    const read = await handler(get());
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
    const written = await handler(post(JSON.stringify({ timeZone: "America/Santiago" })));
    expect(written.status).toBe(200);
    expect(await written.json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
  });

  it("answers the generic 404 without host settings", async () => {
    const response = await handlerOf(() => [], false)(get());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });
});
