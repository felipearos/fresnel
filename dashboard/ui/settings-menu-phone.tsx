/**
 * The menu of Settings pages on a phone (#1038): the header's title is a
 * button, and the sheet it opens has every section of the two scopes. What is
 * listed, and in which order, is decided in `settings-menu-model.ts`.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useRouter } from "@tanstack/react-router";
import { Check, ChevronRight, ChevronsUpDown, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import type { ProjectView } from "../contracts";
import { LeaveDialog } from "./bottom-bar";
import { DetailSheet } from "./detail-sheet";
import { sheetEntry } from "./detail-sheet-model";
import { InAppLink, isPlainClick } from "./in-app-link";
import { useSectionChanges } from "./settings-changes";
import { settingsMenu, settingsPlaceTitle, type SettingsMenuScope, type SettingsPlace } from "./settings-menu-model";
import { FACTORY_ICONS, PROJECT_ICONS } from "./settings-nav";
import { draftHeld } from "./unsaved-text";
import { useDetailSheet, type DetailSheetControl } from "./use-detail-sheet";

const ROW = "flex min-h-11 w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted";

/** A tap on a row that this page handles; `keeps` when the unsent changes survive the move. */
type Pick = (event: MouseEvent<HTMLAnchorElement>, href: string, keeps: boolean) => void;

/**
 * Leaves the sheet, then opens `href`. The open sheet is an entry or two of the
 * history: a page opened over them would have Back return to an open sheet.
 */
function useLeaveFor(sheet: DetailSheetControl): (href: string) => void {
  const router = useRouter();
  const { id, close } = sheet;
  /** Stops waiting for the step back. */
  const waiting = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    waiting.current?.();
    waiting.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  return useCallback(
    (href: string) => {
      const inSheet = (): boolean => sheetEntry(router.history.location.state)?.sheet === id;
      const go = (): void => {
        router.history.push(href);
        window.scrollTo(0, 0);
      };
      // A second tap takes the place of the first.
      stop();
      if (!inSheet()) {
        go();
        return;
      }
      waiting.current = router.history.subscribe(() => {
        stop();
        // Still in it: a Back pressed just before landed first. Waiting on would open the page at some later close.
        if (!inSheet()) go();
      });
      close();
    },
    [router, id, close, stop],
  );
}

interface SettingsMenuPhoneProps {
  place: SettingsPlace;
  /** Whether the title shows. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** The open project, or on a Factory page the one used last; null when there is none. */
  project: string | null;
  projects: readonly ProjectView[] | null;
}

export function SettingsMenuPhone({ place, phone, project, projects }: SettingsMenuPhoneProps) {
  const sheet = useDetailSheet("settings-sections");
  const changes = useSectionChanges();
  const leaveFor = useLeaveFor(sheet);
  const menu = settingsMenu({ place, project, projects, changes });
  const title = settingsPlaceTitle(place, projects);

  /** Where a tap that would lose the unsent changes leads, and the view of the sheet it was on. */
  const [asking, setAsking] = useState<{ href: string; view: string | null } | null>(null);
  /** The row of that tap, which gets the focus back on Stay. */
  const asked = useRef<HTMLElement | null>(null);

  const pick: Pick = (event, href, keeps) => {
    // A new tab or window is the browser's, and leaves this page as it is.
    if (!isPlainClick(event)) return;
    event.preventDefault();
    if (keeps || !draftHeld()) {
      leaveFor(href);
      return;
    }
    asked.current = event.currentTarget;
    setAsking({ href, view: sheet.view });
  };

  // The phone's Back takes a step in the sheet under the question, which is a Stay: left up, it would ask over another page.
  if (asking !== null && (!sheet.isOpen || sheet.view !== asking.view)) setAsking(null);

  const { onOpen, record } = sheet.row("all");
  return (
    <>
      {phone && (
        <h1 className="min-w-0 text-sm">
          <button
            type="button"
            data-record={record}
            aria-haspopup="dialog"
            aria-expanded={sheet.isOpen}
            className="flex h-11 max-w-full items-center gap-1.5"
            onClick={(event) => {
              // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
              event.currentTarget.focus({ preventScroll: true });
              onOpen();
            }}
          >
            <span className="min-w-0 truncate text-muted-foreground">{title.scope}</span>
            <span className="text-muted-foreground/60">/</span>
            <span data-frame-title className="shrink-0 font-medium">
              {title.section}
            </span>
            <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </h1>
      )}
      <DetailSheet sheet={sheet} find={() => menu}>
        {({ scopes, others }) => ({
          title: "Settings",
          body: (
            <div className="space-y-3">
              {scopes.map((scope) => (
                <Scope
                  key={scope.kind}
                  scope={scope}
                  // One draft for all the sections of a project; every other move drops it.
                  keeps={place.scope === "project" && scope.kind === "project"}
                  onPick={pick}
                  onCurrent={sheet.close}
                />
              ))}
              {others.length > 0 && (
                <div className="border-t pt-1">
                  <button type="button" className={ROW} onClick={() => sheet.show("projects")}>
                    <span className="min-w-0 flex-1">Another project</span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </div>
              )}
            </div>
          ),
          views: {
            projects: {
              title: "Another project",
              body: (
                <ul aria-label="Projects">
                  {others.map((other) => (
                    <li key={other.id}>
                      <InAppLink href={other.href} className={ROW} onClick={(event) => pick(event, other.href, false)}>
                        <span className="min-w-0 [overflow-wrap:anywhere]">{other.name}</span>
                      </InAppLink>
                    </li>
                  ))}
                </ul>
              ),
            },
          },
        })}
      </DetailSheet>
      <LeaveDialog
        href={asking?.href ?? null}
        onStay={() => setAsking(null)}
        onLeave={(event) => {
          if (asking === null || !isPlainClick(event)) return;
          event.preventDefault();
          // The sheet closes too, and gives the focus to the title.
          asked.current = null;
          setAsking(null);
          leaveFor(asking.href);
        }}
        onClosed={() => asked.current?.focus({ preventScroll: true })}
      />
    </>
  );
}

function Scope({ scope, keeps, onPick, onCurrent }: { scope: SettingsMenuScope; keeps: boolean; onPick: Pick; onCurrent: () => void }) {
  const heading = `settings-menu-${scope.kind}`;
  const icons: Partial<Record<string, LucideIcon>> = scope.kind === "factory" ? FACTORY_ICONS : PROJECT_ICONS;
  return (
    <section aria-labelledby={heading}>
      <h3 id={heading} className="px-2 pb-1 text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">
        {scope.title}
      </h3>
      <ul>
        {scope.rows.map((row) => {
          const Icon = icons[row.id]!;
          return (
            <li key={row.id}>
              <InAppLink
                href={row.href}
                aria-current={row.current ? "page" : undefined}
                className={cn(ROW, row.current && "bg-muted font-medium", row.danger && "text-status-bad")}
                onClick={(event) => {
                  if (!row.current) {
                    onPick(event, row.href, keeps);
                  } else if (isPlainClick(event)) {
                    event.preventDefault();
                    onCurrent();
                  }
                }}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">{row.title}</span>
                {/* Not by colour alone. */}
                {row.current && <Check aria-hidden className="size-4 shrink-0" />}
                {row.unsent > 0 && (
                  <span className="shrink-0 rounded-sm border border-status-warn/50 px-1.5 text-xs text-status-warn tabular-nums">
                    {row.unsent}
                    <span className="sr-only"> unsent</span>
                  </span>
                )}
              </InAppLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
