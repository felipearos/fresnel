/**
 * The project rail: the narrow column at the sidebar's left edge. The All
 * projects floor sits at the top; every project below is a lettered tile with
 * its health dot and a dot per agent, two rows at most; the ones with nothing
 * running are dimmed below a rule; adding a project is the last tile. The view
 * comes from `project-rail-model.ts`.
 *
 * It replaces the project switcher's dropdown: a project's state is on screen
 * before anyone opens anything, a click on its tile opens it, and a right
 * click opens a menu of its pages and settings, and puts the project to sleep
 * or wakes it.
 */
import { LayoutGrid, Moon, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ComponentType, CSSProperties, MouseEvent, ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { lazyDialog } from "./lazy";
import { DisabledTip } from "./tip";
import { useCommandAvailability } from "./command";
import type { AgentState } from "./factory-model";
import { pagePath, type HealthTone } from "./project-model";
import type { RailTile, RailView } from "./project-rail-model";
import { ProjectSleepDialog, ProjectSleepMenuItems, useProjectSleeps, wakeProject } from "./project-sleep";
import { usePreloadHref } from "./in-app-link";
import { typingOrBusy } from "./key-guard";
import { Loading } from "./loading";

// Fetched the first time it opens, its own chunk (#119): the rail sits on every
// page, and a static import of `./add-project` would pull it into the entry.
const AddProjectDialog = lazyDialog(() => import("./add-project"), "AddProjectDialog");

/** A page of a project, as the sidebar lists it: what a tile's menu offers. */
export interface RailPage {
  title: string;
  path: string;
  icon: ComponentType<{ className?: string }>;
}

/** The key that opens Add project from anywhere on the page, shown in the tile's hover text. */
export const ADD_PROJECT_KEY = "a";

/**
 * The floor's labelled way in to Add project, beside the rail's tile. It
 * holds its own dialog: on a phone the rail sits in a sheet that is not
 * mounted while closed, so it cannot be asked to open one.
 */
export function AddProjectButton({ go }: { go: (path: string) => void }) {
  const addLock = useCommandAvailability("/api/projects");
  const [adding, setAdding] = useState(false);
  return (
    <>
      <DisabledTip why={addLock.why} disabled={addLock.disabled}>
        <Button size="sm" variant="outline" className="max-md:size-8 max-md:p-0" disabled={addLock.disabled} onClick={() => setAdding(true)}>
          <Plus className="size-3.5" />
          {/* On a phone the plus alone: the header has the page's name to hold. */}
          <span className="max-md:sr-only">Add project</span>
        </Button>
      </DisabledTip>
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(result) => {
          setAdding(false);
          go(pagePath(result.project.id, "/"));
        }}
      />
    </>
  );
}

/** A modified click keeps the browser's own meaning (new tab, new window), so it does not navigate in place. */
const modified = (event: MouseEvent) => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

const TONE_DOT: Record<HealthTone, string> = {
  good: "bg-status-good",
  warn: "bg-status-warn",
  bad: "bg-status-bad",
  info: "bg-status-info",
  neutral: "bg-muted-foreground",
};

/** The floor's agent colours, at the size of a rail mark. */
const MARK_LOOK: Record<AgentState, string> = {
  working: "bg-factory",
  waiting: "bg-factory-wait/80",
  idle: "bg-factory-idle/70",
  paused: "bg-status-warn/80",
  blocked: "bg-status-bad",
  down: "ring-1 ring-inset ring-muted-foreground/50",
};

