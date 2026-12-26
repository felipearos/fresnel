/**
 * What a stuck ticket waits for, and who acts next on any ticket (`whoActs`,
 * #942): the one rule every list and card of the page reads.
 *
 * Stuck tickets are split the way an operator acts on them: the ones a probe
 * watches (parked), the ones waiting only on a person applying a migration, the
 * ones the ci-doctor will clear by itself, and the ones stuck for any other
 * reason, which a person has to look at.
 *
 * A `ci-flake` has its own group because the operator has NOTHING to do about
 * it: `ci-doctor/unpark.ts` puts the ticket back in front of its coder once
 * the flake is diagnosed, and `prompts/ci-doctor.md` calls it, so it is work
 * in hand rather than work waiting. Until felipearos/ralph#157 landed that
 * route did not exist and this file sorted a flake with the other reasons for
 * exactly that reason; now it would be a ticket filed under "needs triage"
 * that needs none (felipearos/ralph#160, third acceptance criterion).
 *
 * An `unknown` reason still sorts with the other reasons: nothing says it is a
 * migration OR a flake, so it needs a look either way.
 *
 * The groups are a PARTITION. An operator reads the counts as a split of
 * what is stuck, and a ticket in two groups would make the backlog look larger
 * than it is.
 */
import type {
  DashboardLoop,
  FrontierView,
  HumanReason,
  LoopRole,
  ParkCondition,
  ParkReason,
  PullStatusView,
  StuckReason,
  TicketFactsView,
} from "../contracts";

export interface StuckGroups {
  /**
   * Parked on a wake condition a model-free probe watches (#776/#777): nobody
   * has to act until the condition holds or the budget runs out. Checked before
   * the kind split, so a live-parked migration ticket sits here and not in
   * `migration`; a spent park falls back to a group a person acts on — its
   * migration, or `other` (never `doctor`, whose panel says nobody acts). So
   * does a live park only a person can end (`personEnds`): the probe watches
   * it, but somebody has to act (#942).
   */
  parked: StuckReason[];
  migration: StuckReason[];
  /** Parked on a flaky test: the ci-doctor's to clear, not a person's. */
  doctor: StuckReason[];
  other: StuckReason[];
}

export function stuckGroups(view: Pick<FrontierView, "stuckReasons">, loops: readonly ActorLoop[], nowMs: number): StuckGroups {
  const groups: StuckGroups = noStuckGroups();
  for (const reason of view.stuckReasons) {
    const group =
      reason.park !== null && parkWaits(reason.park, nowMs)
        ? "parked"
        : reason.kind === "migration"
          ? "migration"
          : // A spent park on a flake is a person's now, not the doctor's:
            // the doctor's panel says nobody here acts, and that would hide it.
            // So is any flake on a project whose roster has no doctor.
            reason.kind === "ci-flake" && reason.park === null && loops.some((loop) => loop.role === "ci-doctor")
            ? "doctor"
            : "other";
    groups[group].push(reason);
  }
  return groups;
}

/**
 * The empty partition — what a backlog that could not be read shows.
 *
 * Exported so a caller never writes the literal out: an object literal with
 * the groups spelled by hand is how a reader came to be one group behind the
 * interface, which typechecks for every caller that only reads two of them.
 */
export const noStuckGroups = (): StuckGroups => ({ parked: [], migration: [], doctor: [], other: [] });

/** Each stuck ticket's reason by number, for the rows that only carry a label. */
export const stuckReasonsByNumber = (view: FrontierView): Map<number, StuckReason> =>
  new Map(view.stuckReasons.map((reason) => [reason.number, reason]));

/**
 * The short word a badge shows for a stuck ticket.
 *
 * Three readings, because they wait on three different things: a migration on a
 * person with database access, a `ci-flake` on the ci-doctor
 * (felipearos/ralph#155), and anything else on human triage, which keeps the
 * loop's label so the operator knows whose it is. Without the flake case a
 * ticket the doctor is already on reads identically to one waiting on a
 * person, which is the whole reason the kind exists. A park outranks all
 * three: while it is live nobody waits on a person, and once it is spent the
 * badge has to say so rather than fall back to a kind that hides it — except a
 * migration, whose "needs migration" already names the person's next step.
 */
