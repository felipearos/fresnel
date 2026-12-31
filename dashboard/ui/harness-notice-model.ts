/**
 * The strip about the harness the agents run (#941) and the sheet it opens, as
 * a pure function: from `GET /api/harness-version`, nothing to show or what to
 * draw. The view (`harness-notice.tsx`) only draws it.
 *
 * How far an update has got is counted here from the agents the reading marks
 * as asked, never from what this page remembers: so a page that is reloaded,
 * or opened on another device, says the same.
 *
 * That no running agent was found, or that one's version could not be told, is
 * said inside the sheet and never raises the strip.
 */
import { harnessUpdatable, type HarnessCheckoutView, type HarnessLoopView, type HarnessVersionView } from "../contracts";
import { plural } from "./doctor-model";

export interface HarnessAgent {
  project: string;
  loop: string;
}

/** One project's share of an update that is under way. */
export interface HarnessProgressRow {
  project: string;
  done: number;
  total: number;
  /** Who is not done yet, and what it waits for: "rita finishes #6310". */
  waiting: string[];
}

export interface HarnessNoticeView {
  kind:
    | "starting" // Getting the new code: nobody is asked yet.
    | "updating" // Asked agents finish their work first.
    | "failed" // The last press came to nothing, or an agent did not take it.
    | "ready"
    | "waiting" // Only paused agents are left.
    | "blocked" // There is new code that cannot be installed.
    | "restart" // Agents that need one restart by hand.
    | "unchecked";
  /** Whether it needs somebody: a mark and a colour of its own. */
  warn: boolean;
  /** The strip's one line; and the sheet's title, where it has no better one. */
  line: string;
  title: string;
  /** What is wrong, in sentences. */
  problems: string[];
  /** The changes to install, newest first. */
  changes: { subjects: string[]; more: number } | null;
  /** Who restarts on a press: "26 in 6 projects"; null when nothing can be pressed. */
  restarts: string | null;
  progress: { done: number; total: number; rows: HarnessProgressRow[] } | null;
  /** On code that cannot update itself while it runs. */
  cannot: HarnessAgent[];
  /** Asked, and it did not work. */
  failed: (HarnessAgent & { why: string })[];
  /** Whose version could not be told. */
  unsure: HarnessAgent[];
  /** The words of the button; null when there is nothing to press. */
  action: string | null;
}

const nameOf = ({ project, loop }: HarnessAgent): HarnessAgent => ({ project, loop });
const same = (a: HarnessAgent, b: HarnessAgent): boolean => a.project === b.project && a.loop === b.loop;

const isWaiting = ({ reload }: HarnessLoopView): boolean => reload?.state === "asked" || reload?.state === "paused";
/** Of the ones asked: a loop that reloaded is done, even when the code has moved on again since. One whose version is not known is not said to be. */
const isDone = (loop: HarnessLoopView): boolean => loop.harness !== "unknown" && !isWaiting(loop) && loop.reload?.state !== "failed" && loop.reload?.state !== "cannot";

function waitsFor({ loop, reload }: HarnessLoopView): string {
  if (reload?.state === "paused") return `${loop} is paused, and updates when you resume it`;
  return reload?.ticket == null ? `${loop} finishes its work` : `${loop} finishes #${String(reload.ticket)}`;
}

function progressOf(loops: readonly HarnessLoopView[]): HarnessNoticeView["progress"] {
  const asked = loops.filter((loop) => loop.asked === true || isWaiting(loop));
  if (asked.length === 0) return null;
  const rows = [...new Set(asked.map(({ project }) => project))].map((project) => {
    const own = asked.filter((loop) => loop.project === project);
    return { project, done: own.filter(isDone).length, total: own.length, waiting: own.filter(isWaiting).map(waitsFor) };
  });
  return { done: asked.filter(isDone).length, total: asked.length, rows };
}

/** Two checkouts are mostly missing the same changes, so they are not added up. */
function changesOf(behind: readonly HarnessCheckoutView[]): HarnessNoticeView["changes"] & { count: number } | null {
  const missing = behind.flatMap((checkout) => checkout.missing ?? []);
  const most = missing.reduce<(typeof missing)[number] | null>((held, next) => (held === null || next.count > held.count ? next : held), null);
  return most === null ? null : { count: most.count, subjects: most.subjects, more: most.more };
}

/** The agents a press restarts: every running one of a checkout that gets new code, and the ones left on old code of the others. */
function restartedBy({ state, loops }: HarnessCheckoutView): HarnessLoopView[] {
  return loops.filter(
    ({ harness, reload }) =>
      harness !== "unknown" && reload?.state !== "cannot" && (state === "behind" || (harness === "old" && (reload === undefined || reload.state === "not-asked" || reload.state === "failed"))),
  );
}

function restartWords(loops: readonly HarnessAgent[], nameOfProject: (id: string) => string): string {
  if (loops.length === 0) return "None";
  const projects = new Set(loops.map(({ project }) => project));
  return `${String(loops.length)} in ${projects.size === 1 ? nameOfProject(loops[0]!.project) : `${String(projects.size)} projects`}`;
}

/** Which copy of the harness it is about; said only when there are several, since a path is nothing the normal case needs. */
const placeOf = (view: HarnessVersionView, { path }: HarnessCheckoutView): string => (view.checkouts.length > 1 ? ` in ${path}` : "");

