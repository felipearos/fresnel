/**
 * The header's Agents menu: one button whose dot is the worst state among the
 * Verifier, Sentinel, Reviewer and Difficulty routing sheets, and whose rows say
 * each one's state before it is opened. The button's accessible name lists the
 * same states, since the dot alone says nothing to a screen reader. Each row opens
 * its sheet, which asks before closing over unsaved edits. The words are
 * `agents-menu-model.ts`'s. `useAgentRules` is what is under the menu, for a
 * phone's Project page too, whose header has no such button.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";

import type { DashboardOverview } from "../contracts";
import { triagers } from "../contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { agentEntry, routingEntry, worstTone, type MenuEntry, type MenuSheet, type MenuTone } from "./agents-menu-model";
import { isRemote } from "./api";
import { JavSettings } from "./jav";
import { GuardedSheet } from "./rules-ui";
import { ReviewerSettings } from "./reviewer";
import { SentinelSettings } from "./sentinel";
import { useJav, useReviewerRules, useRulesOnlyRefresh, useSentinelRules, useVerifierRules } from "./use-reads";
import { VerifierSettings } from "./verifier";

const DOT: Record<MenuTone, string> = {
  good: "bg-status-good",
  warn: "bg-status-warn",
  bad: "bg-status-bad",
  idle: "bg-muted-foreground/40",
};

/*
 * One hook apiece, mounted only where its route exists (a rostered role, on
 * the local dashboard), so the menu never reads a route it would 404 on.
 * Each reports its view up; the rules-only read skips the open-PR lookup,
 * as the agent cards' Off line does (#65).
 */
function VerifierProbe({ onView }: { onView: (entry: MenuEntry) => void }) {
  const read = useVerifierRules().read;
  const view = read.state === "loading" ? null : read.data;
  const failed = read.state === "error";
  useEffect(() => onView(agentEntry("verifier", { rostered: true, remote: false, view, failed })), [view, failed, onView]);
  return null;
}

function SentinelProbe({ onView }: { onView: (entry: MenuEntry) => void }) {
  const read = useSentinelRules().read;
  const view = read.state === "loading" ? null : read.data;
  const failed = read.state === "error";
  useEffect(() => onView(agentEntry("sentinel", { rostered: true, remote: false, view, failed })), [view, failed, onView]);
  return null;
}

function ReviewerProbe({ onView }: { onView: (entry: MenuEntry) => void }) {
  const read = useReviewerRules().read;
  const view = read.state === "loading" ? null : read.data;
  const failed = read.state === "error";
  useEffect(() => onView(agentEntry("reviewer", { rostered: true, remote: false, view, failed })), [view, failed, onView]);
  return null;
}

const SHEET_COPY: Record<MenuSheet, { title: string; description: string }> = {
  verifier: { title: "Verifier", description: "How the verifier judges a merge in production, and what it may do about one." },
  sentinel: { title: "Sentinel", description: "Which production errors the sentinel turns into tickets, and how many a day." },
  reviewer: { title: "Reviewer", description: "Whether the reviewer panel posts its findings on pull requests, and how many heads it reviews a day." },
  routing: {
    title: "Difficulty routing",
    description: "Send each difficulty label to the loops that should take it, e.g. hard tickets to the loops on a frontier model.",
  },
};

/** The rules of a project's agents, for the menu of a wide header and the Project page of a phone. */
export interface AgentRules {
  /** One per sheet, in the order they are listed. */
  entries: MenuEntry[];
  /** Reads every state again: each row is as of the moment someone looked, and a switch PR merged elsewhere shows. */
  reload: () => void;
  open: (sheet: MenuSheet) => void;
  /** Whether a sheet is open. */
  isOpen: boolean;
  /** Why a row has no sheet, when a role nobody holds is one of them. */
  note: string | null;
  /** What reads the states, and the open sheet: drawn once, beside what lists the entries. */
  parts: ReactNode;
}

