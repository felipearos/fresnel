/**
 * A hover hint, as the shadcn tooltip draws it, for the status marks whose
 * hover text carries something the mark does not say (who holds a claim and
 * for how long, why a ticket is stuck, what a PR's checks are doing).
 *
 * Every hint in the dashboard is the same popover card: a plain one for a
 * sentence, and `TipCard` (a muted mono eyebrow, a semibold title, label and
 * value rows, a footer) for anything with parts. The pipeline's ticket chip set
 * that look; the parts are shared so every other hover reads the same way.
 *
 * Several lines are kept as lines: callers pass `\n`-joined text, and a
 * browser `title` was where that convention came from. Empty content draws
 * the child alone, so a mark with nothing to add needs no branch.
 *
 * A tip opens on hover and keyboard focus, so a finger never sees it. A mark or
 * caption that only explains takes `HelpTip` or `TapTooltip` (`help-tip.tsx`),
 * which open on a tap too, and a page's intro is longer than a tip and takes
 * `PageProse` (`page-frame.tsx`).
 *
 * A truncated title keeps its native `title`: that hint only finishes the
 * cut text, and a tooltip per row would put hundreds on a long backlog.
 */
import type { ReactElement, ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Nothing to say: a hint, reason or footer that is absent or empty draws nothing. */
const blank = (node: ReactNode): boolean => node === undefined || node === null || node === "";

export function Tip({
  content,
  children,
  className,
  card = false,
}: {
  content: ReactNode;
  /** One element, which becomes the trigger: it must take a ref and props (a DOM element does). */
  children: ReactElement;
  className?: string;
  /** The content is a `TipCard`: drop the plain hint's padding so its sections reach the edges. */
  card?: boolean;
}) {
  if (blank(content)) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className={cn("max-w-80 whitespace-pre-line", card && "block max-w-none overflow-hidden p-0 whitespace-normal", className)}>
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A disabled control's reason, on hover. A disabled button takes no pointer
 * events, so the hint hangs on a focusable wrapper instead; an enabled one, or
 * one with no reason, is drawn as it is. A thumb cannot open it, so a phone's
 * own screens write the reason as a line of text instead.
 */
export function DisabledTip({
  why,
  disabled,
  children,
  className,
}: {
  why: ReactNode;
  disabled: boolean;
  children: ReactElement;
  /** For the wrapper, so a full-width control keeps its width while disabled. */
  className?: string;
}) {
  if (!disabled || blank(why)) return children;
  return (
    <Tip content={why}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the reason must be reachable by keyboard too */}
      <span tabIndex={0} className={cn("inline-flex", className)}>
        {children}
      </span>
    </Tip>
  );
}

export type TipRow = readonly [label: string, value: ReactNode];

/**
 * The parts of a hover card. `eyebrow` says where (a ticket number, a project
 * and a role) in muted mono; `title` says what; `rows` are label and value
 * pairs; `children` go under them; `footer` is a muted closing line.
 */
export function TipCard({
  eyebrow,
  title,
  rows = [],
  footer,
  children,
  className,
}: {
  eyebrow?: ReactNode;
  title?: ReactNode;
  rows?: readonly (TipRow | null | false)[];
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const shown = rows.filter((row): row is TipRow => Boolean(row));
  const head = eyebrow !== undefined || title !== undefined;
  return (
    <div className={cn("w-80 max-w-[calc(100vw-2rem)] font-mono text-[11px]", className)}>
      {head && (
        <div className={cn("px-3 pt-2.5 pb-2", (shown.length > 0 || children || footer) && "border-b border-border")}>
          {eyebrow !== undefined && <div className="text-muted-foreground">{eyebrow}</div>}
          {title !== undefined && <div className="mt-0.5 line-clamp-2 font-sans text-xs leading-snug font-semibold">{title}</div>}
        </div>
      )}
      {shown.length > 0 && (
        <dl className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-1 px-3 py-2">
          {shown.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="font-sans text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
      {!blank(footer) && (
        <div className={cn("bg-muted/50 px-3 py-1.5 text-muted-foreground", (head || shown.length > 0 || children) && "border-t border-border")}>
          {footer}
        </div>
      )}
    </div>
  );
}

/** A section of a `TipCard` under its rows, with a small caps label, as the chip card's timeline. */
export function TipSection({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="border-t border-border px-3 pt-1.5 pb-2 first:border-t-0">
      <div className="mb-1 font-sans text-[10px] tracking-wide text-muted-foreground uppercase">{label}</div>
      {children}
    </div>
  );
}
