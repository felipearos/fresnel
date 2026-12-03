/**
 * The project's health as the header's pills and the Agents page's summary
 * both count it: one split, so the two never disagree. Takes each loop's tone
 * (`toneOf(loop.loopStatus)`) rather than the loops, so it stays free of the
 * UI module that owns the tone words (`shell-parts.tsx`, which a model must
 * not import: the root typecheck has no JSX).
 */

/** `shell-parts`' `Tone`, spelled out here for the reason above. */
type Tone = "good" | "warn" | "bad" | "info" | "done" | "neutral";

export interface LoopHealth {
  /** Running fine or busy: `good` and `info` alike. */
  healthy: number;
  attention: number;
  failing: number;
}

export function loopHealth(tones: readonly Tone[]): LoopHealth {
  const count = (tone: Tone) => tones.filter((each) => each === tone).length;
  return { healthy: count("good") + count("info"), attention: count("warn"), failing: count("bad") };
}

export interface HealthPill {
  tone: "good" | "warn" | "bad";
  label: "healthy" | "attention" | "failing";
  count: number;
}

/** The header's pills: a zero says nothing in a bar this small, so it is left out. */
export function healthPills(health: LoopHealth): HealthPill[] {
  const pills: HealthPill[] = [
    { tone: "good", label: "healthy", count: health.healthy },
    { tone: "warn", label: "attention", count: health.attention },
    { tone: "bad", label: "failing", count: health.failing },
  ];
  return pills.filter((pill) => pill.count > 0);
}
