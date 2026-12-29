/**
 * The project header's left half: where the page is (project and page, the
 * project a switcher) and how the project's agents are doing, as pills that
 * open the Agents page. The right half (stamp, page help, sleep, Agents menu, panel)
 * stays in `app.tsx`, beside the state it reads.
 */
import { ChevronsUpDown, Moon } from "lucide-react";
import type { CSSProperties } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { DashboardLoop } from "../contracts";
import type { RailTile, RailView } from "./project-rail-model";
import { healthPills, loopHealth } from "./project-header-model";
import { Dot, TONE_DOT, toneOf } from "./shell-parts";
import { Tip } from "./tip";

/** A rail tile's letters at header size, in the same hue as on the rail. */
export function Mark({ tile }: { tile: Pick<RailTile, "mark" | "hue"> }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-[10px] leading-none font-bold tracking-tight"
      style={{ backgroundColor: `oklch(0.7 0.11 ${tile.hue} / 0.16)`, color: `oklch(var(--rail-mark-l) 0.11 ${tile.hue})` } as CSSProperties}
    >
      {tile.mark}
    </span>
  );
}

function SwitcherItem({ tile, go }: { tile: RailTile; go: (path: string) => void }) {
  return (
    <DropdownMenuItem onSelect={() => go(tile.href)} className={cn("flex items-center gap-2", tile.active && "bg-accent/60")}>
      <Mark tile={tile} />
      <span className="truncate">{tile.name}</span>
      <span className="ml-auto flex items-center">
        {tile.asleep !== null ? (
          <Moon className="size-3 text-status-info" />
        ) : (
          tile.tone !== null && <span className={cn("size-1.5 rounded-full", TONE_DOT[tile.tone])} />
        )}
      </span>
    </DropdownMenuItem>
  );
}

/**
 * `loggd ⇅ / Agents`: the project opens a switcher that keeps the page, the
 * way a rail tile does; the page is the header's heading.
 */
export function ProjectCrumb({
  project,
  title,
  rail,
  go,
}: {
  project: string;
  title: string;
  rail: RailView;
  go: (path: string) => void;
}) {
  const tiles = [...rail.live, ...rail.dormant];
  const own = tiles.find((tile) => tile.id === project);
  const name = own?.name ?? project;
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-sm max-md:gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          // Where both do not fit, the project's name gives way: its mark still says which it is, and the page draws no title of its own (#990).
          // Not past its mark and its chevron, which cannot shrink and would be drawn over the title.
          className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 max-md:min-w-14.5 max-md:shrink-[999] max-md:px-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={`Project ${name}, switch project`}
        >
          {own && <Mark tile={own} />}
          <span className="max-w-56 min-w-[6ch] truncate max-md:min-w-0 font-medium" title={name}>
            {name}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-96 w-60 overflow-y-auto">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Projects</DropdownMenuLabel>
          {rail.live.map((tile) => (
            <SwitcherItem key={tile.id} tile={tile} go={go} />
          ))}
          {rail.dormant.length > 0 && <DropdownMenuSeparator />}
          {rail.dormant.map((tile) => (
            <SwitcherItem key={tile.id} tile={tile} go={go} />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-hidden className="text-muted-foreground">
        /
      </span>
      <h1 className="truncate font-medium">{title}</h1>
    </div>
  );
}

/** The project's health at a glance on every page, on a wide screen only (`lg`); a pill opens the Agents page. */
export function HealthPills({ loops, onOpen }: { loops: readonly DashboardLoop[] | null; onOpen: () => void }) {
  if (loops === null) return null;
  const counts = healthPills(loopHealth(loops.map((entry) => toneOf(entry.loopStatus))));
  if (counts.length === 0) return null;
  return (
    <div className="hidden shrink-0 items-center gap-1.5 lg:flex">
      {counts.map((entry) => (
        <Tip key={entry.label} content="Open the agents">
          <button
            type="button"
            onClick={onOpen}
            className="inline-flex h-6 items-center gap-1.5 rounded-full border bg-muted/40 px-2 text-xs text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
          >
            <Dot tone={entry.tone} />
            <span className="font-semibold text-foreground">{entry.count}</span>
            {entry.label}
          </button>
        </Tip>
      ))}
    </div>
  );
}
