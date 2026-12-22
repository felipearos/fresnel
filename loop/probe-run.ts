/**
 * One bounded run of a command a gate asks a question of (`gh`, `next.ts`),
 * with the reason when it could not be answered (#633).
 *
 * A gate runs with nobody watching, so the two things that matter are that the
 * promise always settles, whatever the child does with its signals and pipes,
 * and that the reason is safe to print: one short line, with no secret in it.
 */
import { spawn } from "node:child_process";
import { basename } from "node:path";

import { buildRedactor, hasPatterns, loadSignalConfig } from "../runners/runner-failure";
import { stripAnsi } from "./timeline";

export interface ProbeRun {
  ok: boolean;
  stdout: string;
  /** Null exactly when `ok`. */
  reason: string | null;
}

export interface ProbeOptions {
  timeoutMs: number;
  /** How long a child gets to end after SIGTERM before SIGKILL. */
  graceMs?: number;
}

type Redactor = (text: string) => string;

const MAX_BUFFER = 32 * 1024 * 1024;
const REASON_MAX = 240;
const REASON_HEAD = 80;
const ELISION = " … ";
const UNREDACTABLE = "the reason could not be redacted";

/** What a tool prints after its reason: advice, a stack, a version. Never why it failed. */
const NOISE = [
  /^check your internet connection/i,
  /^try authenticating with/i,
  /^to get started with github cli/i,
  /^alternatively, populate the gh_token/i,
  /^at\s/,
  /^Bun v\d\S* \(.*\)$/,
];

/** Control characters become spaces, not nothing: joining what they split could rebuild a token the redactor missed. */
const oneLine = (text: string): string =>
  stripAnsi(text).replace(/[\p{Cc}\s]+/gu, " ").trim();

/** Elides the middle: a gh error carries a long argv between the command and the reason. */
function bound(line: string): string {
  if (line.length <= REASON_MAX) return line;
  const tail = REASON_MAX - REASON_HEAD - ELISION.length;
  return `${line.slice(0, REASON_HEAD)}${ELISION}${line.slice(-tail)}`;
}

/** The text without its secrets, or null when that cannot be promised. */
function redacted(text: string, redactor?: Redactor): string | null {
  try {
    // Colour goes first: a code before a token hides its word boundary from the
    // pattern, and one inside it would be stripped later, rejoining the token.
    const plain = stripAnsi(text);
    if (redactor) return redactor(plain);
    // With no patterns loaded the redactor returns the text as it came.
    return hasPatterns(loadSignalConfig()) ? buildRedactor()(plain) : null;
  } catch {
    return null;
  }
}

/** The last line of stderr that says why, or null when it is blank. */
export function usefulLine(stderr: string): string | null {
  const lines = stripAnsi(stderr).split(/[\r\n]+/).map(oneLine).filter((line) => line !== "");
  return lines.filter((line) => !NOISE.some((noise) => noise.test(line))).at(-1) ?? lines[0] ?? null;
}

/** `text` as one log line. Redacted before it is cut: a cut token no longer matches its pattern. */
export function failureReason(text: string, redactor?: Redactor): string {
  const safe = redacted(text, redactor);
  return safe === null ? UNREDACTABLE : bound(oneLine(safe));
}

/** The reason in stderr, or null when it has none. Redacted whole: a multi-line secret does not match by line. */
function stderrReason(stderr: string): string | null {
  if (usefulLine(stderr) === null) return null;
  const safe = redacted(stderr);
  if (safe === null) return UNREDACTABLE;
  const line = usefulLine(safe);
  return line === null ? null : bound(line);
}

const duration = (ms: number): string => (ms < 1000 ? `${ms}ms` : `${ms / 1000}s`);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Runs `command` for at most `timeoutMs` plus `graceMs`. Never rejects. */
export function runProbe(
  command: string,
  args: string[],
  { timeoutMs, graceMs = 5000 }: ProbeOptions,
): Promise<ProbeRun> {
  return new Promise((resolve) => {
    const name = basename(command);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    /** Set once this side ends the run; it outranks whatever the child then reports. */
    let stopped: string | null = null;
    let timeout: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;

    const settle = (reason: string | null): void => {
      clearTimeout(timeout);
      clearTimeout(grace);
      resolve({ ok: reason === null, stdout: Buffer.concat(stdout).toString("utf8"), reason });
    };

    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      settle(failureReason(messageOf(error)));
      return;
    }
    const running = child;

    const stop = (reason: string): void => {
      if (stopped !== null) return;
      stopped = reason;
      clearTimeout(timeout);
      running.kill("SIGTERM");
      grace = setTimeout(() => {
        running.kill("SIGKILL");
        // A grandchild can hold the pipes open for good, so `close` is not
        // waited for, and nothing of the child may keep this process alive.
        running.stdout.destroy();
        running.stderr.destroy();
        running.unref();
        settle(reason);
      }, graceMs);
    };

    const collect = (chunks: Buffer[]) => {
      let size = 0;
      return (chunk: Buffer): void => {
        size += chunk.length;
        if (size > MAX_BUFFER) stop(`${name} printed more than ${MAX_BUFFER / 1024 / 1024} MB`);
        else chunks.push(chunk);
      };
    };
    running.stdout.on("data", collect(stdout));
    running.stderr.on("data", collect(stderr));

    running.on("error", (error) => settle(stopped ?? failureReason(messageOf(error))));
    running.on("close", (code, signal) => {
      if (stopped !== null) settle(stopped);
      else if (code === 0) settle(null);
      else {
        settle(
          stderrReason(Buffer.concat(stderr).toString("utf8")) ??
            (code === null ? `${name} was killed by ${signal}` : `${name} exited with status ${code}`),
        );
      }
    });
    timeout = setTimeout(() => stop(`${name} timed out after ${duration(timeoutMs)}`), timeoutMs);
  });
}