export function useAgentRules(data: DashboardOverview | null): AgentRules {
  const loops = data?.loops ?? [];
  const remote = isRemote();
  const verifierLoop = loops.find((entry) => entry.role === "verifier")?.loop ?? null;
  const sentinelLoop = loops.find((entry) => entry.role === "sentinel")?.loop ?? null;
  const reviewerLoop = loops.find((entry) => entry.role === "reviewer")?.loop ?? null;
  const javRead = useJav();
  const jav = javRead.read;
  const javView = jav.state === "loading" ? null : jav.data;
  // A one-shot read, made when the list first draws: re-read it whenever the
  // list or the routing sheet opens, so neither shows a routing (or a failed
  // read) older than the moment someone looked.
  const reloadJav = javRead.reload;
  const refreshVerifier = useRulesOnlyRefresh("verifier");
  const refreshSentinel = useRulesOnlyRefresh("sentinel");
  const refreshReviewer = useRulesOnlyRefresh("reviewer");

  const [probed, setProbed] = useState<Partial<Record<"verifier" | "sentinel" | "reviewer", MenuEntry>>>({});
  const onVerifier = useCallback((entry: MenuEntry) => setProbed((now) => ({ ...now, verifier: entry })), []);
  const onSentinel = useCallback((entry: MenuEntry) => setProbed((now) => ({ ...now, sentinel: entry })), []);
  const onReviewer = useCallback((entry: MenuEntry) => setProbed((now) => ({ ...now, reviewer: entry })), []);
  const [open, setOpen] = useState<MenuSheet | null>(null);
  const [dirty, setDirty] = useState(0);
  // A sheet opened anew starts clean; its form reports its own count once it mounts.
  const openSheet = (sheet: MenuSheet | null) => {
    setDirty(0);
    if (sheet === "routing") reloadJav();
    setOpen(sheet);
  };

  const probeVerifier = verifierLoop !== null && !remote;
  const probeSentinel = sentinelLoop !== null && !remote;
  const probeReviewer = reviewerLoop !== null && !remote;
  const entries: MenuEntry[] = [
    probeVerifier && probed.verifier ? probed.verifier : agentEntry("verifier", { rostered: verifierLoop !== null, remote, view: null }),
    probeSentinel && probed.sentinel ? probed.sentinel : agentEntry("sentinel", { rostered: sentinelLoop !== null, remote, view: null }),
    // The reviewer's row only where one is rostered: most projects have none, and it needs no setup to run.
    ...(reviewerLoop === null
      ? []
      : [probeReviewer && probed.reviewer ? probed.reviewer : agentEntry("reviewer", { rostered: true, remote, view: null })]),
    routingEntry(javView, jav.state === "error"),
  ];
  return {
    entries,
    reload: () => {
      reloadJav();
      if (probeVerifier) refreshVerifier();
      if (probeSentinel) refreshSentinel();
      if (probeReviewer) refreshReviewer();
    },
    open: openSheet,
    isOpen: open !== null,
    note:
      verifierLoop === null || sentinelLoop === null
        ? "Add a loop with the verifier or sentinel role on the Agents page to set it up here."
        : null,
    parts: (
      <>
        {probeVerifier && <VerifierProbe onView={onVerifier} />}
        {probeSentinel && <SentinelProbe onView={onSentinel} />}
        {probeReviewer && <ReviewerProbe onView={onReviewer} />}
        {open !== null && (
          <GuardedSheet open onOpenChange={(next) => !next && openSheet(null)} dirty={dirty}>
            <SheetHeader className="border-b pr-12">
              <SheetTitle>{SHEET_COPY[open].title}</SheetTitle>
              <SheetDescription>{SHEET_COPY[open].description}</SheetDescription>
            </SheetHeader>
            <div className="p-4">
              {open === "verifier" && <VerifierSettings loop={verifierLoop} onDirtyChange={setDirty} />}
              {open === "sentinel" && <SentinelSettings loop={sentinelLoop} onDirtyChange={setDirty} />}
              {open === "reviewer" && <ReviewerSettings onDirtyChange={setDirty} />}
              {open === "routing" && (
                <JavSettings
                  intake={{ untriaged: data?.frontier?.view?.untriaged.length ?? null, triagers: triagers(loops).map((entry) => entry.loop) }}
                  onDirtyChange={setDirty}
                />
              )}
            </div>
          </GuardedSheet>
        )}
      </>
    ),
  };
}

/** `onSheet` hears whether a sheet of the menu is open: a phone draws no menu, but one turned upright must keep the sheet and what was typed in it. */
export function AgentsMenu({ data, onSheet }: { data: DashboardOverview | null; onSheet: (open: boolean) => void }) {
  const rules = useAgentRules(data);
  const { isOpen } = rules;
  useEffect(() => {
    onSheet(isOpen);
    return () => onSheet(false);
  }, [isOpen, onSheet]);
  const { entries } = rules;
  const tone = worstTone(entries);
  return (
    <>
      {rules.parts}
      <DropdownMenu
        onOpenChange={(next) => {
          if (next) rules.reload();
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            className="relative size-8 text-muted-foreground max-md:hidden"
            title="Verifier, Sentinel, Reviewer and Difficulty routing"
            aria-label={`Agents: ${entries.map((entry) => `${entry.label} ${entry.state}`).join(", ")}`}
          >
            <SlidersHorizontal className="size-4" />
            {/* The worst of the rows, on the icon's corner like a rail tile's health. */}
            <span className={cn("absolute top-1 right-1 size-2 rounded-full ring-2 ring-background", DOT[tone])} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Project agents</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {entries.map((entry) => (
            <DropdownMenuItem
              key={entry.sheet}
              disabled={!entry.available}
              onSelect={() => entry.available && rules.open(entry.sheet)}
              className="flex items-center gap-2"
            >
              <span className={cn("size-1.5 shrink-0 rounded-full", DOT[entry.tone])} aria-hidden />
              <span className="truncate">{entry.label}</span>
              <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">{entry.state}</span>
            </DropdownMenuItem>
          ))}
          {rules.note !== null && (
            <>
              <DropdownMenuSeparator />
              <p className="px-2 py-1.5 text-xs text-muted-foreground">{rules.note}</p>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
