/**
 * The menu of All projects on a phone (#1028), which the bottom bar's More
 * opens in the sidebar's sheet: every project by its full name, with what is
 * stopped or asleep in words. The rail it stands in for says those with
 * colours, and its hover text, which has the names, never shows on a phone.
 */
import { LayoutGrid, Moon, Plus, Settings } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { LocalOnlyNote, useCommandAvailability } from "./command";
import { InAppLink, isPlainClick } from "./in-app-link";
import { Loading } from "./loading";
import { Mark } from "./project-header";
import { pagePath } from "./project-model";
import type { RailTile, RailView } from "./project-rail-model";

/** Every row, as tall as a thumb and taller when a name wraps. */
const ROW = "flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm";
/** A row that is tapped. The ring is inset: the sheet's edge would cut one drawn outside it. */
const TAP = cn(
  ROW,
  "outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset active:bg-sidebar-accent disabled:cursor-not-allowed disabled:opacity-50",
);
/** An icon in the place of a project's mark, so the words of every row line up. */
const ICON = "mx-1 size-4 shrink-0";

function ProjectRow({ tile, onClose }: { tile: RailTile; onClose: () => void }) {
  const stopped = tile.stopped ?? 0;
  return (
    <li>
      {/* The project's own first page: `tile.href` keeps the page on screen, and this one is no project's. */}
      <InAppLink href={pagePath(tile.id, "/")} className={TAP} onClick={(event) => isPlainClick(event) && onClose()}>
        <Mark tile={tile} />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{tile.name}</span>
        {(stopped > 0 || tile.unread !== null || tile.asleep !== null) && (
          <span className="flex shrink-0 flex-col items-end text-xs">
            {stopped > 0 && <span className="font-medium text-status-bad tabular-nums">{stopped} stopped</span>}
            {/* Or its silence would read as calm. */}
            {tile.unread !== null && <span className={tile.unread === "Not read" ? "text-status-warn" : "text-muted-foreground"}>{tile.unread}</span>}
            {tile.asleep !== null && (
              <span className="flex items-center gap-1 text-status-info">
                <Moon aria-hidden className="size-3" />
                Asleep
              </span>
            )}
          </span>
        )}
      </InAppLink>
    </li>
  );
}

export function FloorMenu({
  rail,
  floorPath,
  onClose,
  onAdd,
  onSettings,
}: {
  rail: RailView;
  floorPath: string;
  /** Closes the sheet. */
  onClose: () => void;
  /** Closes the sheet and opens the dialog, which cannot be in here: the sheet's content goes with it. */
  onAdd: () => void;
  /** Keeps the sheet open, for the Settings menu it turns into. */
  onSettings: () => void;
}) {
  const addLock = useCommandAvailability("/api/projects");
  return (
    <nav aria-label="Projects" className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2">
      <InAppLink
        href={floorPath}
        aria-current="page"
        className={cn(TAP, "bg-sidebar-accent font-medium")}
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          // Already here: another entry in the history would only cost a Back.
          event.preventDefault();
          onClose();
        }}
      >
        <LayoutGrid aria-hidden className={ICON} />
        All projects
      </InAppLink>
      {rail.loading ? (
        <Loading label="Loading the projects…">
          {["w-24", "w-36", "w-28"].map((width) => (
            <div key={width} className={ROW}>
              <Skeleton className="size-6 shrink-0 rounded-md" />
              <Skeleton className={cn("h-3.5", width)} />
            </div>
          ))}
        </Loading>
      ) : (
        <ul>
          {[...rail.live, ...rail.dormant].map((tile) => (
            <ProjectRow key={tile.id} tile={tile} onClose={onClose} />
          ))}
        </ul>
      )}
      <div className="mt-2 border-t border-sidebar-border pt-2">
        <button type="button" className={TAP} disabled={addLock.disabled} onClick={onAdd}>
          <Plus aria-hidden className={ICON} />
          Add project
        </button>
        {/* Under the words of the row, not its icon. */}
        <LocalOnlyNote route="/api/projects" className="block pr-2 pb-2 pl-11" />
        <InAppLink href="/settings/general" className={TAP} onClick={(event) => isPlainClick(event) && onSettings()}>
          <Settings aria-hidden className={ICON} />
          Settings
        </InAppLink>
      </div>
    </nav>
  );
}
