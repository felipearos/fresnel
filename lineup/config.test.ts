// @vitest-environment node
/**
 * Which project the standalone server edits, and what it says when it is not
 * told: the argument, else `RALPH_LINEUP_PROJECT`, never a default.
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { LINEUP_ENV, LineupConfigError, configFromEnv, standaloneConfigFrom } from "./config";
import type { Env } from "./contracts";
import { block, cleanupFixtures, config, rootWith } from "./fixtures";

afterAll(cleanupFixtures);

const CLI_DIR = "/srv/harness";

const standalone = (argv: string[], env: Env = {}, root = "/srv/checkout") =>
  standaloneConfigFrom(argv, env, { cliDir: CLI_DIR, root });

/** The startup refusal's message; fails when the config was accepted. */
const refusal = (argv: string[], env: Env = {}, root?: string): string => {
  try {
    standalone(argv, env, root);
  } catch (error) {
    expect(error).toBeInstanceOf(LineupConfigError);
    return (error as Error).message;
  }
  throw new Error("the config was accepted");
};

const fileOf = (root: string): string => join(root, "models", "models.json");

describe("the project the standalone server edits", () => {
  it("is the argument, or else the variable", () => {
    expect(standalone(["acme-web"]).project).toBe("acme-web");
    expect(standalone([], { [LINEUP_ENV.project]: " acme-api " }).project).toBe("acme-api");
    expect(standalone(["acme-web"], { [LINEUP_ENV.project]: "acme-api" }).project).toBe("acme-web");
  });

  it("reads a blank argument or variable as not given", () => {
    expect(standalone([" "], { [LINEUP_ENV.project]: "acme-api" }).project).toBe("acme-api");
    expect(refusal([""], { [LINEUP_ENV.project]: "  " })).toContain("no project named");
  });

  it("accepts an id with no block yet: a first save creates it", () => {
    expect(standalone(["acme-new"], {}, rootWith()).project).toBe("acme-new");
  });

  it("says so when the id has no block, since a mistyped one looks the same", () => {
    const root = rootWith(JSON.stringify(config({ "acme-web": { remo: block() } })));
    expect(standalone(["acme-web"], {}, root).notice).toBeUndefined();
    expect(standalone(["acme-wbe"], {}, root).notice).toBe(
      "models.json has no block for 'acme-wbe' yet (it has acme-web); a save adds one",
    );
  });

  it("refuses a malformed id, naming where it came from", () => {
    expect(refusal(["Acme Web"])).toMatch(/^the project argument must be a project id.*'Acme Web'/);
    expect(refusal([], { [LINEUP_ENV.project]: "../acme" })).toMatch(/^RALPH_LINEUP_PROJECT must be a project id.*'\.\.\/acme'/);
  });

  it("refuses 'default', the block every project falls back to", () => {
    expect(refusal(["default"])).toMatch(/^the project argument must be .*'default'/);
    expect(refusal([], { [LINEUP_ENV.project]: "default" })).toMatch(/^RALPH_LINEUP_PROJECT must be .*'default'/);
  });

  it("refuses more than one argument", () => {
    expect(refusal(["acme-web", "acme-api"])).toMatch(/expected one project argument; got 2: acme-web acme-api/);
  });
});

describe("the refusal when no project is named", () => {
  it("names the argument, the variable, the command and every root's ids", () => {
    const first = rootWith(JSON.stringify(config({ "acme-web": { remo: block() } })));
    const second = rootWith(JSON.stringify(config({ "acme-web": {}, "acme-api": {} })));
    const message = refusal([], { [LINEUP_ENV.roots]: `${first},${second}` });
    expect(message).toContain("no project named");
    expect(message).toContain("the argument");
    expect(message).toContain("RALPH_LINEUP_PROJECT");
    expect(message).toContain("bun /srv/harness/lineup/server.ts <project>");
    expect(message).toMatch(/^Known projects: acme-api, acme-web$/m);
  });

  it("lists no commentary, shared block, non-object or bare loop block, and does not migrate the file", () => {
    const root = rootWith(
      JSON.stringify(config({
        "acme-web": { remo: block() },
        "acme-note": "not a block",
        "acme-list": [],
        rafa: block(),
        rita: { review: {} },
        rosa: { "code-context": {} },
        "Acme Web": { remo: block() },
      })),
    );
    const before = readFileSync(fileOf(root), "utf8");
    expect(refusal([], {}, root)).toMatch(/^Known projects: acme-web$/m);
    expect(readFileSync(fileOf(root), "utf8")).toBe(before);
  });

  it("says there are none when the file holds no project", () => {
    expect(refusal([], {}, rootWith())).toContain("Known projects: none");
  });

  it("survives a missing or malformed models.json, still listing the other roots' ids", () => {
    const missing = rootWith();
    rmSync(fileOf(missing));
    for (const root of [missing, rootWith('{ "default": '), rootWith("[]"), rootWith("null")]) {
      const message = refusal([], {}, root);
      expect(message).toContain(`No project ids could be read from ${fileOf(root)}`);
      expect(message).toContain("RALPH_LINEUP_PROJECT");
    }
    const good = rootWith(JSON.stringify(config({ "acme-web": {} })));
    expect(refusal([], { [LINEUP_ENV.roots]: `${missing},${good}` })).toMatch(/^Known projects: acme-web$/m);
  });
});

describe("the config the dashboard shares", () => {
  it("needs no project and carries none, whatever the variable says", () => {
    const defaults = { cliDir: CLI_DIR, root: "/srv/checkout" };
    const shared = configFromEnv({}, defaults);
    expect(shared).toEqual({ host: "127.0.0.1", port: 8796, roots: ["/srv/checkout"], cliDir: CLI_DIR });
    // The dashboard pins its own project, so a bad variable must not stop it.
    expect(configFromEnv({ [LINEUP_ENV.project]: "Not An Id" }, defaults)).toEqual(shared);
  });
});
