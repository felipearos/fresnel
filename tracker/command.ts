/**
 * Running a tracker's CLI (`gh`) from TypeScript. Moved out of
 * `frontier/next-tasks.ts` so the GitHub adapter and the frontier share one
 * runner and one failure shape.
 */
import { execFile } from "node:child_process";

/** A failed command, with what it printed: `gh api --include` puts the headers there. */
export class CommandError extends Error {
  constructor(
    message: string,
    readonly stdout: string,
  ) {
    super(message);
  }
}

/**
 * One binary, one convention: the failing command in the message, so a caller
 * reading a stack knows which invocation produced it. The buffer is sized for
 * the full issue list with bodies, which comfortably exceeds the 1MB default.
 */
export async function run(bin: string, args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new CommandError(`${bin} ${args.join(" ")} failed: ${stderr || error.message}`, stdout));
        return;
      }
      resolve(stdout);
    });
  });
}

const firstLine = (text: string): string => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";

/**
 * A bounded `gh` run in the project: a hung call fails the poll rather than
 * hanging it. It rejects on a failure, as the tracker adapter expects of its
 * runner, with the stdout its rate-limit classifier reads, and takes stdin
 * when given (the reviewer posts its review body through it). The verifier's,
 * the sentinel's and the reviewer's gates share it (#314).
 */
export function boundedGh(root: string, timeoutMs = 60_000): (args: string[], input?: string) => Promise<string> {
  return (args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile("gh", args, { cwd: root, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
        // The reviewer's message shape, kept for all three gates: the first
        // three args name the call without dragging in an issue body passed as
        // `--body`, and gh's first non-blank stderr line is the reason a
        // caller's own `firstLine` would otherwise lose behind that body.
        if (error) reject(new CommandError(`gh ${args.slice(0, 3).join(" ")} failed: ${firstLine(String(stderr)) || error.message}`, String(stdout)));
        else resolve(String(stdout));
      });
      if (input !== undefined) child.stdin?.end(input);
      else child.stdin?.end();
    });
}
