/**
 * Whether a recorded pid still names the process that recorded it.
 *
 * A pid that is alive proves little on its own: after a reboot, or enough time,
 * the number belongs to a stranger. Whoever keeps a pid in a file (a claim's
 * lease, an automation's run) asks here, so the rule and its slack are one.
 */
import { readFileSync } from "node:fs";

/**
 * When a process started, in epoch ms, from `/proc`; null where there is no
 * `/proc` to ask. `starttime` is field 22 of `/proc/<pid>/stat`, counted in
 * USER_HZ ticks since boot — fixed at 100 by the Linux ABI — and `btime` in
 * `/proc/stat` is the boot time in whole seconds. The command name (field 2)
 * may itself hold spaces or parentheses, so fields are counted after its
 * closing parenthesis, where field 3 starts.
 */
export function processStartedAtMs(pid: number, proc = "/proc"): number | null {
  try {
    const stat = readFileSync(`${proc}/${pid}/stat`, "utf8");
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[22 - 3]);
    const btime = Number(/^btime (\d+)$/m.exec(readFileSync(`${proc}/stat`, "utf8"))?.[1]);
    return Number.isFinite(ticks) && Number.isFinite(btime) ? btime * 1000 + ticks * 10 : null;
  } catch {
    return null;
  }
}

/**
 * Could the live process `pid` be the one that was running at `at` (an ISO
 * time)? One that started later is a stranger that reused the number. `at` must
 * be a moment the recorder itself was running. The one-second slack covers
 * `btime` being whole seconds. Without `/proc` the pid alone decides.
 */
export function wasRunningAt(pid: number, at: string): boolean {
  const started = processStartedAtMs(pid);
  return started === null || started <= Date.parse(at) + 1_000;
}
