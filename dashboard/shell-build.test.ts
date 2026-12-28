// @vitest-environment node
/**
 * The shell built in a process of its own (`shell-build.ts`): what the server
 * gets is what `buildShell` gives, any trouble with the child ends in the build
 * the server used to do, and no child outlives the wait or the server.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import type { Shell } from "./build";
import { bunPath } from "./fixtures";
import { buildShellApart, CHILD_LIMITS, packShell, SHELL_BUILD_COMMAND, unpackShell } from "./shell-build";

subprocessSuite("bundles the dashboard shell with bun, in processes of its own", 120_000);

const scratch = mkdtempSync(join(tmpdir(), "ralph-shell-build-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const bytes = (...values: number[]): Uint8Array<ArrayBuffer> => new Uint8Array(values);
const SHELL: Shell = {
  html: "<!doctype html><title>Señal ✓</title>",
  assets: new Map([
    ["/app-12345678.js", { body: bytes(0, 255, 10, 13), type: "text/javascript;charset=utf-8", immutable: true }],
    ["/empty.css", { body: bytes(), type: "text/css;charset=utf-8", immutable: true }],
    ["/sw.js", { body: bytes(1, 2, 3), type: "text/javascript;charset=utf-8", immutable: false }],
  ]),
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("the packed shell", () => {
  it("comes back as it was", () => {
    expect(unpackShell(packShell(SHELL))).toEqual(SHELL);
  });

  it("is refused when any of it is missing, changed or added", () => {
    const packed = packShell(SHELL);
    for (let length = 0; length < packed.length; length++) {
      expect(unpackShell(packed.subarray(0, length)), `cut to ${length} bytes`).toBeNull();
    }
    for (let at = 0; at < packed.length; at++) {
      const changed = Buffer.from(packed);
      changed[at] = changed[at]! ^ 1;
      expect(unpackShell(changed), `byte ${at} changed`).toBeNull();
    }
    expect(unpackShell(Buffer.concat([packed, Buffer.from("\n")]))).toBeNull();
    expect(unpackShell(Buffer.concat([Buffer.from("a warning\n"), packed]))).toBeNull();
  });
});

describe("buildShellApart", () => {
  let scripts = 0;
  /** A stand-in for the child, which first writes its pid so a test can look for it afterwards. */
  function child(body: string): { command: string[]; pid: () => number } {
    const script = join(scratch, `child-${scripts++}.ts`);
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
import { packShell } from ${JSON.stringify(join(import.meta.dirname, "shell-build.ts"))};
writeFileSync(${JSON.stringify(`${script}.pid`)}, String(process.pid));
const packed = packShell({ html: "from the child", assets: new Map() });
${body}
`,
    );
    return { command: [bunPath(), script], pid: () => Number(readFileSync(`${script}.pid`, "utf8")) };
  }
  const run = async (command: string[], limits = CHILD_LIMITS) => {
    const log = vi.fn<(line: string) => void>();
    const buildHere = vi.fn(async () => SHELL);
    const shell = await buildShellApart({ command, limits, buildHere, log });
    return { shell, buildHere, said: log.mock.calls.map(([line]) => line) };
  };

  it("takes the child's shell and builds nothing here", async () => {
    const { command, pid } = child("process.stdout.write(packed);");
    const { shell, buildHere, said } = await run(command);
    expect(shell.html).toBe("from the child");
    expect(buildHere).not.toHaveBeenCalled();
    expect(said).toEqual([]);
    await vi.waitFor(() => expect(alive(pid())).toBe(false), { timeout: 60_000, interval: 20 });
  });

  it.each([
    ["fails", "process.exit(3);", "ended with exit code 3"],
    ["is killed, as the kernel does when memory runs out", 'process.kill(process.pid, "SIGKILL"); await Bun.sleep(60_000);', "was killed by SIGKILL"],
    ["says nothing", "", "not a whole shell"],
    ["answers with something else", 'console.log("hello");', "not a whole shell"],
    ["stops halfway through its answer", "process.stdout.write(packed.subarray(0, -1));", "not a whole shell"],
  ])("builds here when the child %s", async (_, body, why) => {
    const { command, pid } = child(body);
    const { shell, buildHere, said } = await run(command);
    expect(shell).toBe(SHELL);
    expect(buildHere).toHaveBeenCalledTimes(1);
    expect(said).toEqual([expect.stringContaining(why)]);
    expect(alive(pid())).toBe(false);
  });

  it("waits for the end of the answer, not of the child, and ends that", async () => {
    const { command, pid } = child(`import { closeSync } from "node:fs";
process.stdout.write(packed, () => closeSync(1));
await Bun.sleep(600_000);`);
    const { shell, buildHere, said } = await run(command);
    expect(shell.html).toBe("from the child");
    expect(buildHere).not.toHaveBeenCalled();
    expect(said).toEqual([]);
    await vi.waitFor(() => expect(alive(pid())).toBe(false), { timeout: 60_000, interval: 20 });
  });

  it("builds here when the child cannot be started", async () => {
    const { shell, said } = await run([join(scratch, "no-such-program")]);
    expect(shell).toBe(SHELL);
    expect(said).toHaveLength(1);
  });

  it.each([
    ["hangs", "await Bun.sleep(600_000);", { quietMs: 1_000 }, "did nothing for 1s"],
    ["runs in circles", "for (;;);", { busyMs: 300 }, "used 0.3s of CPU without an end"],
    ["is still busy at the end of the wait", "for (;;);", { totalMs: 1_000 }, "was not done after 1s"],
  ])("ends the child and builds here when it %s", async (_, body, limits, why) => {
    const { command, pid } = child(body);
    // Only the limit under test is near, so a loaded host cannot trip another.
    const far = { quietMs: 600_000, busyMs: 600_000, totalMs: 600_000, checkMs: 50 };
    const { shell, said } = await run(command, { ...far, ...limits });
    expect(shell).toBe(SHELL);
    expect(said).toEqual([expect.stringContaining(why)]);
    // It may have been ended before it could write its pid.
    if (readdirSync(scratch).includes(`${command[1]!.split("/").at(-1)}.pid`)) expect(alive(pid())).toBe(false);
  });

  it("gives the error of the build here when that fails too, as the server always did", async () => {
    const { command } = child("process.exit(1);");
    const buildHere = async (): Promise<Shell> => {
      throw new Error("dashboard shell failed to build:\nno such module");
    };
    await expect(buildShellApart({ command, buildHere, log: () => undefined })).rejects.toThrow("no such module");
  });
});

describe("the real child", () => {
  const CHILD = join(import.meta.dirname, SHELL_BUILD_COMMAND.script);

  it("gives the very bytes, types and order `buildShell` gives, and leaves the bundler out of this process", () => {
    const script = join(scratch, "compare.ts");
    writeFileSync(
      script,
      `import { packShell, buildShellApart } from ${JSON.stringify(join(import.meta.dirname, "shell-build.ts"))};
import { buildShell } from ${JSON.stringify(join(import.meta.dirname, "build.ts"))};
// Whether this process has loaded the bundler, whose memory never comes back.
const vite = () => Object.keys(require.cache).some((path) => path.includes("/node_modules/vite/"));
let here = 0;
const apart = await buildShellApart({ buildHere: () => { here++; return buildShell(); } });
const viteApart = vite();
const own = await buildShell();
console.log(JSON.stringify({ here, viteApart, viteOwn: vite(), files: own.assets.size, same: packShell(apart).equals(packShell(own)) }));
`,
    );
    const result = JSON.parse(execFileSync(bunPath(), [script], { encoding: "utf8" })) as Record<string, unknown>;
    expect(result).toEqual({ here: 0, viteApart: false, viteOwn: true, files: expect.any(Number), same: true });
    expect(result.files).toBeGreaterThan(5);
  });

  // `KillMode=process`: stopping the dashboard's unit signals the server alone.
  it("ends when the server is killed in the middle of the build", async () => {
    const script = join(scratch, "server.ts");
    writeFileSync(
      script,
      `import { spawn } from "node:child_process";
const child = spawn(process.execPath, [${JSON.stringify(CHILD)}], { stdio: ["pipe", "pipe", "ignore"] });
console.log(child.pid);
setInterval(() => undefined, 1000);
`,
    );
    const server = spawn(bunPath(), [script], { stdio: ["ignore", "pipe", "ignore"] });
    const pid = await new Promise<number>((resolve) => server.stdout.once("data", (line: Buffer) => resolve(Number(line.toString()))));
    expect(alive(pid)).toBe(true);
    server.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 60_000, interval: 50 });
  });
});
