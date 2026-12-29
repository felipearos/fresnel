/**
 * The header's Agents menu: one button for the Verifier, Sentinel, Reviewer and
 * Difficulty routing sheets, whose rows say each sheet's state before it is opened
 * (on in observe, off, not set up, a routing with problems) or why there is none
 * (no loop, local only). The menu has a Reviewer row only with a reviewer loop.
 * Kept apart from the React so the words and tones are tested without a DOM.
 */
import type { JavView, ReviewerView, SentinelView, VerifierView } from "../contracts";

export type MenuTone = "good" | "warn" | "bad" | "idle";
export type MenuSheet = "verifier" | "sentinel" | "reviewer" | "routing";

export interface MenuEntry {
  sheet: MenuSheet;
  label: string;
  /** The short state beside the label. */
  state: string;
  tone: MenuTone;
  /** False: the row explains why there is no sheet, and opens none. */
  available: boolean;
}

const LABELS: Record<MenuSheet, string> = { verifier: "Verifier", sentinel: "Sentinel", reviewer: "Reviewer", routing: "Difficulty routing" };

/**
 * A verifier's, sentinel's or reviewer's row. Without a loop holding the role, or
 * on the remote dashboard (whose server has no rules routes), there is no sheet,
 * and the row says which; a read still in flight is neutral, never a guess.
 */
export function agentEntry(
  sheet: "verifier" | "sentinel" | "reviewer",
  {
    rostered,
    remote,
    view,
    failed = false,
  }: { rostered: boolean; remote: boolean; view: VerifierView | SentinelView | ReviewerView | null; failed?: boolean },
): MenuEntry {
  const label = LABELS[sheet];
  if (!rostered) return { sheet, label, state: "no loop", tone: "idle", available: false };
  if (remote) return { sheet, label, state: "local only", tone: "idle", available: false };
  // A failed read is never shown as healthy: not a "…" still loading, nor the
  // last state it read, which may since have changed.
  if (failed) return { sheet, label, state: "unreadable", tone: "bad", available: true };
  if (view === null) return { sheet, label, state: "…", tone: "idle", available: true };
  // The menu reads `?pending=skip`, so an open setup PR is not known here; the sheet shows it.
  // A reviewer needs no block: without one it runs on the defaults, so it is on.
  if (!view.configured && sheet !== "reviewer") return { sheet, label, state: "not set up", tone: "warn", available: true };
  if (view.rules?.enabled === false) return { sheet, label, state: "off", tone: "warn", available: true };
  return { sheet, label, state: `on · ${view.rules?.mode ?? "observe"}`, tone: "good", available: true };
}

/** The routing row: its problems first, since every loop's pick fails while it has any. */
export function routingEntry(view: JavView | null, failed = false): MenuEntry {
  const base = { sheet: "routing" as const, label: LABELS.routing, available: true };
  if (failed) return { ...base, state: "unreadable", tone: "bad" };
  if (view === null) return { ...base, state: "…", tone: "idle" };
  const problems = view.problems.length;
  if (problems > 0) return { ...base, state: `${problems} ${problems === 1 ? "problem" : "problems"}`, tone: "bad" };
  if (!view.config.enabled) return { ...base, state: "off", tone: "idle" };
  const labels = view.config.labels.length;
  return { ...base, state: `on · ${labels} ${labels === 1 ? "label" : "labels"}`, tone: "good" };
}

const RANK: Record<MenuTone, number> = { idle: 0, good: 1, warn: 2, bad: 3 };

/** The button's dot: the worst row, so a problem shows without opening the menu. */
export const worstTone = (entries: readonly MenuEntry[]): MenuTone =>
  entries.reduce<MenuTone>((worst, entry) => (RANK[entry.tone] > RANK[worst] ? entry.tone : worst), "idle");
