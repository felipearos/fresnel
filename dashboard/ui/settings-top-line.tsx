/**
 * Where a project's settings go and of which repository they are: on a phone
 * one line at the top of every section (#1038), in place of the title, the
 * intro and the chip of a wide page, which are in the header and its help.
 */
import { useLayoutEffect, useRef, type ReactNode } from "react";

import type { ProjectSettingsView } from "../contracts";
import { cn } from "@/lib/utils";
import { FilterChips } from "./pager";
import type { ProjectSectionId } from "./settings-sections";

/** Where a change goes: a PR to the project's config, this machine, or nowhere. */
export type Via = "pr" | "machine" | "read";

/** Where each section's changes go. */
export const SECTION_VIA: Record<ProjectSectionId, Via> = {
  general: "pr",
  gates: "pr",
  worktrees: "pr",
  agents: "machine",
  connectors: "machine",
  prompts: "read",
  danger: "machine",
};

const VIA_WORDS: Record<Via, string> = {
  pr: "Changes open a PR",
  machine: "Saved on this machine",
  read: "Read only",
};

export type Repositories = NonNullable<ProjectSettingsView["repos"]>;

export interface RepositoryChoice {
  repos: Repositories;
  /** Absent, the project's first. */
  repo?: string;
  /** Something typed for the one on screen is not sent. */
  held: boolean;
  onRepo: (repo: string | undefined) => void;
}

const HELD = "Propose or discard what you changed here to see another repository.";
/** The same in one line of the narrowest phone. */
const HELD_PHONE = "Send or discard your changes to switch repository.";

function RepositoryChips({ repos, repo, held, onRepo }: RepositoryChoice) {
  return (
    <FilterChips
      label="Show the settings of"
      value={repo ?? repos.find((each) => each.home)?.key ?? ""}
      onChange={(key) => !held && onRepo(repos.find((each) => each.key === key)?.home === true ? undefined : key)}
      options={repos.map(({ key }) => ({ value: key, label: key }))}
    />
  );
}

/** Which repository a wide page shows. */
export function RepositoryChooser(choice: RepositoryChoice) {
  if (choice.repos.length < 2) return null;
  return (
    <div className="space-y-1" data-repository-chooser>
      <RepositoryChips {...choice} />
      {choice.held && <p className="text-xs text-muted-foreground">{HELD}</p>}
    </div>
  );
}

/** The phone's top line. `chooser` is null in a section that is of no one repository. */
export function SettingsTopLine({ via, chooser, action }: { via: Via; chooser: RepositoryChoice | null; /** A button of the section, last in the line. */ action?: ReactNode }) {
  const choice = chooser !== null && chooser.repos.length > 1 ? chooser : null;
  return (
    <div data-settings-top-line>
      <div className="flex h-11 items-center gap-3">
        {choice !== null && <ScrollingChips {...choice} />}
        <span className={cn("ml-auto shrink-0 text-xs whitespace-nowrap", via === "pr" ? "text-status-good" : "text-muted-foreground")}>{VIA_WORDS[via]}</span>
        {action}
      </div>
      {choice?.held === true && <p data-held className="text-xs text-muted-foreground">{HELD_PHONE}</p>}
    </div>
  );
}

/** The choice in one row that scrolls sideways, where the chips of other pages wrap. */
function ScrollingChips(choice: RepositoryChoice) {
  const box = useRef<HTMLDivElement>(null);
  const { repo, repos } = choice;
  // The page starts anew with each repository: without this, the one just chosen could be out of sight.
  useLayoutEffect(() => {
    const chosen = box.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (box.current == null || chosen == null) return;
    // Not `scrollIntoView`, which moves the page as well.
    const { left, width } = chosen.getBoundingClientRect();
    const around = box.current.getBoundingClientRect();
    box.current.scrollLeft += left + width / 2 - (around.left + around.width / 2);
  }, [repo, repos.length]);
  return (
    <div ref={box} data-repository-chooser className="flex min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&>*]:shrink-0 [&>*]:flex-nowrap">
      <RepositoryChips {...choice} />
    </div>
  );
}
