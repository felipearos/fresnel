/**
 * Who acts next on a ticket, drawn (#942): the name as a chip and the reason
 * beside it. The flow cards, the Backlog's lists and the side panel share it;
 * the Backlog's spec tree marks a ticket of yours with a pink person instead.
 */
import { UserRound } from "lucide-react";

import { cn } from "@/lib/utils";
import { type ActorKind, actorName, type NextActor } from "./blocked-model";

/** Quiet outlines for everybody else; only the operator's chip is filled. */
const ACTOR_LOOK: Record<ActorKind, string> = {
  you: "border-foreground bg-foreground font-semibold text-background",
  loop: "border-foreground/25 text-foreground",
  medic: "border-foreground/25 text-foreground",
  person: "border-foreground/25 text-foreground",
  doctor: "border-border text-muted-foreground",
  wait: "border-border text-muted-foreground",
  nobody: "border-status-bad/50 text-status-bad",
};

/**
 * The name of who acts next. "You" is filled, bold and carries a person, so it
 * stands out without telling colours apart.
 */
export function ActorChip({ actor }: { actor: NextActor }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded border px-1 align-middle text-[10px] leading-4 whitespace-nowrap",
        ACTOR_LOOK[actor.who],
      )}
    >
      {actor.who === "you" && <UserRound className="size-2.5 shrink-0" strokeWidth={3} aria-hidden />}
      <span className="truncate">{actorName(actor)}</span>
    </span>
  );
}

/**
 * The chip and the reason. Cut to one line for a card, whose drawer has the
 * whole of it; with `full` it wraps, anywhere if it must, since a reason often
 * holds a file path wider than a phone.
 */
export function ActorLine({ actor, className, full = false }: { actor: NextActor; className?: string; full?: boolean }) {
  return (
    <span
      className={cn(
        "block min-w-0 text-xs",
        full ? "leading-5 [overflow-wrap:anywhere] whitespace-normal" : "truncate",
        actor.who === "you" ? "text-foreground" : "text-muted-foreground",
        className,
      )}
    >
      <ActorChip actor={actor} /> {actor.line}
    </span>
  );
}
