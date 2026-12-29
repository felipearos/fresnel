/**
 * The process `shell-build.ts` starts to bundle the shell: it builds, writes
 * the packed shell to stdout, and exits. It writes no file.
 *
 *   bun dashboard/shell-build-child.ts > shell.bin
 */
import { closeSync } from "node:fs";

import { buildShell } from "./build";
import { packShell } from "./shell-build";

// The server never writes to this pipe; it ends when the server does, however
// that happened. A build nobody waits for must not live on: the dashboard's
// unit stops only its wrapper (`KillMode=process`), so nothing else would end it.
process.stdin.on("end", () => process.exit(1)).on("error", () => process.exit(1)).resume();

try {
  const packed = packShell(await buildShell());
  process.stdout.write(packed, (error) => {
    // Closed before the exit, which takes a while with a bundler in memory:
    // the end of the answer is what the server waits for.
    if (!error) closeSync(1);
    process.exit(error ? 1 : 0);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