export function stuckWord(label: string, reason: StuckReason | undefined, nowMs: number): string {
  if (reason?.park && parkLive(reason.park, nowMs)) return "parked";
  if (reason?.kind === "migration") return "needs migration";
  if (reason?.park) return "park ran out";
  if (reason?.kind === "ci-flake") return "flaky test";
  return label;
}

/**
 * Whether a park still holds the ticket: not expired, not escalated, and its
 * budget not run out by the page's own clock — the frontier view the park came
 * in can be older than the page, so its `expired` alone can lag.
 */
export function parkLive(park: ParkReason, nowMs: number): boolean {
  return !park.expired && park.escalatedAt === null && Date.parse(park.budgetUntil) > nowMs;
}

/** A wake condition in plain words, for a person reading why a ticket waits. */
export function conditionText(condition: ParkCondition): string {
  switch (condition.kind) {
    case "reference":
      return `${condition.ref} to land`;
    case "check":
      return `check ${condition.name} green ${condition.on === "pr" ? "on the PR" : "on main"}`;
    case "step":
      return `${condition.check} step ${condition.step} green`;
    case "label-removed":
      return `label ${condition.label} removed`;
    case "hold-lifted":
      return "a person to take `hold` off the PR";
    case "migration-lane":
      return "the PR whose migration goes first to land";
  }
}

/**
 * A remaining span, as `backlog-model.ts`'s `duration` reads one. A local copy
 * because `backlog-model.ts` imports this module for `parkText`, and importing
 * it back would make the two a cycle.
 */
