/**
 * The one rule for the host's `loopMemory` setting: the memory and swap limit
 * all loops of the host share. The store (`host-settings.ts`) judges with it
 * and the page can too, so the two never disagree about which value is good.
 * It therefore stays pure and browser-safe: it imports types and nothing else.
 */
import type { LoopMemory } from "./contracts";

/** What null, the unset setting, stands for. */
export const DEFAULT_LOOP_MEMORY = { high: "50%", swap: "25%" } as const satisfies LoopMemory;

/** The least memory the loops may be held to: below it they would only thrash. */
const MIN_HIGH = { "%": 10, G: 4 };
const MIN_SWAP = { "%": 0, G: 0 };

/**
 * Whether `value` is a size of at least `min`, and at most the whole host when
 * a percentage. Only the canonical spelling passes, because the value is handed
 * on as text and must have one reading.
 */
function sizeFits(value: unknown, min: Record<"%" | "G", number>): value is string {
  if (typeof value !== "string") return false;
  const parts = /^(0|[1-9][0-9]{0,5})([%G])$/.exec(value);
  if (parts === null) return false;
  const amount = Number(parts[1]);
  const unit = parts[2] as "%" | "G";
  return amount >= min[unit] && (unit === "G" || amount <= 100);
}

/** One plain sentence per bad field, for the operator; empty when both are fine. */
export function loopMemoryProblems(value: { high: unknown; swap: unknown }): string[] {
  const problems: string[] = [];
  if (!sizeFits(value.high, MIN_HIGH)) problems.push("Memory must be 10% to 100%, or at least 4G, in whole numbers.");
  if (!sizeFits(value.swap, MIN_SWAP)) problems.push("Swap must be 0% to 100%, or 0G or more, in whole numbers.");
  return problems;
}

/**
 * The setting `value` spells, or null for anything else. One bad field loses
 * the whole value: half of a limit paired with a default is a limit nobody chose.
 */
export function readLoopMemory(value: unknown): LoopMemory | null {
  if (value === "off") return "off";
  if (typeof value !== "object" || value === null) return null;
  const { high, swap } = value as { high?: unknown; swap?: unknown };
  return sizeFits(high, MIN_HIGH) && sizeFits(swap, MIN_SWAP) ? { high, swap } : null;
}
