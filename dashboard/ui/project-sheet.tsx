/**
 * Where the page is, and the way to another project, on a phone: the header's
 * chip (`loggd / Agents`, `All projects / Overview`) and the sheet it opens,
 * with every project by its full name and what is wrong with it in words. The
 * rail says that with colours, and its hover text, which has the names, never
 * shows on a phone. Wider, `ProjectCrumb` and the rail do the same.
 */
import { useState, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { Check, ChevronsUpDown, LayoutGrid, Moon, Plus } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { LocalOnlyNote, useCommandAvailability } from "./command";
import { DetailSheet } from "./detail-sheet";
import { InAppLink, isPlainClick } from "./in-app-link";
import { lazyDialog } from "./lazy";
import { Loading } from "./loading";
import { Mark } from "./project-header";
import { pagePath } from "./project-model";
import type { RailTile, RailView } from "./project-rail-model";
import { type SheetPick, useSheetLeave } from "./sheet-leave";
import { committedPath } from "./route-tree";
import type { Connection } from "./remote-model";
import { useDetailSheet } from "./use-detail-sheet";

const AddProjectDialog = lazyDialog(() => import("./add-project"), "AddProjectDialog");

/** Every row, as tall as a thumb and taller when a name wraps. The ring is inset: the sheet's edge would cut one drawn outside it. */
const ROW = "flex min-h-12 w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left text-sm";
const TAP = cn(
  ROW,
  "outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
);

const CONNECTION_DOT = { good: "bg-status-good", warn: "bg-status-warn", bad: "bg-status-bad", unread: "bg-muted-foreground" } as const;

/** An icon in the place of a project's mark, so the words of every row line up. */
function IconMark({ icon: Icon }: { icon: typeof Plus }) {
  return (
    <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted">
      <Icon className="size-3.5" />
    </span>
  );
}

/** A project's state in words; nothing while it is fine, or not known yet. */
function StateWords({ tile }: { tile: RailTile }) {
  const stopped = tile.stopped ?? 0;
  if (stopped === 0 && tile.unread === null && tile.asleep === null) return null;
  return (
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
  );
}

function PlaceRow({ href, current, onPick, onCurrent, children }: { href: string; current: boolean; onPick: SheetPick; onCurrent: () => void; children: ReactNode }) {
  return (
    <InAppLink
      href={href}
      aria-current={current ? "true" : undefined}
      className={cn(TAP, current && "bg-muted font-medium")}
      onClick={(event) => {
        if (!current) onPick(event, href);
        else if (isPlainClick(event)) {
          // Already here: another entry in the history would only cost a Back.
          event.preventDefault();
          onCurrent();
        }
      }}
    >
      {children}
      {/* Not by colour alone. */}
      {current && <Check aria-hidden className="size-4 shrink-0" />}
    </InAppLink>
  );
}

export interface ProjectSheetProps {
  /** Whether the chip shows. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** The open project; null on All projects. */
  project: string | null;
  /** The page's name, the header's heading. */
  title: string;
  rail: RailView;
  /** The address of All projects. */
  floorPath: string;
  go: (path: string) => void;
  /** The hosted page's: whether the machine is there, as a dot on the mark and in words at the foot of the sheet. Null on the local page, which is on the machine. */
  connection?: Connection | null;
}

export function ProjectSheet({ phone, project, title, rail, floorPath, go, connection = null }: ProjectSheetProps) {
  const sheet = useDetailSheet("projects");
  const { pick, question } = useSheetLeave(sheet);
  const addLock = useCommandAvailability("/api/projects");
  const here = useRouterState({ select: committedPath });
  /** The page Add project was opened on: left open by the browser's Back, the dialog would lie over another one. */
  const [addingOn, setAddingOn] = useState<string | null>(null);
  if (addingOn !== null && addingOn !== here) setAddingOn(null);

  const tiles = [...rail.live, ...rail.dormant];
  const own = tiles.find((tile) => tile.id === project);
  const name = project === null ? "All projects" : (own?.name ?? project);
  const { onOpen, record } = sheet.row("all");
  return (
    <>
      {phone && (
        <div className="flex min-w-0 items-center gap-1 text-sm">
          <button
            type="button"
            data-record={record}
            aria-haspopup="dialog"
            aria-expanded={sheet.isOpen}
            aria-label={[project === null ? name : `Project ${name}`, ...(connection === null ? [] : [connection.name]), "switch project"].join(", ")}
            // Where both do not fit, the project's name gives way: its mark still says which it is, and the page draws no title of its own (#990).
            // Not past its mark and its chevron, which cannot shrink and would be drawn over the title.
            className="-ml-1 flex h-11 min-w-14.5 shrink-[999] items-center gap-1.5 rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-accent"
            onClick={(event) => {
              // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
              event.currentTarget.focus({ preventScroll: true });
              onOpen();
            }}
          >
            <span className="relative shrink-0">
              {project === null ? <IconMark icon={LayoutGrid} /> : own && <Mark tile={own} />}
              {/* Its words are in the button's name, and the strip says what is wrong. */}
              {connection !== null && (
                <span
                  aria-hidden
                  data-connection={connection.tone ?? "unread"}
                  className={cn("absolute -right-1 -bottom-1 size-2.5 rounded-full border-2 border-background", CONNECTION_DOT[connection.tone ?? "unread"])}
                />
              )}
            </span>
            <span className="min-w-0 truncate font-medium">{name}</span>
            <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          <h1 className="truncate font-medium">{title}</h1>
        </div>
      )}
      <DetailSheet sheet={sheet} find={() => rail}>
        {() => ({
          title: "Projects",
          foot: connection === null ? null : (
            <p data-connection-words className="flex min-w-0 items-start gap-2 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
              <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", CONNECTION_DOT[connection.tone ?? "unread"])} />
              {connection.words}
            </p>
          ),
          body: (
            <nav aria-label="Projects" className="-mx-2">
              <PlaceRow href={floorPath} current={project === null} onPick={pick} onCurrent={sheet.close}>
                <IconMark icon={LayoutGrid} />
                <span className="min-w-0 flex-1">All projects</span>
                {!rail.loading && (
                  <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                    {tiles.length} {tiles.length === 1 ? "project" : "projects"}
                  </span>
                )}
              </PlaceRow>
              {rail.loading ? (
                <Loading label="Loading the projects…" className="mt-1 border-t pt-1">
                  {["w-24", "w-36", "w-28"].map((width) => (
                    <div key={width} className={ROW}>
                      <Skeleton className="size-6 shrink-0 rounded-md" />
                      <Skeleton className={cn("h-3.5", width)} />
                    </div>
                  ))}
                </Loading>
              ) : (
                <ul className="mt-1 border-t pt-1">
                  {tiles.map((tile) => (
                    <li key={tile.id}>
                      {/* A tile keeps the page on screen; from All projects, whose page is no project's, it opens Agents. */}
                      <PlaceRow href={project === null ? pagePath(tile.id, "/") : tile.href} current={tile.id === project} onPick={pick} onCurrent={sheet.close}>
                        <Mark tile={tile} />
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{tile.name}</span>
                        <StateWords tile={tile} />
                      </PlaceRow>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-1 border-t pt-1">
                {/* The dialog opens once the sheet is gone: it cannot be in here, since the sheet's content goes with it. */}
                <button type="button" className={TAP} disabled={addLock.disabled} onClick={() => sheet.leave(() => setAddingOn(here))}>
                  <IconMark icon={Plus} />
                  Add project
                </button>
                {/* Under the words of the row, not its icon. */}
                <LocalOnlyNote route="/api/projects" className="block pr-2 pb-2 pl-11" />
              </div>
            </nav>
          ),
        })}
      </DetailSheet>
      {question}
      <AddProjectDialog
        open={addingOn !== null}
        onOpenChange={(open) => setAddingOn(open ? here : null)}
        onAdded={(result) => {
          setAddingOn(null);
          go(pagePath(result.project.id, "/"));
        }}
      />
    </>
  );
}
