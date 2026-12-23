#!/usr/bin/env bun
/**
 * The memory limit all loops of this host share, as `start.sh` asks for it
 * (#957): one line, `<memory> <swap>`, from the host setting `loopMemory`.
 *
 *   50% 25%             the default: unset, unreadable or out of range
 *   12G 0G              a custom limit
 *   infinity infinity   the setting is "off": a limit set earlier is lifted
 *
 * The words are systemd's own but for a swap percentage, which `start.sh`
 * turns into bytes. It reads a file and prints: it never sets a limit.
 *
 * Usage: bun loop/loop-memory.ts
 */
import type { Env, LoopMemory } from "../dashboard/contracts";
import { readHostSettings } from "../dashboard/host-settings";
import { DEFAULT_LOOP_MEMORY } from "../dashboard/loop-memory";

/** The line for a stored setting; null is the default. */
export function loopMemoryLine(setting: LoopMemory | null): string {
  if (setting === "off") return "infinity infinity";
  const { high, swap } = setting ?? DEFAULT_LOOP_MEMORY;
  return `${high} ${swap}`;
}

if (import.meta.main) {
  const env: Env = process.env;
  console.log(loopMemoryLine(readHostSettings(env).loopMemory));
}
