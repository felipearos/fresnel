/**
 * A section of a page that closes to one line (#992): its title, how many it
 * holds and what the operator would want to know before opening it. It opens by
 * itself for something new that needs them, and remembers for the browser's
 * session how it was left. `fold-model.ts` decides; this draws.
 */
import { ChevronRight, type LucideIcon, OctagonX, TriangleAlert } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { firstFold, foldKey, type FoldMemory, type FoldPage, type FoldState, readFold, settleFold, turnFold, writeFold } from "./fold-model";
import { scrollToPlace } from "./scroll-to-place";
import { TONE_TEXT } from "./shell-parts";

type Reveal = (id?: string) => void;

/** A page's hold on one of its folds, from `useFold`. */
export interface FoldHandle {
  /** Opens the fold and goes to the element with this id inside it, or to its header. Nothing while no Fold is mounted on it. */
  reveal: Reveal;
  /** For the Fold alone: takes what `reveal` does, and returns how to take it back. */
  attach: (reveal: Reveal) => () => void;
}

function newHandle(): FoldHandle {
  let mounted: Reveal | null = null;
  return {
    reveal: (id) => mounted?.(id),
    attach: (reveal) => {
      mounted = reveal;
      return () => {
        if (mounted === reveal) mounted = null;
      };
    },
  };
}

export function useFold(): FoldHandle {
  const [handle] = useState(newHandle);
  return handle;
}

export type FoldTone = "warn" | "bad";

/** What a screen reader hears for the tone's icon. A page can set them, since one is in Spanish. */
export type FoldTexts = Record<FoldTone, string>;

export const FOLD_TEXTS: FoldTexts = { warn: "Warning:", bad: "Failed:" };

const TONE_ICON: Record<FoldTone, LucideIcon> = { warn: TriangleAlert, bad: OctagonX };

export interface FoldProps extends FoldPage {
  fold?: FoldHandle;
  /** Names the fold in the browser's session storage: one of its own for each fold. Null keeps nothing, so it opens as new each time. */
  memory: string | null;
  title: string;
  count?: number;
  /** Line two, cut to one line. */
  summary?: string;
  /** The summary takes a second line before it is cut, for one whose end says as much as its start. */
  summaryWraps?: boolean;
  /** Colours and marks the summary while the fold is closed; open, what it warns of is in view. */
  tone?: FoldTone;
  /** The heading's level. */
  level?: 2 | 3 | 4;
  texts?: Partial<FoldTexts>;
  className?: string;
  children: ReactNode;
}

// A browser can block its storage, and then even naming it throws: that only costs the memory.
function recall(memory: string | null): FoldMemory | null {
  if (memory === null) return null;
  try {
    return readFold(sessionStorage.getItem(foldKey(memory)));
  } catch {
    return null;
  }
}

function remember(memory: string | null, state: FoldState): void {
  if (memory === null) return;
  try {
    sessionStorage.setItem(foldKey(memory), writeFold(state));
  } catch {
    // The fold still turns; it starts as new on the next visit.
  }
}

/** Keyed on its memory, so another one starts over with what is kept under that key. */
export function Fold(props: FoldProps) {
  return <FoldSection key={props.memory} {...props} />;
}

function FoldSection({ fold, memory, title, count, summary, summaryWraps = false, tone, startsOpen, needs, level = 2, texts, className, children }: FoldProps) {
  const page: FoldPage = { startsOpen, needs };
  const [kept, setKept] = useState(() => firstFold(recall(memory), page));
  // The same object when the page said nothing new, so this ends after one more render.
  const state = settleFold(kept, page);
  if (state !== kept) setKept(state);

  const root = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLButtonElement>(null);

  const turn = (open: boolean) => setKept(turnFold(state, open, page));
  // Every change, not only a tap: a fold that opened by itself is still open on the way back, and the first list is known.
  useLayoutEffect(() => remember(memory, state), [memory, state]);

  const reveal = (id?: string) => {
    // A closed fold's content is not in the document: it has to be drawn before there is a place to go to.
    flushSync(() => turn(true));
    const place = id === undefined ? null : root.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    const target = place ?? header.current;
    if (target) scrollToPlace(target);
  };
  // After every render, so the handle always turns the fold as it is now.
  useLayoutEffect(() => fold?.attach(reveal));

  const Heading = `h${level}` as const;
  const shownTone = state.open ? undefined : tone;
  const ToneIcon = shownTone && TONE_ICON[shownTone];

  return (
    <Collapsible ref={root} data-slot="fold" open={state.open} onOpenChange={turn} className={cn("min-w-0", className)}>
      <Heading className="min-w-0">
        <CollapsibleTrigger
          ref={header}
          className={cn(
            "relative flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
            summaryWraps ? "min-h-12 py-1.5" : "h-12",
          )}
        >
          <span className="block min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5 text-sm leading-5">
              <span className="truncate font-medium">{title}</span>
              {/* These spaces take no room in a flex line; they keep a screen reader from joining the words. */}
              {count !== undefined && (
                <>
                  {" "}
                  <span className="shrink-0 font-normal text-muted-foreground tabular-nums">{count}</span>
                </>
              )}
            </span>
            {summary && (
              <>
                {" "}
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-1 text-xs leading-4 font-normal",
                    shownTone ? TONE_TEXT[shownTone] : "text-muted-foreground",
                  )}
                >
                  {ToneIcon && <ToneIcon className="size-3.5 shrink-0" aria-hidden />}
                  {shownTone && <span className="sr-only">{texts?.[shownTone] ?? FOLD_TEXTS[shownTone]}</span>}{" "}
                  <span className={summaryWraps ? "line-clamp-2" : "truncate"}>{summary}</span>
                </span>
              </>
            )}
          </span>
          <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", state.open && "rotate-90")} aria-hidden />
        </CollapsibleTrigger>
      </Heading>
      <CollapsibleContent className="pt-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}
