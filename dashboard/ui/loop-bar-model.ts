/**
 * What the action bar of a loop's page holds on a phone (#1010): the one
 * action its state asks for, the rows of the Controls sheet beside it, and
 * one line for the last command's answer. Pure: `controlsFor` decides what
 * applies, `mainAction` what leads and `phoneMenu` what there is, so the bar
 * offers neither more nor less than the agent's menu does.
 */
import type { DashboardLoop } from "../contracts";
import { type MenuItem, mainAction, phoneMenu } from "./agent-actions-model";
import { type Answer, type LoopControls, headlineOf } from "./control-model";

export interface LoopBar {
  /** Null when the state asks for none: Controls then takes the width. */
  main: MenuItem | null;
  /** `main` is drawn off: the controls have not been read. */
  reading: boolean;
  /** "Stop loop…", at the far side of Continue; it opens the confirmation. */
  deny: MenuItem | null;
}

/** The rows of the Controls sheet, by group; a group with nothing that applies is empty. */
export interface LoopSheet {
  pause: MenuItem[];
  /** What else the state offers: a held phase again, a gate to disarm, a plain start. */
  hold: MenuItem[];
  giveBack: MenuItem[];
  restart: MenuItem | null;
  /** Under the heading "Stop <loop>", so the labels do not say Stop again. */
  stop: MenuItem[];
}

/** One word and no scope, whatever the role: the choice of a boundary is in the sheet. */
const PAUSE: MenuItem = { id: "pause", label: "Pause", icon: "pause", run: { kind: "send", action: "pause" } };

/** The bar's buttons. */
export function loopBar(entry: DashboardLoop, controls: LoopControls): LoopBar {
  const deny = phoneMenu(controls).last.find((item) => item.id === "deny") ?? null;
  const main = mainAction(entry, controls);
  if (main !== null) return { main, reading: false, deny };
  // Without a checkout the view may never be read, so Pause would stay drawn off for good.
  if (!entry.present || !(controls.canPause || controls.unavailable)) return { main: null, reading: false, deny };
  // Drawn off rather than left out while unread, so the bar does not move under a thumb once the view comes.
  return { main: PAUSE, reading: controls.unavailable, deny };
}

type Group = "pause" | "hold" | "giveBack" | "restart" | "stop";

/** Read from what an item does, not from its id; what no other group takes is in `hold`, so nothing is lost. */
function groupOf({ run }: MenuItem): Group {
  if (run.kind === "send" && run.action === "pause") return "pause";
  if (run.kind !== "confirm") return "hold";
  switch (run.confirm.kind) {
    case "claim":
      return "giveBack";
    case "restart":
      return "restart";
    case "stop":
    case "stop-now":
      return "stop";
    default:
      return "hold";
  }
}

/** The first rows of `hold`, in this order; any other item follows in the menu's order. */
const HOLD_FIRST = ["retry-phase", "start", "stop-asking"];
const holdRank = ({ id }: MenuItem): number => {
  const at = HOLD_FIRST.indexOf(id);
  return at === -1 ? HOLD_FIRST.length : at;
};

/** A stop's label under its heading. "Right now" says what it costs, since no heading does. */
function underStop(item: MenuItem): MenuItem {
  if (item.run.kind !== "confirm") return item;
  const { confirm } = item.run;
  if (confirm.kind === "stop-now") return { ...item, label: "Right now (cut it short)…" };
  return confirm.kind === "stop" ? { ...item, label: `After this ${confirm.scope}…` } : item;
}

/** The rows of the Controls sheet. The bar's Pause is here too, beside the other boundary; its other buttons are not. */
export function loopSheet(entry: DashboardLoop, controls: LoopControls): LoopSheet {
  const { main, deny } = loopBar(entry, controls);
  const { items, last } = phoneMenu(controls);
  // The sheet is on the loop's own page, and Models has its place there.
  const rows = [...items, ...last].filter(({ run }) => run.kind !== "page" && run.kind !== "models");
  const group = (name: Group) => rows.filter((item) => groupOf(item) === name);
  return {
    pause: group("pause"),
    hold: group("hold")
      .filter((item) => item.id !== main?.id && item.id !== deny?.id)
      .sort((a, b) => holdRank(a) - holdRank(b)),
    giveBack: group("giveBack"),
    restart: group("restart")[0] ?? null,
    stop: group("stop").map(underStop),
  };
}

export interface LoopAnswer {
  tone: "good" | "info" | "warn" | "bad";
  title: string;
}

/**
 * One line for the last command's answer. Null with no answer, and for a
 * start, a restart, a Stop now and a Pick up: the page has its own words for
 * those four (the look tables in `controls.tsx`), which the component passes.
 */
export function loopAnswer(last: Answer | null, lastBody: Record<string, unknown> | null): LoopAnswer | null {
  if (last === null) return null;
  if ("failed" in last) return { tone: "bad", title: "The command could not be sent" };
  if (last.action === "start" || last.action === "restart-to-apply" || last.action === "stop-now" || last.action === "resume-work") return null;
  const { title } = headlineOf(last, lastBody);
  switch (last.outcome) {
    case "applied":
      // Until the loop's record shows it, it is only on its way.
      return { tone: last.recorded ? "good" : "info", title };
    case "replayed":
      return { tone: "good", title };
    case "deferred":
      return { tone: "info", title };
    case "needs-reconfirmation":
      return { tone: "warn", title };
    case "refused":
    case "not-for-this-loop":
      return { tone: "bad", title };
  }
}