function problemsOf(view: HarnessVersionView): string[] {
  const said: string[] = [];
  if (view.problem !== null) said.push(`The check failed: ${view.problem}.`);
  for (const checkout of view.checkouts) {
    if (checkout.state === "unknown") said.push(`Could not check for new code${placeOf(view, checkout)}${checkout.reason === null ? "" : `: ${checkout.reason}`}.`);
    if (checkout.update !== null && "why" in checkout.update) {
      said.push(`The new code cannot be installed${placeOf(view, checkout)}: ${checkout.update.why}. This has to be fixed on the machine first.`);
    }
  }
  if (view.loops === "unreadable" && view.problem === null) said.push("Could not tell which agents are running.");
  return said;
}

/**
 * What to draw for a reading; null when there is nothing to show. `pressedAt`
 * is the update this page was just told has begun: a hosted page's reading can
 * be a minute behind it. `nameOfProject` is what a project is called.
 */
export function harnessNotice(view: HarnessVersionView | null, pressedAt: string | null = null, nameOfProject: (id: string) => string = (id) => id): HarnessNoticeView | null {
  // `readAt` is null until the server has taken its first reading.
  if (view === null || view.readAt === null) return null;
  const run = view.update ?? null;
  const ahead = pressedAt !== null && (run === null || Date.parse(run.startedAt) < Date.parse(pressedAt));
  const starting = ahead || (run !== null && run.endedAt === null);

  const loops = view.checkouts.flatMap((checkout) => checkout.loops);
  const updatable = view.checkouts.filter(harnessUpdatable);
  const changes = changesOf(updatable);
  const restarted = updatable.flatMap(restartedBy);
  const progress = progressOf(loops);
  const cannot = loops.filter(({ reload }) => reload?.state === "cannot").map(nameOf);
  const own = loops.flatMap((loop) => (loop.reload?.state === "failed" ? [{ ...nameOf(loop), why: loop.reload.why ?? "it did not say why" }] : []));
  // What the last press could not ask, unless it is on the newest code by now or its own failure is said above.
  const unasked = (run?.failed ?? []).filter((entry) => !own.some((loop) => same(loop, entry)) && !loops.some((loop) => same(loop, entry) && (loop.harness === "current" || isWaiting(loop))));
  const failed = [...own, ...unasked];
  const problems = problemsOf(view);
  const runFailed = run !== null && run.problem !== null && updatable.length > 0;

  const facts = {
    problems,
    changes: changes === null ? null : { subjects: changes.subjects, more: changes.more },
    restarts: null,
    progress: null,
    cannot,
    failed,
    unsure: loops.filter(({ harness }) => harness === "unknown").map(nameOf),
    action: null,
  };
  const waits = (state: "asked" | "paused"): boolean => loops.some(({ reload }) => reload?.state === state);
  if (starting) return { ...facts, kind: "starting", warn: false, line: "Updating…", title: "Updating…" };
  const underWay = (kind: "updating" | "waiting"): HarnessNoticeView => {
    const line = `Updating · ${String(progress!.done)} of ${plural(progress!.total, "agent")}`;
    // What is new since is offered once this one is through.
    return { ...facts, changes: null, kind, warn: false, line, title: line, progress };
  };
  if (waits("asked")) return underWay("updating");
  const press = { restarts: restartWords(restarted, nameOfProject), action: restarted.length === 0 ? "Update" : "Update all agents" };
  if (runFailed) return { ...facts, ...press, kind: "failed", warn: true, line: "The update did not work", title: "The update did not work", problems: [run.problem!, ...problems], action: "Try again" };
  if (updatable.length > 0) {
    if (changes === null && own.length > 0 && own.length === restarted.length) {
      const line = own.length === 1 ? `${own[0]!.loop} did not update` : `${plural(own.length, "agent")} did not update`;
      return { ...facts, ...press, kind: "failed", warn: true, line, title: line, action: "Try again" };
    }
    const what = changes === null ? plural(restarted.length, "agent") : plural(changes.count, "change");
    return { ...facts, ...press, kind: "ready", warn: false, line: `Update ready · ${what}`, title: "Update the agents?" };
  }
  // What a pause holds back is said beside whatever else is wrong.
  const held = { ...facts, progress: waits("paused") ? progress : null };
  const blocked = view.checkouts.filter(({ update }) => update !== null && "why" in update);
  if (blocked.length > 0) {
    const missed = changesOf(blocked)!;
    return { ...held, changes: { subjects: missed.subjects, more: missed.more }, kind: "blocked", warn: true, line: "An update cannot be installed", title: "An update cannot be installed" };
  }
  if (cannot.length > 0) {
    const line = cannot.length === 1 ? `${cannot[0]!.loop} needs a restart` : `${plural(cannot.length, "agent")} need a restart`;
    return { ...held, kind: "restart", warn: true, line, title: line };
  }
  if (view.problem !== null || view.checkouts.some(({ state }) => state === "unknown")) {
    return { ...held, kind: "unchecked", warn: true, line: "Could not check for updates", title: "Could not check for updates" };
  }
  return waits("paused") ? underWay("waiting") : null;
}

/** Whether the reading is about to change: while an update goes on, the page asks for it more often. */
export const followsUpdate = (notice: HarnessNoticeView | null): boolean => notice !== null && (notice.kind === "starting" || notice.kind === "updating");
