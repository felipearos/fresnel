/**
 * One build of the demo per test run, for the suites that only serve it
 * (those on `click-session.ts` and the phone suite in `phone/`).
 *
 * Vitest gives each test file a process of its own, so each of those files
 * built the same folder again: over 30 builds in a full run, each several seconds
 * of CPU and about 700 MB while it lasts, as many at once as there are
 * workers, on the host the live loops share. The first file to ask now builds
 * into the run's temp root (`test-support/test-tmp.global.ts`), which outlives
 * it and is removed when the run ends, and the others wait for that build.
 *
 * The wait has an end, and nothing depends on the shared build: a file that
 * finds it failed, abandoned or late builds its own copy, as each did before,
 * so a broken build still fails every suite with its own message.
 *
 * For tests only: nothing the demo ships imports it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { RUN_ROOT_PREFIX } from "../../test-support/test-tmp";
import { bunPath } from "../fixtures";

/** How long a file waits for another's build: well inside the 240 s its suite has, with room left to build its own. */
const WAIT_MS = 90_000;
const POLL_MS = 100;

/** Writes the demo to `dist`; throws when the build fails. */
const buildWithBun = (dist: string): void => {
  execFileSync(bunPath(), [join(import.meta.dirname, "build.ts"), dist], { stdio: "pipe" });
};

/** Whether process `pid` is there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface SharedBuild {
  /** The run's temp root. */
  root: string;
  /** Whether other files of this run may be given the same build. */
  shared: boolean;
  build?: (dist: string) => void;
  waitMs?: number;
}

/**
 * The run this file is part of. Not in watch mode: its run root lives through
 * every rerun, and the second one would be served the sources of the first.
 */
const thisRun = (): SharedBuild => ({
  root: tmpdir(),
  shared: process.env.VITEST_MODE === "RUN" && basename(tmpdir()).startsWith(RUN_ROOT_PREFIX),
});

/** The folder of the built demo, to be read and never written. The run's temp root removes it. */
export async function sharedDemoBuild({ root, shared, build = buildWithBun, waitMs = WAIT_MS }: SharedBuild = thisRun()): Promise<string> {
  const own = (): string => {
    const dist = join(mkdtempSync(join(root, "ralph-demo-own-")), "dist");
    build(dist);
    return dist;
  };
  if (!shared) return own();

  const claim = join(root, "ralph-demo-build");
  const [dist, owner, built, failed] = ["dist", "owner", "built", "failed"].map((name) => join(claim, name)) as [string, string, string, string];
  try {
    // Atomic: exactly one file of the run makes this folder, and builds.
    mkdirSync(claim);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (existsSync(built)) return dist;
      if (existsSync(failed)) break;
      // Empty for the instant between its creation and its writing.
      const pid = existsSync(owner) ? Number(readFileSync(owner, "utf8")) : 0;
      // It may have finished and exited since `built` was looked for.
      if (pid > 0 && !alive(pid)) return existsSync(built) ? dist : own();
      await delay(POLL_MS);
    }
    return own();
  }

  writeFileSync(owner, String(process.pid));
  try {
    build(dist);
  } catch (error) {
    writeFileSync(failed, "");
    throw error;
  }
  writeFileSync(built, "");
  return dist;
}
