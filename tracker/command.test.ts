/**
 * The one bounded `gh` the verifier's, the sentinel's and the reviewer's gates
 * share (#314), run against a fake `gh` on PATH: what it rejects with is what
 * those gates print, and stdin is how the reviewer posts its review body.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import { boundedGh, CommandError } from "./command";

subprocessSuite("a fake gh");

describe("boundedGh", () => {
  let dir = "";
  let path = "";

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "bounded-gh-"));
    // Echoes stdin on `echo`; on `fail`, prints partial stdout and a stderr
    // that opens with a blank line, then exits 1.
    writeFileSync(
      join(dir, "gh"),
      ["#!/usr/bin/env bash", 'if [ "$1" = echo ]; then cat; exit 0; fi', 'printf "partial"', 'printf "\\nHTTP 502: bad gateway\\nmore detail\\n" >&2', "exit 1", ""].join("\n"),
    );
    chmodSync(join(dir, "gh"), 0o755);
    path = process.env.PATH ?? "";
    process.env.PATH = `${dir}:${path}`;
  });

  afterAll(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });

  it("hands stdin to gh and resolves with its stdout", async () => {
    await expect(boundedGh(dir)(["echo"], "the review body")).resolves.toBe("the review body");
  });

  it("names the first three args and gh's first non-blank stderr line, keeping stdout", async () => {
    const failure = await boundedGh(dir)(["fail", "create", "--title", "t", "--body", "line one\nline two"]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandError);
    expect((failure as CommandError).message).toBe("gh fail create --title failed: HTTP 502: bad gateway");
    expect((failure as CommandError).stdout).toBe("partial");
  });
});
