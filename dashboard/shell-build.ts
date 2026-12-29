/**
 * The local server's shell, bundled in a process of its own.
 *
 * Vite and its bundler never give their memory back: a server that builds in
 * its own process holds about 500 MB and the bundler's threads for as long as
 * it runs, for one build of a few seconds at start. A child takes them with it
 * when it exits.
 *
 * The dashboard must come up whatever happens to that child, so any trouble
 * with it (it cannot start, fails, is killed, hangs, or answers with anything
 * but a whole shell) ends in the build the server used to do: `buildShell`, in
 * this process.
 *
 * The preview and the static builds call `buildShell` themselves, and the demo
 * runs a build of its own (`demo/build.ts`): they rebuild on a change or exit
 * when done, so a child would save nothing.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildShell, type Asset, type Shell } from "./build";

/** The only command this module runs, pinned by `read-only.test.ts`. */
export const SHELL_BUILD_COMMAND = { script: "shell-build-child.ts", args: [] } as const;

/**
 * When to stop waiting for the child. `ralph-dashboard.service`'s wrapper gives
 * the server 30 seconds to answer, and a build in this process still has to
 * fit after the wait. A slow host is not a reason to give up: building again
 * from the start would only take longer. So the wait looks at the CPU time the
 * child uses, not only at the clock: none for a while means it hangs, and a
 * whole core for far longer than a build needs (5 to 9 seconds of CPU, up to 18
 * on an overloaded host) means it runs in circles.
 */
export const CHILD_LIMITS = {
  quietMs: 8_000,
  /** Of CPU and of the clock both: a build on every core uses it up in a few seconds and is fine. */
  busyMs: 20_000,
  /** The end of the wait whatever the child does. */
  totalMs: 60_000,
  checkMs: 500,
};

const DIGEST_BYTES = 32;
const LENGTH_BYTES = 4;
const digest = (bytes: Uint8Array): Buffer => createHash("sha256").update(bytes).digest();

interface Head {
  html: string;
  assets: (Omit<Asset, "body"> & { path: string; bytes: number })[];
}

/** The shell as one run of bytes: a digest of the rest, the length of the head, the head, every asset's body. */
export function packShell(shell: Shell): Buffer {
  const assets = [...shell.assets].map(([path, { body, type, immutable }]) => ({ path, type, immutable, bytes: body.length }));
  const head = Buffer.from(JSON.stringify({ html: shell.html, assets } satisfies Head));
  const length = Buffer.alloc(LENGTH_BYTES);
  length.writeUInt32LE(head.length);
  const rest = Buffer.concat([length, head, ...[...shell.assets.values()].map((asset) => asset.body)]);
  return Buffer.concat([digest(rest), rest]);
}

/** What {@link packShell} packed, or null when the bytes are not all of it and nothing else. */
export function unpackShell(packed: Buffer): Shell | null {
  const rest = packed.subarray(DIGEST_BYTES);
  if (rest.length < LENGTH_BYTES || !digest(rest).equals(packed.subarray(0, DIGEST_BYTES))) return null;
  let at = LENGTH_BYTES + rest.readUInt32LE(0);
  const head = JSON.parse(rest.toString("utf8", LENGTH_BYTES, at)) as Head;
  const assets = new Map<string, Asset>();
  for (const { path, type, immutable, bytes } of head.assets) {
    // Copied, so an asset does not keep the whole answer in memory.
    assets.set(path, { body: new Uint8Array(rest.subarray(at, at + bytes)), type, immutable });
    at += bytes;
  }
  return { html: head.html, assets };
}

/** The CPU time a process has used, or null where the system has no `/proc` to ask. */
function cpuMsOf(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // After the command's name, which may itself hold spaces: utime and stime, in hundredths of a second.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return (Number(fields[11]) + Number(fields[12])) * 10;
  } catch {
    return null;
  }
}

/** The child's shell. Rejects with the reason there is none; either way no child is left behind. */
function shellFromChild([command, ...args]: readonly string[], limits: typeof CHILD_LIMITS): Promise<Shell> {
  return new Promise((resolve, reject) => {
    // stdin stays open for as long as this process lives, which is how the
    // child knows that it does. stderr is the server's own: a build warning
    // lands in the log as before.
    const child = spawn(command!, args, { stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.on("error", () => undefined);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));

    const started = Date.now();
    let busyAt = started;
    let cpuMs = 0;
    let gaveUp: string | null = null;
    const giveUp = (why: string): void => {
      gaveUp ??= why;
      child.kill("SIGKILL");
    };
    const timer = setInterval(() => {
      const now = Date.now();
      const used = child.pid === undefined ? null : cpuMsOf(child.pid);
      if (used !== null && used > cpuMs) [busyAt, cpuMs] = [now, used];
      if (now - busyAt >= limits.quietMs) giveUp(`did nothing for ${limits.quietMs / 1000}s`);
      else if (Math.min(cpuMs, now - started) >= limits.busyMs) giveUp(`used ${limits.busyMs / 1000}s of CPU without an end`);
      else if (now - started >= limits.totalMs) giveUp(`was not done after ${limits.totalMs / 1000}s`);
    }, limits.checkMs);

    child.on("error", (error) => {
      clearInterval(timer);
      reject(new Error(`did not start (${error.message})`));
    });
    let shell: Shell | null = null;
    child.stdout.on("end", () => {
      try {
        shell = unpackShell(Buffer.concat(chunks));
      } catch {
        // Not a shell; "close" says so.
      }
      if (shell === null) return;
      // The digest vouches for the answer, so there is nothing to wait for:
      // giving back 500 MB takes the child a while, and the page waits here.
      resolve(shell);
      child.kill("SIGKILL");
    });
    child.on("close", (code, signal) => {
      clearInterval(timer);
      if (shell !== null) return;
      const ended = code === null ? `was killed by ${signal}` : code !== 0 ? `ended with exit code ${code}` : "gave an answer that is not a whole shell";
      reject(new Error(gaveUp ?? ended));
    });
  });
}

/** {@link buildShell}'s own result, without its memory: from a child, or built here when the child gives none. */
export async function buildShellApart({
  command = [process.execPath, join(import.meta.dirname, SHELL_BUILD_COMMAND.script), ...SHELL_BUILD_COMMAND.args],
  limits = CHILD_LIMITS,
  buildHere = () => buildShell(),
  log = (line: string) => console.error(line),
}: {
  command?: readonly string[];
  limits?: typeof CHILD_LIMITS;
  buildHere?: () => Promise<Shell>;
  log?: (line: string) => void;
} = {}): Promise<Shell> {
  try {
    return await shellFromChild(command, limits);
  } catch (error) {
    log(`ralph-dashboard: the process that builds the page ${error instanceof Error ? error.message : String(error)}; building it in the server instead, which holds about 500 MB more`);
    return buildHere();
  }
}
