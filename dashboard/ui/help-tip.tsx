/**
 * Help that waits to be asked for. `HelpTip` is a `?` beside a label, so a form
 * keeps one line per field and the longer explanation is there when someone
 * asks; `TapTooltip` puts the same on a caption or a mark. Both show on hover,
 * on focus and on a tap.
 */
import { CircleHelp } from "lucide-react";
import { useRef, useState, type ReactElement, type ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * A tooltip whose trigger does nothing but explain. Radix shows a tooltip on
 * hover and keyboard focus only, so a finger could never read one: here a tap
 * opens it, and a second tap or one elsewhere closes it. With a mouse it is
 * the plain tooltip. Not for a button that does something of its own.
 */
export function TapTooltip({ content, className, children }: { content: ReactNode; className?: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  // What the tap found, read before Radix closes the tooltip on pointer down; null for a mouse or a key.
  const tapFoundOpen = useRef<boolean | null>(null);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        asChild
        onPointerDown={(event) => {
          tapFoundOpen.current = event.pointerType === "touch" ? open : null;
        }}
        onClick={(event) => {
          if (tapFoundOpen.current === null) return;
          // Radix closes the tooltip on every click unless the event is prevented.
          event.preventDefault();
          setOpen(!tapFoundOpen.current);
          tapFoundOpen.current = null;
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className={cn("block leading-relaxed", className)}>
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

export function HelpTip({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <TapTooltip content={children} className="normal-case tracking-normal font-normal">
      {/* A button, not a bare icon, so keyboard users can reach the help too. */}
      <button
        type="button"
        aria-label={label}
        className={cn(
          "inline-flex text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground",
          // The icon stays small on a phone; what a thumb can hit around it does
          // not. More above than below, where a label's field is close.
          "max-md:relative max-md:after:absolute max-md:after:-inset-x-2.5 max-md:after:-top-3 max-md:after:-bottom-1.5",
          className,
        )}
      >
        <CircleHelp aria-hidden className="size-3.5" />
      </button>
    </TapTooltip>
  );
}
