/**
 * The loop turn: a loop works in one repository of its project at a time (#920).
 *
 * A loop in a project with several repositories has one supervisor per
 * repository, each bound to a worktree of its own. They are one loop: one
 * account, one name on the board, one ticket at a time. The turn, kept in the
 * project's shared state, says which of them may work. A project of one
 * repository has no turn and no file.
 *
 *  - One with work begun (its pull request, its claim, stray work) takes the
 *    turn when nobody has it.
 *  - One that found a new ticket bids with the ticket's place in the frontier's
 *    order. It takes the turn once every sibling has looked and none has a
 *    ticket that comes first.
 *  - The holder keeps it until it next finds nothing begun, so its waits on CI
 *    and on reviews are inside the turn. Then it bids like the others.
 *
 * Nobody waits for one that is not there: a dead supervisor's turn is free, and
 * a sibling not heard from for two of its polls is not waited for. A file that
 * cannot be read or written means no turn, said out loud, and never a stop
 * (house rule 1): the claim's own fence still keeps a ticket to one session.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { wasRunningAt } from "../loop/process-start";
import { gitCommonDir, membershipOf, sharedStateDir } from "../projects/project-file";
import { withLeaseStoreLock } from "./claim-lease";

/** A ticket's place in the frontier's order, compared number by number; the smaller comes first (`placeOf`, `frontier/next-tasks.ts`). */
export type Place = readonly number[];

/** One of the loop's supervisors, as it last wrote itself down. */
interface Seat {
  pid: number;
  /** A moment it was running, so a pid somebody else has now does not count (`process-start.ts`). */
  at: string;
  /** How long it may wait between two polls. */
  waitMs: number;
  /** What its last look at the tracker found; null until it has looked since the turn was last taken. */
  look: { place: Place | null } | null;
}

export interface TurnState {
  version: 1;
  holder: { repo: string; pid: number; at: string } | null;
  seats: Record<string, Seat>;
}

export interface Self {
  repo: string;
  pid: number;
  waitMs: number;
}

export type Alive = (pid: number, at: string) => boolean;
export const noTurn = (): TurnState => ({ version: 1, holder: null, seats: {} });

export function comesFirst(a: Place, b: Place): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const by = (a[i] ?? 0) - (b[i] ?? 0);
    if (by !== 0) return by < 0;
  }
  return false;
}

/** The sibling that holds the turn, or null. A dead one holds nothing. */
const heldBy = (state: TurnState, self: Self, alive: Alive): string | null =>
  state.holder !== null && state.holder.repo !== self.repo && alive(state.holder.pid, state.holder.at) ? state.holder.repo : null;

/** The siblings that count for a bid: running, and heard from within two of their polls. */
const present = (state: TurnState, self: Self, nowMs: number, alive: Alive): [string, Seat][] =>
  Object.entries(state.seats).filter(
    ([repo, seat]) => repo !== self.repo && nowMs - Date.parse(seat.at) <= 2 * seat.waitMs && alive(seat.pid, seat.at),
  );

const heldReason = (repo: string): string => `this loop is working in repository ${repo}`;

/** Why a bid at `place` waits, or null when the turn is its to take. */
function outbid(state: TurnState, self: Self, place: Place, nowMs: number, alive: Alive): string | null {
  const holder = heldBy(state, self, alive);
  if (holder !== null) return heldReason(holder);
  for (const [repo, { look }] of present(state, self, nowMs, alive)) {
    if (look === null) return `a ticket is ready here; waiting for repository ${repo} to look at its own`;
    if (look.place !== null && comesFirst(look.place, place)) return `this loop's next ticket is in repository ${repo}`;
  }
  return null;
}

const seat = (state: TurnState, self: Self, nowMs: number, look: Seat["look"]): TurnState => ({
  ...state,
  seats: { ...state.seats, [self.repo]: { pid: self.pid, at: new Date(nowMs).toISOString(), waitMs: self.waitMs, look } },
});

const taken = (state: TurnState, self: Self, nowMs: number): TurnState => ({
  version: 1,
  holder: { repo: self.repo, pid: self.pid, at: new Date(nowMs).toISOString() },
  // What the others saw is of before this turn: they look again after it.
  seats: Object.fromEntries(
    Object.entries(state.seats).flatMap(([repo, other]) => (repo === self.repo ? [] : [[repo, { ...other, look: null }]])),
  ),
});

const freed = (state: TurnState, self: Self): TurnState => (state.holder?.repo === self.repo ? { ...state, holder: null } : state);

/** Work already begun: it takes the turn unless a sibling has it. */
export function begun(state: TurnState, self: Self, nowMs: number, alive: Alive): { state: TurnState; wait: string | null } {
  const holder = heldBy(state, self, alive);
  if (holder !== null) return { state: seat(state, self, nowMs, null), wait: heldReason(holder) };
  return { state: taken(state, self, nowMs), wait: null };
}

/** A new ticket at `place`: whoever finds one has finished its last, so the turn is open again. */
export function bid(state: TurnState, self: Self, place: Place, nowMs: number, alive: Alive): { state: TurnState; wait: string | null } {
  const seated = seat(freed(state, self), self, nowMs, { place });
  const wait = outbid(seated, self, place, nowMs, alive);
  return wait === null ? { state: taken(seated, self, nowMs), wait } : { state: seated, wait };
}

