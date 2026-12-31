/**
 * The frame every page sits in on a phone (#990): the header's help button,
 * the line that says the data is old, and a notice cut to one line. A page
 * speaks to it through `PageProse`, `PageHelp` and `useOldData`, wherever it is in the
 * tree, and need not know which frame is around it: the shell, or the intake
 * with its own header and its own language.
 *
 * All of it is for a phone, under 768px. Wider, the prose stays on the page,
 * the notices keep their lines and nothing here draws.
 */
import { ChevronRight, CircleHelp, CloudOff } from "lucide-react";
import { createContext, useContext, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { CutText } from "./label";
import {
  createNotes,
  type FrameClock,
  type Notes,
  oldDataTime,
  oldDataWords,
  oldest,
  type OldData,
  sameOldData,
} from "./page-frame-model";

interface Frame {
  help: Notes<ReactNode>;
  old: Notes<OldData>;
  view: Notes<string>;
}

/** Null outside a frame: what a page says there is heard by nobody. */
const FrameContext = createContext<Frame | null>(null);

/** Holds what the page inside says to the frame. One per header. */
export function PageFrame({ children }: { children: ReactNode }) {
  const [frame] = useState<Frame>(() => ({ help: createNotes<ReactNode>(), old: createNotes(sameOldData), view: createNotes<string>() }));
  return <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>;
}

function useSay<T>(notes: Notes<T> | undefined, value: T | null): void {
  const key = useId();
  // Not taken back between two values: a text that changes keeps its place among the others.
  useEffect(() => notes?.say(key, value));
  useEffect(() => () => notes?.say(key, null), [notes, key]);
}

const NOTHING: readonly never[] = [];
const never = () => () => {};

function useHeard<T>(notes: Notes<T> | undefined): readonly T[] {
  return useSyncExternalStore(notes?.subscribe ?? never, () => notes?.all() ?? NOTHING);
}

/** Tells the frame that this page still draws the data of a read that failed; null when it does not. */
export function useOldData(old: OldData | null): void {
  useSay(useContext(FrameContext)?.old, old);
}

/** Names the view of the page on screen, for a header that says it: All projects has several under one address. Null names none. */
export function useNamedView(name: string | null): void {
  useSay(useContext(FrameContext)?.view, name);
}

/** What the page said its view is called; null when it named none. */
export function useViewName(): string | null {
  return useHeard(useContext(FrameContext)?.view).at(-1) ?? null;
}

/**
 * A page's intro. On a phone it is behind the header's help button, for as
 * long as it is mounted, so a tab with an intro of its own changes the help
 * with it. `children` is the same text with its markup, when it has any.
 */
export function PageProse({ text, className, children }: { text: string; className?: string; children?: ReactNode }) {
  useSay(useContext(FrameContext)?.help, text);
  return (
    <p data-page-prose className={cn(className, "max-md:hidden")}>
      {children ?? text}
    </p>
  );
}

/**
 * Help that is no intro, such as the key to a page's marks: it draws nothing
 * where it stands, and is behind the header's help button for as long as it
 * is mounted. `children` must be the same node on every render, a constant of
 * its module: notes are compared with `Object.is` and said again after every
 * render, so one made in the render would redraw the button each time. The
 * button puts it in a `<p>`, so it may hold only what a paragraph can.
 */
export function PageHelp({ children }: { children: ReactNode }) {
  useSay(useContext(FrameContext)?.help, children);
  return null;
}

/**
 * The `?` in a header: the page's intros and other help, then `after`, what the frame itself
 * has to say. Nothing to say, no button. A popover and not a `HelpTip`, since
 * it holds paragraphs, which may have to scroll.
 */
export function PageHelpButton({ label = "About this page", after = null }: { label?: string; after?: string | null }) {
  const said = useHeard(useContext(FrameContext)?.help);
  // Two parts of a page may say the same, such as two repositories that each wait on a setup PR: once is enough.
  const notes = [...new Set(after === null ? said : [...said, after])];
  if (notes.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent md:hidden"
      >
        <CircleHelp aria-hidden className="size-4" />
      </PopoverTrigger>
      <PopoverContent
        data-page-help
        align="end"
        collisionPadding={16}
        aria-label={label}
        className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-2rem)] space-y-2 overflow-y-auto leading-relaxed md:hidden"
      >
        {/* By place: a note that is a node has no text to be its key, and no paragraph holds state. */}
        {notes.map((note, index) => (
          <p key={index}>{note}</p>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The amber line under a header while the page draws data whose last read
 * failed. It is there as long as a read says so, and a good one takes it away.
 */
export function OldDataLine({
  clock,
  words = oldDataWords,
}: {
  clock: FrameClock;
  words?: (time: string | null) => string;
}) {
  const old = oldest(useHeard(useContext(FrameContext)?.old));
  if (old === null) return null;
  return (
    <p
      role="status"
      data-old-data
      className="flex min-h-8 shrink-0 items-center gap-2 border-b border-status-warn/30 bg-status-warn/[0.08] px-4 text-xs text-status-warn md:hidden"
    >
      <CloudOff aria-hidden className="size-3.5 shrink-0" />
      <CutText cut="max-md:line-clamp-1" className="min-w-0">
        {words(oldDataTime(old, new Date(), clock))}
      </CutText>
    </p>
  );
}

/** What makes a notice's button one 32px line on a phone, the notice's own border included. */
const ONE_LINE = "max-md:-mb-px max-md:min-h-8 max-md:py-0";

/**
 * The words of a notice. On a phone they are one line that ends in dots, and
 * a tap shows them all; wider, they are drawn as they come. Its children lay
 * themselves out in line there (`max-md:inline`), since dots cut only a line.
 */
export function NoticeWords({ children, short }: { children: ReactNode; /** What the closed line says on a phone, where the whole would be cut in the middle of a time. */ short?: ReactNode }) {
  const phone = useIsMobile();
  const [open, setOpen] = useState(false);
  if (!phone) return <>{children}</>;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className={cn("flex min-w-0 flex-1 items-center gap-2 text-left", ONE_LINE, open && "max-md:py-1.5")}
    >
      <span className={cn("block min-w-0 [overflow-wrap:anywhere]", !open && "truncate")}>{open ? children : (short ?? children)}</span>
      <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
    </button>
  );
}
