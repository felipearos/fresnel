/**
 * The Agents page's model-update panel, as plain data (#851).
 *
 * `GET /api/lineup/updates` reports every `models.json` block of the project
 * with the stages it runs on an older Claude id. This turns that report into
 * what the panel draws: the blocks to ASK about, each with the answers it
 * offers, and the quiet ones — outdated, but pinned, snoozed, skipped or
 * moving by themselves — with the reason they are not asked.
 */
import type { ModelUpdateAgentView, ModelUpdateAnswer, ModelUpdateResult, ModelUpdatesView } from "../../lineup/contracts";

export interface UpdateCard {
  /** Stable across reads: the block's address. */
  key: string;
  /** What the operator calls it: the loop, the role, or `default`. */
  name: string;
  /** What kind of block it is, so a role default is not mistaken for one loop. */
  kind: string;
  agent: ModelUpdateAgentView;
  /** The distinct ids the block would move to, for the Update button. */
  targets: string[];
  /** Why a quiet block is not asked; null for one that is. */
  quiet: string | null;
}

export interface UpdatePanel {
  asking: UpdateCard[];
  quiet: UpdateCard[];
}

/** A block's address as one key, `*` standing for the file's own `default`. */
export const blockKey = (agent: Pick<ModelUpdateAgentView, "project" | "block">): string =>
  `${agent.project ?? "*"}/${agent.block}`;

export function blockLabel(agent: Pick<ModelUpdateAgentView, "project" | "block">): { name: string; kind: string } {
  if (agent.project === null) return { name: "default", kind: "every project's fallback lineup" };
  if (agent.block === "default") return { name: "default", kind: "this project's fallback lineup" };
  if (agent.block.startsWith("@")) {
    const role = agent.block.slice(1);
    return { name: role, kind: `every ${role} loop without a block of its own` };
  }
  return { name: agent.block, kind: "agent" };
}

/** Why an outdated block is not being asked, in the operator's words; `day` (the page's `tf.date`) writes a snooze's end. */
export function quietReason(agent: ModelUpdateAgentView, nowMs: number, day: (iso: string) => string): string {
  if (agent.malformed) return "pinned: its updates setting could not be read, so nothing changes";
  if (agent.policy === "pinned") return "pinned: never asked";
  if (agent.policy === "auto") return "updates itself at its next start";
  if (agent.snoozedUntil !== null && Date.parse(agent.snoozedUntil) > nowMs) return `snoozed until ${day(agent.snoozedUntil)}`;
  return `skipped ${[...new Set(agent.outdated.map((stage) => stage.latest))].join(", ")}`;
}

/** The panel for one report: asking blocks first, then the quiet ones; blocks with nothing outdated are left out. */
export function updatePanel(view: ModelUpdatesView, nowMs: number, day: (iso: string) => string): UpdatePanel {
  const panel: UpdatePanel = { asking: [], quiet: [] };
  for (const agent of view.agents) {
    if (agent.outdated.length === 0) continue;
    const card: UpdateCard = {
      key: blockKey(agent),
      ...blockLabel(agent),
      agent,
      targets: [...new Set(agent.outdated.map((stage) => stage.latest))],
      quiet: agent.ask ? null : quietReason(agent, nowMs, day),
    };
    (agent.ask ? panel.asking : panel.quiet).push(card);
  }
  return panel;
}

/**
 * The panel's one line while it is folded; null when there is nothing to say.
 * Agents that already moved are named only when no other is behind: they need
 * no answer, just their next start.
 */
export function updatesLine(asking: number, quiet: number, moved: number): string | null {
  const behind = asking + quiet;
  if (behind > 0) {
    const notAsking = quiet === 0 ? "" : asking === 0 ? ", not asking" : `, ${quiet} not asking`;
    return `${behind} ${behind === 1 ? "agent runs" : "agents run"} an older model${notAsking}`;
  }
  if (moved === 0) return null;
  return moved === 1 ? "1 waits for its next start" : `${moved} wait for their next start`;
}

/** The request body `POST /api/lineup/updates/answer` takes for one card. */
export function answerBody(agent: Pick<ModelUpdateAgentView, "project" | "block">, answer: ModelUpdateAnswer): Record<string, unknown> {
  return agent.project === null ? { fileDefault: true, answer } : { block: agent.block, answer };
}

/** What the panel says once an answer landed; `day` (the page's `tf.date`) writes a snooze's end. */
export function answerMessage(result: ModelUpdateResult, day: (iso: string) => string): string {
  const { name } = blockLabel(result);
  const moved = result.changes.length;
  const stages = `${moved} stage${moved === 1 ? "" : "s"}`;
  switch (result.answer) {
    case "update":
      return moved === 0 ? `${name}: nothing to move.` : `${name}: moved ${stages}. It runs the new model from its next start.`;
    case "auto":
      return `${name}: moves to the latest model by itself at every start${moved === 0 ? "" : `; moved ${stages} now`}.`;
    case "snooze":
      return `${name}: asked again ${result.agent?.snoozedUntil ? `after ${day(result.agent.snoozedUntil)}` : "in a week"}.`;
    case "skip":
      return `${name}: not asked again until a newer model ships.`;
    case "pin":
      return `${name}: pinned. Never asked again.`;
    case "ask":
      return `${name}: asked again whenever it falls behind.`;
  }
}

/** One choice of a card's ⋯ menu: the answer it sends, what it says, and what it does. */
export interface MenuAnswer {
  answer: ModelUpdateAnswer;
  label: string;
  hint: string;
}

/**
 * The answers beyond Update and Not now, most hands-off first. "Always keep
 * updated" leads: it is the answer that ends the questions by moving, where
 * Skip and Never end them by staying.
 */
export const menuAnswers = (card: Pick<UpdateCard, "name">): MenuAnswer[] => [
  { answer: "auto", label: `Always keep ${card.name} updated`, hint: "Moves now, and at every start after a release" },
  { answer: "skip", label: "Skip this release", hint: "Ask again when a newer model ships" },
  { answer: "pin", label: `Never update ${card.name}`, hint: "Pin its models; no more questions" },
];

/** A stage's change, short: `implement: opus-5-1 → opus-5-5`, the shared `claude-` prefix dropped. */
export const stageChange = (stage: { stage: string; model: string; latest: string }): string =>
  `${stage.stage}: ${stage.model.replace(/^claude-/, "")} → ${stage.latest.replace(/^claude-/, "")}`;