function remaining(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

/**
 * One line on a park: what a live one waits for and how long it has left, or,
 * once spent, which condition never held — the thing a person now has to act
 * on.
 */
export function parkText(park: ParkReason, nowMs: number): string {
  // A hold never runs out, so it has no time left to show.
  if (park.condition.kind === "hold-lifted") return `parked: waiting for ${conditionText(park.condition)}`;
  if (parkLive(park, nowMs)) {
    return `parked: waiting for ${park.summary} · ${remaining(Date.parse(park.budgetUntil) - nowMs)} left`;
  }
  const spent = `park ran out: ${conditionText(park.condition)} never held`;
  return park.escalatedAt === null ? spent : `${spent} · escalated`;
}

/* ---------------------------------------------------------- who acts next */

/** What the rule reads of a loop: its name, its role, and whether its supervisor is up. */
export type ActorLoop = Pick<DashboardLoop, "loop" | "role" | "supervisor">;

/** Who has to move a ticket on: the operator, an agent, what it waits for, another person, or nobody. */
export const ACTOR_KINDS = ["you", "loop", "medic", "doctor", "wait", "person", "nobody"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

/** Who acts next on a ticket, and one line saying why (#942). */
export interface NextActor {
  who: ActorKind;
  /** How a chip names them: "You", a loop's name, "A medic", "Waiting", "Nobody". */
  name: string;
  /** False for a named loop whose supervisor is not alive; null when that does not apply. */
  running: boolean | null;
  line: string;
  /** What decided it, so a list can group the tickets that wait on the operator by kind. */
  because: "human" | "block" | "park" | "pull" | "claim" | "assigned";
  /** For "Nobody": the running loop that takes it before new work, so nobody has to act. */
  next?: string;
}

/** One open ticket, as the rule reads it. */
export interface ActorTicket {
  /** The `<loop>-blocked` label it carries. */
  stuck: string | null;
  /** Its block record, when one was found. */
  reason: StuckReason | undefined;
  human: HumanReason | null;
  /** What is wrong with its repository label, for `no-repository` (#918). */
  detail: string | null;
  /** Its entry in `inFlight`. */
  claim: Pick<FrontierView["inFlight"][number], "loop" | "claim"> | null;
  /** It waits behind another open ticket, so the frontier never says whether it is claimed. */
  behind: boolean;
  /** It is assigned to the operator. */
  mine?: boolean;
  /** Its pull request; a merged one decides nothing. */
  pull: PullStatusView | undefined;
}

/** Why a ticket waits on a person who never blocked it, in the words every list uses. */
export const HUMAN_WHY: Record<HumanReason, string> = {
  "ready-for-human": "triaged for a person",
  "needs-info": "waits on its reporter",
  held: "held out of scope",
  untriaged: "untriaged, and no triager runs",
  "no-repository": "does not say which repository builds it",
};

/**
 * Whether only a person can end a park: somebody has to take `hold` or a named
 * label off. A probe watches these like any other, but nothing will change
 * until a person acts.
 */
export const personEnds = (park: ParkReason): boolean =>
  park.condition.kind === "hold-lifted" || park.condition.kind === "label-removed";

/** Whether a park is a wait nobody here has to act on: live, and not one only a person can end. */
export const parkWaits = (park: ParkReason, nowMs: number): boolean => parkLive(park, nowMs) && !personEnds(park);

/** What a wake condition names: the PR, issue, check or step to look at. */
function conditionSubject(condition: ParkCondition): string | null {
  switch (condition.kind) {
    case "reference":
      return condition.ref;
    case "check":
      return condition.name;
    case "step":
      return condition.step;
    default:
      return null;
  }
}

/** Whether `text` names `subject` whole, so `#70` is not found in `#700`. */
function names(text: string, subject: string): boolean {
  const at = text.indexOf(subject);
  return at !== -1 && !/^\d/.test(text.slice(at + subject.length));
}

const alive = (loop: ActorLoop): boolean => loop.supervisor === "alive";

const you = (because: NextActor["because"], line: string): NextActor => ({ who: "you", name: "You", running: null, line, because });
const waiting = (because: NextActor["because"], line: string): NextActor => ({ who: "wait", name: "Waiting", running: null, line, because });

const ACTOR_OF: Partial<Record<LoopRole, ActorKind>> = { "pr-medic": "medic", "ci-doctor": "doctor" };

/** A loop by name, or by the label as written when no loop on the roster owns it. */
function byLoop(name: string, label: string, loops: readonly ActorLoop[], line: string): NextActor {
  const loop = loops.find((entry) => entry.loop === name);
  if (loop === undefined) return { who: "loop", name: label, running: null, line, because: "claim" };
  return { who: ACTOR_OF[loop.role] ?? "loop", name: loop.loop, running: alive(loop), line, because: "claim" };
}

/** Rows 1 to 4: a ticket under a block. */
function blockedActor({ reason, pull }: ActorTicket, loops: readonly ActorLoop[], nowMs: number): NextActor {
  const park = reason?.park ?? null;
  const why = reason?.reason ?? null;
  // A hold never runs out (`parkText`), whatever its budget says.
  if (park !== null && (parkLive(park, nowMs) || park.condition.kind === "hold-lifted")) {
    if (personEnds(park)) {
      const pr = park.pr ?? reason?.pr ?? pull?.pr ?? null;
      const act =
        park.condition.kind === "label-removed"
          ? `decide, then take \`${park.condition.label}\` off`
          : `take \`hold\` off ${pr === null ? "the PR" : `PR #${pr}`}`;
      return you("block", `${act}: ${why ?? (park.summary || "no block reason found")}`);
    }
    const condition = conditionText(park.condition);
    const subject = conditionSubject(park.condition);
    const summary = park.summary || condition;
    // The summary is the loop's own words, and need not name what it waits for.
    return waiting("park", `waits for ${summary}${subject === null || names(summary, subject) ? "" : ` (${condition})`}`);
  }
  if (reason?.kind === "ci-flake" && park === null) {
    const doctors = loops.filter((loop) => loop.role === "ci-doctor");
    const doctor = doctors.find(alive) ?? doctors[0];
    if (doctor !== undefined) return { who: "doctor", name: doctor.loop, running: alive(doctor), line: "flaky test", because: "block" };
  }
  const parts: string[] = [];
  if (park !== null) parts.push(parkText(park, nowMs));
  if (why !== null) parts.push(why);
  else if (park === null) parts.push("no block reason found");
  if (reason?.kind === "migration" && reason.migration !== null && !why?.includes(reason.migration)) parts.push(reason.migration);
  return you(park === null ? "block" : "park", parts.join(" · "));
}

/** The owners of a PR's `<loop><suffix>` labels, as written before the suffix. */
const owners = (labels: readonly string[], suffix: string): string[] =>
  labels.filter((label) => label.length > suffix.length && label.endsWith(suffix)).map((label) => label.slice(0, -suffix.length));

/**
 * Who acts next on one ticket, or null when nothing needs saying (ready,
 * green, tests running, behind another ticket). The one rule the flow cards,
 * the Backlog, the side panel and the three lists of what waits for the
 * operator read, so they cannot disagree. The first case that matches decides;
 * `dashboard/README.md` has the table in the same order.
 *
 * A PR whose labels are not known decides nothing: "nobody has it" from a read
 * that failed would send the operator after work a medic is already doing.
 */
export function whoActs(ticket: ActorTicket, loops: readonly ActorLoop[], nowMs: number): NextActor | null {
  if (ticket.stuck !== null || ticket.reason !== undefined) return blockedActor(ticket, loops, nowMs);
  if (ticket.human !== null) return you("human", ticket.detail ?? HUMAN_WHY[ticket.human]);

  const pull = ticket.pull !== undefined && ticket.pull.state !== "merged" ? ticket.pull : undefined;
  const labels = pull?.labels;
  const known = pull !== undefined && labels !== undefined ? { pull, labels } : null;
  const branch = pull?.branch;
  const coder = branch === undefined ? undefined : loops.find((loop) => loop.role === "coder" && branch.startsWith(`${loop.loop}/`));
  const red = pull?.state === "failing";

  if (known !== null) {
    const { labels } = known;
    const has = (label: string): boolean => labels.includes(label);
    const pr = `PR #${known.pull.pr}`;
    if (has("hold")) return you("pull", `\`hold\` is on ${pr}`);
    const gaveUp = owners(labels, "-blocked")[0];
    if (gaveUp !== undefined) {
      return you("pull", loops.some((loop) => loop.loop === gaveUp) ? `${gaveUp} gave up on ${pr}` : `\`${gaveUp}-blocked\` is on ${pr}`);
    }
    const holders = owners(labels, "-wip");
    const holder = holders.find((name) => loops.some((loop) => loop.loop === name)) ?? holders[0];
    if (holder !== undefined) return byLoop(holder, `${holder}-wip`, loops, `works on ${pr}`);
    // The label can outlive the wait: `waitsOn` is null once the wait is over.
    if (has("waits-on-pr") && known.pull.waitsOn !== null) {
      const on = known.pull.waitsOn?.pr ?? null;
      return waiting("pull", on === null ? "waits on another PR" : `waits on PR #${on}`);
    }
    if (known.pull.draft && has("merge-handoff")) return you("pull", `the handed-over ${pr} is a draft`);
    if (!has("merge-handoff") && known.pull.state !== "queued") {
      if (coder !== undefined && has(`${coder.loop}-done`)) return you("pull", `${pr} was handed to a person to merge`);
      const medic = loops.find((loop) => loop.role === "pr-medic" && has(`${loop.loop}-done`));
      if (medic !== undefined && !red && (coder === undefined || !alive(coder))) {
        return you("pull", `${medic.loop} left ${pr} green, for a person to merge`);
      }
    }
  }

  // The operator's own, unless a loop claims it all the same.
  if (ticket.mine === true && !ticket.behind && (ticket.claim?.loop ?? null) === null && !(ticket.claim?.claim ?? "").endsWith("-wip")) {
    return you("assigned", "assigned to you");
  }

  // A ticket in flight only because its PR or branch exists is held by nobody.
  if (ticket.claim !== null && !/^(PR #\d+$|branch )/.test(ticket.claim.claim)) {
    const { claim } = ticket.claim;
    const loop = ticket.claim.loop ?? owners([claim], "-wip")[0] ?? null;
    if (loop !== null) return byLoop(loop, claim, loops, "works on it");
    return { who: "person", name: claim.replace(/^assigned to /, ""), running: null, line: "works on it", because: "claim" };
  }

  if (known === null || !red || ticket.behind) return null;
  const handedOver = known.labels.includes("merge-rescue") || known.labels.includes("merge-handoff");
  const medicUp = loops.some((loop) => loop.role === "pr-medic" && alive(loop));
  const medic = (line: string): NextActor => ({ who: "medic", name: "A medic", running: null, line, because: "pull" });
  const next = coder !== undefined && alive(coder) ? { next: coder.loop } : {};
  const nobody = (more: string | null): NextActor => ({
    who: "nobody",
    name: "Nobody",
    running: null,
    line: more === null ? "nobody has it" : `nobody has it: ${more}`,
    because: "pull",
    // A draft waits for whoever left it: its loop only takes back a ready one.
    ...(known.pull.draft && !handedOver ? {} : next),
  });
  if (handedOver) return medicUp ? medic("none has taken it yet") : nobody("no medic is running, so it goes back to its loop");
  if (known.pull.draft) return nobody("it is a draft");
  if (coder !== undefined && alive(coder)) return nobody(`${coder.loop} takes it before new work`);
  // "May": the dashboard reads neither the medic's branch globs nor its timers.
  // An unknown branch may be a running coder's, so it promises no medic.
  if (medicUp && branch !== undefined) return medic(coder === undefined ? "a medic may take it" : `a medic may take it: ${coder.loop} is not running`);
  return nobody(null);
}

/** One open ticket with who acts next on it. */
export interface TicketActor {
  number: number;
  title: string;
  stuck: string | null;
  reason: StuckReason | undefined;
  human: HumanReason | null;
  detail: string | null;
  /** The key of the repository that builds it, in a project of several (#925). */
  repo?: string;
  actor: NextActor | null;
}

/**
 * Who acts next on every open ticket of a project, by number: whatever part of
 * the view names it, so the three lists of what waits for the operator start
 * from the same tickets. `pulls` is null when the PRs are unknown, or close
 * another tracker's tickets. `facts` says which tickets are assigned to the
 * operator; without it none is.
 */
export function ticketActors(
  view: FrontierView,
  pulls: readonly PullStatusView[] | null | undefined,
  loops: readonly ActorLoop[],
  nowMs: number,
  facts?: readonly TicketFactsView[] | null,
): Map<number, TicketActor> {
  const tickets = new Map<number, ActorTicket & Pick<TicketActor, "number" | "title" | "repo">>();
  const closed = new Set<number>();
  const ticket = ({ number, title, repo }: { number: number; title: string | null; repo?: string }) => {
    const found = tickets.get(number) ?? {
      number,
      title: title ?? "",
      stuck: null,
      reason: undefined,
      human: null,
      detail: null,
      claim: null,
      behind: false,
      pull: undefined,
    };
    if (repo !== undefined) found.repo ??= repo;
    tickets.set(number, found);
    return found;
  };
  const visit = (node: FrontierView["tree"][number]["roots"][number]): void => {
    if (node.state === "done") closed.add(node.number);
    else {
      const found = ticket(node);
      found.stuck ??= node.stuck;
      found.human ??= node.human;
      if (node.human === "no-repository") found.detail ??= node.detail;
      found.behind ||= node.state === "blocked";
    }
    node.children.forEach(visit);
  };
  for (const { spec, roots } of view.tree) {
    if (spec !== null && spec.state === "done") closed.add(spec.number);
    else if (spec !== null && spec.state !== null) {
      const found = ticket(spec);
      found.stuck ??= spec.stuck;
      found.behind ||= spec.state === "blocked";
    }
    roots.forEach(visit);
  }
  for (const entry of view.inFlight) ticket(entry).claim = entry;
  for (const entry of view.blocked) {
    const found = ticket(entry);
    found.stuck ??= entry.stuck;
    found.behind = true;
  }
  for (const entry of view.stuck) ticket(entry).stuck ??= entry.label;
  for (const entry of view.human) {
    const found = ticket(entry);
    found.human ??= entry.reason;
    found.detail ??= entry.detail ?? null;
  }
  for (const entry of view.stuckReasons) ticket(entry).reason = entry;
  for (const { number, mine } of facts ?? []) {
    const found = tickets.get(number);
    if (found !== undefined && mine) found.mine = true;
  }
  for (const pull of pulls ?? []) {
    const found = tickets.get(pull.issue);
    if (found !== undefined && pull.state !== "merged") found.pull = pull;
  }
  return new Map(
    [...tickets.values()]
      .filter((entry) => !closed.has(entry.number))
      .map((entry) => [
        entry.number,
        {
          number: entry.number,
          title: entry.title,
          stuck: entry.stuck,
          reason: entry.reason,
          human: entry.human,
          detail: entry.detail,
          ...(entry.repo === undefined ? {} : { repo: entry.repo }),
          actor: whoActs(entry, loops, nowMs),
        },
      ]),
  );
}

/** The tickets that wait on the operator, in number order: what the three lists hold. */
export const yours = (actors: ReadonlyMap<number, TicketActor>): (TicketActor & { actor: NextActor })[] =>
  [...actors.values()]
    .filter((entry): entry is TicketActor & { actor: NextActor } => entry.actor?.who === "you")
    .sort((a, b) => a.number - b.number);

/** Who acts next as a chip says it, with a stopped loop named as one. */
export const actorName = (actor: NextActor): string => (actor.running === false ? `${actor.name} (not running)` : actor.name);
