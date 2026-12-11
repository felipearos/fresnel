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
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null });
  });

  it("reads corrupt JSON as Automatic", () => {
    store("{not json");
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null });
  });

  it("reads a wrong version as Automatic", () => {
    store(JSON.stringify({ version: 2, timeZone: "America/Santiago" }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null });
  });

  it("reads a stored unknown zone as Automatic", () => {
    store(JSON.stringify({ version: 1, timeZone: "Mars/Olympus" }));
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null });
  });
});

describe("writeHostSettings", () => {
  it("round-trips a zone and Automatic", () => {
    expect(writeHostSettings(env, { timeZone: "America/Santiago" })).toEqual({ version: 1, timeZone: "America/Santiago" });
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: "America/Santiago" });
    expect(JSON.parse(readFileSync(hostSettingsFile(env), "utf8"))).toEqual({ version: 1, timeZone: "America/Santiago" });

    expect(writeHostSettings(env, { timeZone: null })).toEqual({ version: 1, timeZone: null });
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null });
  });

  it("refuses an unknown zone and leaves the file as it was", () => {
    writeHostSettings(env, { timeZone: "America/Santiago" });
    const before = readFileSync(hostSettingsFile(env), "utf8");
    expect(() => writeHostSettings(env, { timeZone: "Mars/Olympus" })).toThrow(HostSettingsError);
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
    expect(await response.json()).toEqual({ version: 1, timeZone: null });
  });

  it("answers POST with the new view", async () => {
    const response = await handlerOf()(post(JSON.stringify({ timeZone: "America/Santiago" })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, timeZone: "America/Santiago" });
    expect(readHostSettings(env).timeZone).toBe("America/Santiago");
  });

  it.each([
    ["an unknown zone", JSON.stringify({ timeZone: "Mars/Olympus" })],
    ["a body without timeZone", "{}"],
    ["a non-string zone", JSON.stringify({ timeZone: 7 })],
    ["a body that is not JSON", "not json"],
  ])("answers POST with %s as 400", async (_what, body) => {
    const response = await handlerOf()(post(body));
    expect(response.status).toBe(400);
    const answer = (await response.json()) as { error: string; message: string };
    expect(answer.error).toBe("ControlRequestError");
    expect(answer.message.length).toBeGreaterThan(0);
    expect(readHostSettings(env)).toEqual({ version: 1, timeZone: null });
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
    expect(await read.json()).toEqual({ version: 1, timeZone: null });
    const written = await handler(post(JSON.stringify({ timeZone: "America/Santiago" })));
    expect(written.status).toBe(200);
    expect(await written.json()).toEqual({ version: 1, timeZone: "America/Santiago" });
  });

  it("answers the generic 404 without host settings", async () => {
    const response = await handlerOf(() => [], false)(get());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });
});
