/**
 * A titled band of a long form: its heading and one-line blurb on a left
 * rail, stacked above the fields on a narrow screen, a rule between bands.
 * It is a labelled group, so a screen reader announces the heading the way
 * it would a fieldset's legend.
 *
 * `id` makes the band an in-page anchor (the Settings page's section nav
 * scrolls to it), and `help` puts the longer explanation behind a `?` beside
 * the heading, so the blurb stays one line.
 */
import type { LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { HelpTip } from "./help-tip";

export function FormSection({
  title,
  blurb,
  icon: Icon,
  id,
  help,
  className,
  children,
}: {
  title: string;
  blurb: string;
  icon: LucideIcon;
  id?: string;
  help?: ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const heading = useId();
  return (
    <section
      id={id}
      role="group"
      aria-labelledby={heading}
      className={cn(
        "grid scroll-mt-16 gap-4 border-t pt-5 first:border-t-0 first:pt-0 md:grid-cols-[11rem_1fr] md:gap-6",
        className,
      )}
    >
      <div>
        <h3 id={heading} className="flex items-center gap-2 text-sm font-semibold tracking-wide uppercase">
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          {title}
          {help !== undefined && <HelpTip label={`About ${title}`}>{help}</HelpTip>}
        </h3>
        <p className="mt-1 pl-5.5 text-xs leading-relaxed text-muted-foreground">{blurb}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
