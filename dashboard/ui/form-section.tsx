/**
 * A titled group of fields: its heading and one-line blurb above a card that
 * holds the fields, the way every Settings page lays out its groups. It is a
 * labelled group, so a screen reader announces the heading the way it would
 * a fieldset's legend.
 *
 * `id` makes the group an in-page anchor, and `help` puts the longer
 * explanation behind a `?` beside the heading, so the blurb stays one line.
 * `tone="danger"` borders the card in the destructive colour.
 */
import type { LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { HelpTip } from "./help-tip";
import { PageProse } from "./page-frame";

export function FormSection({
  title,
  blurb,
  icon: Icon,
  id,
  help,
  tone,
  className,
  children,
}: {
  title: string;
  blurb: string;
  icon: LucideIcon;
  id?: string;
  help?: ReactNode;
  tone?: "danger";
  className?: string;
  children: React.ReactNode;
}) {
  const heading = useId();
  return (
    <section id={id} role="group" aria-labelledby={heading} className={cn("scroll-mt-16 space-y-3", className)}>
      <div>
        <h3 id={heading} className={cn("flex items-center gap-2 text-sm font-semibold", tone === "danger" && "text-status-bad")}>
          <Icon aria-hidden className={cn("size-3.5 shrink-0", tone === "danger" ? "text-status-bad" : "text-muted-foreground")} />
          {title}
          {help !== undefined && <HelpTip label={`About ${title}`}>{help}</HelpTip>}
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{blurb}</p>
      </div>
      <div data-page-box className={cn("min-w-0 rounded-xl border bg-card p-4 sm:p-5", tone === "danger" && "border-destructive/60")}>{children}</div>
    </section>
  );
}

/**
 * A Settings page's heading: its title, the line that says what it sets, and
 * the scope it writes to, so a change never lands somewhere unexpected.
 */
export function SettingsHeading({ title, blurb, scope }: { title: string; blurb: string; scope?: ReactNode }) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-2", scope === undefined && "max-md:contents")}>
      <div className="min-w-0 max-md:contents">
        <h2 className="text-xl font-semibold tracking-tight max-md:sr-only">{title}</h2>
        <PageProse className="mt-1 max-w-2xl text-sm text-muted-foreground" text={blurb} />
      </div>
      {scope}
    </div>
  );
}
