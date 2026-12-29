/**
 * One bounded run of a command a gate asks a question of (`gh`, `next.ts`),
 * with the reason when it could not be answered (#633).
 *
 * A gate runs with nobody watching, so the two things that matter are that the
 * promise always settles, whatever the child does with its signals and pipes,
 * and that the reason is safe to print: one short line, with no secret in it.
 */
import { basename } from "node:path";

import { buildRedactor, hasPatterns, loadSignalConfig } from "../runners/runner-failure";
import { boundedRun, stoppedReason, type BoundedRun } from "./bounded-run";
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
  /** The child's whole environment; this process's when left out. */
  env?: NodeJS.ProcessEnv;
}

type Redactor = (text: string) => string;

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

/** Why the run is no answer, or null when it is one. */
function reasonOf(name: string, { stderr, end }: BoundedRun): string | null {
  if (end.how === "not-started") return failureReason(end.message);
  if (end.how !== "exited") return `${name} ${stoppedReason(end)}`;
  if (end.code === 0) return null;
  return (
    stderrReason(stderr) ??
    (end.code === null ? `${name} was killed by ${end.signal}` : `${name} exited with status ${end.code}`)
  );
}

/** Runs `command` for at most `timeoutMs` plus `graceMs`. Never rejects. */
export async function runProbe(command: string, args: string[], options: ProbeOptions): Promise<ProbeRun> {
  const ran = await boundedRun(command, args, options);
  const reason = reasonOf(basename(command), ran);
  return { ok: reason === null, stdout: ran.stdout, reason };
}