/** A rail entry: a rounded button with the active bar, and its hover text to the right. */
function RailItem({
  label,
  active,
  href,
  onClick,
  dim,
  disabled,
  dashed,
  ariaLabel,
  children,
  below,
  menu,
  onPointerEnter,
  onFocus,
}: {
  label: ReactNode;
  disabled?: boolean;
  /** An empty slot rather than a project: the add tile. */
  dashed?: boolean;
  /** The accessible name, where the hover text is not plain words. */
  ariaLabel?: string;
  active: boolean;
  href?: string;
  onClick: (event: MouseEvent) => void;
  dim?: boolean;
  children: ReactNode;
  below?: ReactNode;
  /** A menu the tile opens on a right click; a left click still does `onClick`. */
  menu?: ReactNode;
  /** Hover and keyboard focus: a tile preloads the page it opens ahead of the click (#727, #739). */
  onPointerEnter?: () => void;
  onFocus?: () => void;
}) {
  const Tag = href === undefined ? "button" : "a";
  const [menuOpen, setMenuOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const tile = (
    <Tag
      {...(href === undefined ? { type: "button" as const, disabled } : { href })}
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      onFocus={onFocus}
      aria-label={ariaLabel}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group/tile relative flex w-full flex-col items-center gap-1 py-1 outline-none",
        dim && "opacity-45 hover:opacity-100 focus-visible:opacity-100",
        disabled && "cursor-not-allowed opacity-45",
      )}
    >
      {active && <span aria-hidden className="absolute top-3 left-0 h-5 w-1 rounded-r-full bg-sidebar-foreground" />}
      <span
        className={cn(
          "relative flex size-9 items-center justify-center rounded-lg bg-sidebar-accent/60 text-sidebar-foreground/80 transition-colors",
          dashed && "border border-dashed border-sidebar-foreground/30 bg-transparent",
          "group-hover/tile:bg-sidebar-accent group-hover/tile:text-sidebar-foreground group-focus-visible/tile:ring-[3px] group-focus-visible/tile:ring-sidebar-ring/50",
          active && "bg-sidebar-accent text-sidebar-foreground ring-1 ring-sidebar-foreground/20",
        )}
      >
        {children}
      </span>
      {below}
    </Tag>
  );
  const tip = (
    <TooltipContent side="right" className="max-w-72">
      {label}
    </TooltipContent>
  );
  if (menu === undefined) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{tile}</TooltipTrigger>
        {tip}
      </Tooltip>
    );
  }
  // The hover text steps aside while the menu is open: both sit to the tile's right.
  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <Tooltip open={tipOpen && !menuOpen} onOpenChange={setTipOpen}>
        <TooltipTrigger asChild>
          <ContextMenuTrigger asChild>{tile}</ContextMenuTrigger>
        </TooltipTrigger>
        {tip}
      </Tooltip>
      <ContextMenuContent className="min-w-52">{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

function ProjectTile({
  tile,
  go,
  dim,
  pages,
}: {
  tile: RailTile;
  go: (path: string) => void;
  dim?: boolean;
  pages: readonly RailPage[];
}) {
  // Held here, not in the menu: the menu closes on a pick and unmounts its items.
  const [sleeping, setSleeping] = useState(false);
  const sleeps = useProjectSleeps();
  const preloadHref = usePreloadHref();
  // The active project is already being read; another one's page is preloaded
  // ahead of the click (its route loader reads all the page shows), so it opens
  // on data instead of a skeleton.
  const prefetch = (): void => {
    if (!tile.active) preloadHref(tile.href);
  };
  return (
    <>
      <RailItem
        label={
          <span className="grid gap-0.5">
            <span className="font-semibold">{tile.lines[0]}</span>
            {tile.lines.slice(1).map((line) => (
              <span key={line} className="text-muted-foreground">
                {line}
              </span>
            ))}
          </span>
        }
        ariaLabel={tile.lines.join(" · ")}
        active={tile.active}
        href={tile.href}
        dim={dim}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        onClick={(event) => {
          if (modified(event)) return;
          event.preventDefault();
          if (!tile.active) go(tile.href);
        }}
        menu={
          <>
            <ContextMenuLabel className="grid max-w-64 gap-0.5">
              <span className="truncate">{tile.lines[0]}</span>
              {tile.lines.slice(1).map((line) => (
                <span key={line} className="text-xs font-normal text-muted-foreground">
                  {line}
                </span>
              ))}
            </ContextMenuLabel>
            <ContextMenuSeparator />
            {pages.map((page) => {
              const href = pagePath(tile.id, page.path);
              return (
                <ContextMenuItem key={page.path} asChild>
                  <a
                    href={href}
                    onPointerEnter={() => preloadHref(href)}
                    onFocus={() => preloadHref(href)}
                    onClick={(event) => {
                      if (modified(event)) return;
                      event.preventDefault();
                      go(href);
                    }}
                  >
                    <page.icon className="size-4" />
                    {page.title}
                  </a>
                </ContextMenuItem>
              );
            })}
            <ProjectSleepMenuItems
              project={tile.id}
              onSleep={() => setSleeping(true)}
              onWake={(refresh) =>
                void wakeProject(tile.id, () => {
                  refresh();
                  sleeps.refresh();
                })
              }
            />
          </>
        }
        below={
          tile.agents.length > 0 && (
            // Up to two rows of six, filled row by row, busiest first; past twelve agents the
            // last slot is a dot-sized "+", so the block never grows past a row of six.
            <span aria-hidden className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${tile.columns}, 5px)` }}>
              {tile.agents.map((state, index) => (
                <span key={index} className={cn("block size-[5px] rounded-full", MARK_LOOK[state])} />
              ))}
              {tile.more > 0 && (
                <svg data-more viewBox="0 0 5 5" className="block size-[5px] text-muted-foreground">
                  <path d="M2.5 0v5M0 2.5h5" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              )}
            </span>
          )
        }
      >
        {/* The hue tells projects apart; lightness and chroma are one for all, like a label's text. The
            tint is faint at rest and full on hover or when open, so it does not hide those states. */}
        <span
          aria-hidden
          className={cn(
            "absolute inset-0 rounded-lg opacity-60 transition-opacity group-hover/tile:opacity-100",
            tile.active && "opacity-100",
          )}
          style={{ backgroundColor: `oklch(0.7 0.11 ${tile.hue} / 0.16)` } as CSSProperties}
        />
        <span className="relative text-xs font-semibold" style={{ color: `oklch(var(--rail-mark-l) 0.11 ${tile.hue})` } as CSSProperties}>
          {tile.mark}
        </span>
        {/* Asleep, the moon stands where the health dot would: a sleeping project's quiet is the operator's doing. */}
        {tile.asleep !== null ? (
          <span
            aria-hidden
            data-asleep
            className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border border-status-info bg-sidebar text-status-info"
          >
            <Moon className="size-2.5" />
          </span>
        ) : (
          tile.tone !== null && (
            <span aria-hidden className={cn("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-sidebar", TONE_DOT[tile.tone])} />
          )
        )}
      </RailItem>
      {sleeping && <ProjectSleepDialog project={tile.id} open onOpenChange={setSleeping} onSettled={sleeps.refresh} />}
    </>
  );
}

export function ProjectRail({
  view,
  onFloor,
  floorPath,
  go,
  pages,
}: {
  view: RailView;
  /** A project's pages, which each tile's menu opens in that project. */
  pages: readonly RailPage[];
  onFloor: boolean;
  floorPath: string;
  /** Navigate in place to a full path. */
  go: (path: string) => void;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const [adding, setAdding] = useState(false);
  // The remote function serves no add: the route's availability says so, and why.
  const addLock = useCommandAvailability("/api/projects");
  const preloadHref = usePreloadHref();
  const preloadFloor = (): void => preloadHref(floorPath);
  const travel = (path: string) => {
    go(path);
    if (isMobile) setOpenMobile(false);
  };
  const add = (): void => {
    if (addLock.disabled) return;
    // The sidebar's sheet stays open under the dialog on a phone: the dialog is
    // mounted inside it, and closing the sheet took the dialog with it.
    setAdding(true);
  };
  const closeAdd = (): void => {
    setAdding(false);
    if (isMobile) setOpenMobile(false);
  };
  // The `a` key opens the same dialog as the tile. Listened for once; the
  // ref holds this render's `add`.
  const addRef = useRef(add);
  addRef.current = add;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== ADD_PROJECT_KEY || typingOrBusy(event)) return;
      event.preventDefault();
      addRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <nav aria-label="Projects" className="flex h-full flex-col items-center gap-1 overflow-y-auto py-2">
      <RailItem
        label="All projects"
        ariaLabel="All projects"
        active={onFloor}
        href={floorPath}
        onPointerEnter={preloadFloor}
        onFocus={preloadFloor}
        onClick={(event) => {
          if (modified(event)) return;
          event.preventDefault();
          travel(floorPath);
        }}
      >
        <LayoutGrid className="size-4" />
      </RailItem>
      <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-sidebar-border" />
      {view.loading && (
        // Tile-sized, where the project tiles will stand, so the add tile does not jump down when they land.
        <Loading label="Loading the projects…" className="flex w-full flex-col items-center gap-1">
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex w-full flex-col items-center gap-1 py-1">
              <Skeleton className="size-9 rounded-lg" />
              <Skeleton className="h-[5px] w-5 rounded-full" />
            </div>
          ))}
        </Loading>
      )}
      {view.live.map((tile) => (
        <ProjectTile key={tile.id} tile={tile} go={travel} pages={pages} />
      ))}
      {view.dormant.length > 0 && <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-sidebar-border" />}
      {view.dormant.map((tile) => (
        <ProjectTile key={tile.id} tile={tile} go={travel} pages={pages} dim />
      ))}
      {/* Right after the projects, where the list ends, rather than pinned to the rail's foot. */}
      <RailItem
        label={
          addLock.disabled ? (
            `Add project · ${addLock.why}`
          ) : (
            <span className="flex items-center gap-2">
              Add project
              <kbd className="rounded-sm border border-border bg-muted px-1 font-sans text-xs text-muted-foreground uppercase">{ADD_PROJECT_KEY}</kbd>
            </span>
          )
        }
        ariaLabel={addLock.disabled ? `Add project · ${addLock.why}` : "Add project"}
        active={false}
        disabled={addLock.disabled}
        dashed
        onClick={add}
      >
        <Plus className="size-4" />
      </RailItem>
      <span className="flex-1" />
      <AddProjectDialog
        open={adding}
        onOpenChange={(open) => (open ? setAdding(true) : closeAdd())}
        onAdded={(result) => {
          closeAdd();
          go(pagePath(result.project.id, "/"));
        }}
      />
    </nav>
  );
}
