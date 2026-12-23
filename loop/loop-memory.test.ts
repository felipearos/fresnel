// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { subprocessSuite } from "../test-support/test-timeouts";
import { loopMemoryLine } from "./loop-memory";

subprocessSuite("runs the loop-memory CLI with bun");

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** What the CLI prints for a host whose settings file holds `text`; null is a host without one. */
function printed(text: string | null): string {
  const config = mkdtempSync(join(tmpdir(), "ralph-loop-memory-"));
  scratch.push(config);
  if (text !== null) {
    mkdirSync(join(config, "ralph"));
    writeFileSync(join(config, "ralph", "host-settings.json"), text);
  }
  return execFileSync("bun", [join(__dirname, "loop-memory.ts")], {
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: config },
  });
}

describe("loopMemoryLine", () => {
  it("prints the default, a custom pair, and infinity for off", () => {
    expect(loopMemoryLine(null)).toBe("50% 25%");
    expect(loopMemoryLine({ high: "12G", swap: "0%" })).toBe("12G 0%");
    expect(loopMemoryLine("off")).toBe("infinity infinity");
  });
});

describe("the loop-memory CLI", () => {
  it.each<[string, string | null, string]>([
    ["a missing file", null, "50% 25%\n"],
    ["a malformed file", "{ not json", "50% 25%\n"],
    ["an out-of-range value", JSON.stringify({ version: 1, loopMemory: { high: "5%", swap: "25%" } }), "50% 25%\n"],
    ["a custom limit", JSON.stringify({ version: 1, loopMemory: { high: "60%", swap: "8G" } }), "60% 8G\n"],
    ["off", JSON.stringify({ version: 1, loopMemory: "off" }), "infinity infinity\n"],
  ])("answers %s", (_what, text, line) => {
    expect(printed(text)).toBe(line);
  });
});
