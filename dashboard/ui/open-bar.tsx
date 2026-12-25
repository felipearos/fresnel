/**
 * The foot of a ticket or pull request on a phone (#1015): what it is tied to,
 * and its own page, under the thumb. It stands outside the scroll, so it stays
 * in view, and the sheet's border keeps it clear of the home bar.
 */
import { Button } from "@/components/ui/button";

export function OpenBar({
  linked,
  href,
  where,
}: {
  /** The other one of the pair, which takes this one's place in the sheet. */
  linked: { label: string; open: () => void } | null;
  href: string | null;
  /** The name of the site `href` is on, as `whereOf` words it. */
  where: string;
}) {
  if (linked === null && href === null) return null;
  return (
    <div data-open-bar className="flex shrink-0 gap-2 border-t bg-background px-4 py-2">
      {linked !== null && (
        <Button variant="outline" className="h-11 min-w-0 flex-1" onClick={linked.open}>
          <span className="truncate">{linked.label}</span>
        </Button>
      )}
      {href !== null && (
        <Button className="h-11 min-w-0 flex-1" asChild>
          <a href={href} target="_blank" rel="noreferrer">
            {where === "the tracker" ? "Open the tracker" : `Open on ${where}`}
          </a>
        </Button>
      )}
    </div>
  );
}