/** A look that found nothing. One that cannot tell whether it has work begun (`read` false) keeps a turn it holds. */
export function lookedInVain(state: TurnState, self: Self, nowMs: number, read: boolean): TurnState {
  return seat(read ? freed(state, self) : state, self, nowMs, { place: null });
}

/** Before a look: whether a sibling has the turn. */
export function arrive(state: TurnState, self: Self, nowMs: number, alive: Alive): { state: TurnState; wait: string | null } {
  const holder = heldBy(state, self, alive);
  return { state: seat(state, self, nowMs, null), wait: holder === null ? null : heldReason(holder) };
}

const isSeat = (value: unknown): value is Seat => {
  const { pid, at, waitMs, look } = (value ?? {}) as Partial<Seat>;
  const place = look === null ? null : look?.place;
  return Number.isInteger(pid) && Number.isFinite(Date.parse(String(at))) && Number.isFinite(waitMs)
    && (place === null || (Array.isArray(place) && place.every(Number.isFinite)));
};

export function parseTurn(text: string): TurnState {
  const raw = JSON.parse(text) as Partial<TurnState> | null;
  const holder = raw?.holder ?? null;
  const seats = raw?.seats;
  if (raw?.version !== 1 || typeof seats !== "object" || seats === null || !Object.values(seats).every(isSeat)
    || (holder !== null && !(typeof holder.repo === "string" && Number.isInteger(holder.pid) && Number.isFinite(Date.parse(holder.at))))) {
    throw new Error("not a loop turn");
  }
  return { version: 1, holder, seats };
}

/** What the gate runner asks (`GateWorld.turn`). A string is why this supervisor waits. */
export interface TurnDesk {
  /** Before a poll: a wait means the tracker need not be read at all. */
  arrive(): string | null;
  /** The poll found work: `place` of a new ticket, or null for work already begun. */
  take(place: Place | null): string | null;
  /** The poll found nothing, and whether it read enough to know that no work is begun here. */
  nothing(read: boolean): void;
  /** Whether a wait this desk asked for is over, read without writing: asked every few seconds. */
  over(): boolean;
}

const running: Alive = (pid, at) => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return wasRunningAt(pid, at);
};

/** Where a loop's turn is kept, or null for a checkout that has none: its project has one repository, or cannot be read. */
export function turnPath(root: string, loop: string, env: Record<string, string | undefined> = process.env): { path: string; repo: string } | null {
  const membership = membershipOf(root, env);
  if (membership.kind !== "member" || membership.project.repos.length < 2) return null;
  const common = gitCommonDir(root);
  if (common === null) return null;
  return { path: join(sharedStateDir(common), "ralph", "loop-turns", `${loop}.json`), repo: membership.repo.key };
}

/** The desk of the supervisor `pid` of `loop` in the checkout at `root`. */
export function loopTurn(options: {
  root: string;
  loop: string;
  pid: number;
  waitSeconds: number;
  /** A single ask cannot wait for a sibling to look, so it only asks whether one has the turn. */
  once: boolean;
  say: (line: string) => void;
  env?: Record<string, string | undefined>;
  now?: () => number;
  alive?: Alive;
}): TurnDesk {
  const { root, loop, pid, waitSeconds, once, say, env = process.env, now = Date.now, alive = running } = options;
  let place: Place | null = null;

  const read = (path: string): TurnState => {
    try {
      return parseTurn(readFileSync(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") say(`the loop turn at ${path} cannot be read, so nobody has it: ${(error as Error).message.split("\n")[0]}`);
      return noTurn();
    }
  };

  /** Read, change and write the file with no sibling in between. Never throws. */
  const update = (change: (state: TurnState, self: Self, nowMs: number) => { state: TurnState; wait: string | null }): string | null => {
    const at = turnPath(root, loop, env);
    if (at === null) return null;
    const { path, repo } = at;
    const step = (): { wait: string | null } => {
      const { state, wait } = change(read(path), { repo, pid, waitMs: waitSeconds * 1000 }, now());
      const temp = `${path}.tmp-${process.pid}`;
      writeFileSync(temp, `${JSON.stringify(state)}\n`);
      renameSync(temp, path);
      return { wait };
    };
    try {
      mkdirSync(dirname(path), { recursive: true });
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const done = withLeaseStoreLock(path, step, { breakAbandoned: true });
        if (done !== undefined) return done.wait;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
      say(`the loop turn at ${path} stayed locked; going on without it`);
    } catch (error) {
      say(`the loop turn at ${path} cannot be written; going on without it: ${(error as Error).message.split("\n")[0]}`);
    }
    return null;
  };

  return {
    arrive: () => {
      place = null;
      return update((state, self, nowMs) => arrive(state, self, nowMs, alive));
    },
    take: (found) => {
      place = found;
      return update((state, self, nowMs) =>
        found === null || once ? begun(state, self, nowMs, alive) : bid(state, self, found, nowMs, alive));
    },
    nothing: (sourceRead) => void update((state, self, nowMs) => ({ state: lookedInVain(state, self, nowMs, sourceRead), wait: null })),
    over: () => {
      const at = turnPath(root, loop, env);
      if (at === null) return true;
      const self = { repo: at.repo, pid, waitMs: waitSeconds * 1000 };
      const state = read(at.path);
      return place === null ? heldBy(state, self, alive) === null : outbid(state, self, place, now(), alive) === null;
    },
  };
}
