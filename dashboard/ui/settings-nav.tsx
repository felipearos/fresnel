/**
 * The sidebar while a Settings page is open. It replaces the project's pages
 * and loops with the two scopes a setting can live in: **Factory**, set once
 * for this machine and every project, and **Projects**, each one opening to
 * its own pages. The scope of the page on screen is the group it sits in, so
 * a change never lands somewhere the operator did not expect.
 *
 * The open project starts expanded; the others expand on a click and stay as
 * left while Settings is open.
 */
import { useState, type CSSProperties } from "react";
import { Link as RouterLink } from "@tanstack/react-router";
import {
  ArrowLeft,
  BellRing,
  Bot,
  CalendarClock,
  Cable,
  ChevronRight,
  FileText,
  FolderGit2,
  KeyRound,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import type { ProjectView } from "../contracts";
import { projectName } from "./project-model";
import { projectHue, projectMarks } from "./project-rail-model";
import { FACTORY_SECTIONS, PROJECT_SECTIONS, type FactorySectionId, type ProjectSectionId } from "./settings-sections";
import { Tip } from "./tip";

const FACTORY_ICONS: Record<FactorySectionId, LucideIcon> = {
  general: SlidersHorizontal,
  accounts: KeyRound,
  automations: CalendarClock,
  notifications: BellRing,
};

const PROJECT_ICONS: Record<ProjectSectionId, LucideIcon> = {
  general: SlidersHorizontal,
  gates: ShieldCheck,
  worktrees: FolderGit2,
  agents: Bot,
  connectors: Cable,
  prompts: FileText,
  danger: TriangleAlert,
};

/** Where the page on screen sits: a Factory section, or a section of one project. */
export type SettingsPlace = { scope: "factory"; section: string } | { scope: "project"; project: string; section: string };

/** Closes the sheet on a phone after a pick, as the project sidebar's links do. */
function useCloseOnPick(): () => void {
  const { isMobile, setOpenMobile } = useSidebar();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

export function SettingsNav({
  place,
  project,
  projects,
  changes,
}: {
  place: SettingsPlace;
  /** The project whose sidebar Settings replaced: Back returns to it. */
  project: string;
  projects: readonly ProjectView[] | null;
  /** Unsent edits per section of the open project's draft, flagged beside its pages. */
  changes: Partial<Record<ProjectSectionId, number>>;
}) {
  const closeOnPick = useCloseOnPick();
  const ids = projects?.map((entry) => entry.id) ?? [project];
  const marks = projectMarks(ids);
  const current = place.scope === "project" ? place.project : project;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([current]));
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <>
      <SidebarHeader className="gap-1 pb-0">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild className="text-muted-foreground">
              <RouterLink to="/p/$project/" params={{ project }} onClick={closeOnPick}>
                <ArrowLeft />
                <span>Back to {projectName(projects, project)}</span>
              </RouterLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <h2 className="px-2 pt-1 pb-1 text-base font-semibold">Settings</h2>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel className="justify-between">
            <span>Factory</span>
            <span className="rounded-sm border px-1.5 text-[10px] font-normal">all projects</span>
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {FACTORY_SECTIONS.map((section) => {
                const Icon = FACTORY_ICONS[section.id];
                return (
                  <SidebarMenuItem key={section.id}>
                    <SidebarMenuButton asChild isActive={place.scope === "factory" && place.section === section.id}>
                      <RouterLink to="/settings/$section" params={{ section: section.id }} onClick={closeOnPick}>
                        <Icon />
                        <span>{section.title}</span>
                      </RouterLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel className="justify-between">
            <span>Projects</span>
            <span className="rounded-sm border px-1.5 text-[10px] font-normal tabular-nums">{ids.length}</span>
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {ids.map((id) => {
                const expanded = open.has(id);
                const hue = projectHue(id);
                return (
                  <SidebarMenuItem key={id}>
                    <SidebarMenuButton onClick={() => toggle(id)} aria-expanded={expanded} className="font-medium">
                      <span
                        aria-hidden
                        className="grid size-5 shrink-0 place-items-center rounded-md text-[9px] font-semibold"
                        style={{ backgroundColor: `oklch(0.7 0.11 ${hue} / 0.16)`, color: `oklch(var(--rail-mark-l) 0.11 ${hue})` } as CSSProperties}
                      >
                        {marks.get(id) ?? id.slice(0, 2).toUpperCase()}
                      </span>
                      <span className="truncate">{projectName(projects, id)}</span>
                      <ChevronRight className={cn("ml-auto text-muted-foreground transition-transform", expanded && "rotate-90")} />
                    </SidebarMenuButton>
                    {expanded && (
                      <SidebarMenuSub>
                        {PROJECT_SECTIONS.map((section) => {
                          const Icon = PROJECT_ICONS[section.id];
                          const unsent = id === current ? (changes[section.id] ?? 0) : 0;
                          const active = place.scope === "project" && place.project === id && place.section === section.id;
                          return (
                            <SidebarMenuSubItem key={section.id}>
                              <SidebarMenuSubButton asChild isActive={active} className={cn(section.id === "danger" && "text-status-bad hover:text-status-bad")}>
                                <RouterLink to="/p/$project/settings/$section" params={{ project: id, section: section.id }} onClick={closeOnPick}>
                                  <Icon />
                                  <span>{section.title}</span>
                                  {unsent > 0 && (
                                    <Tip content={`${unsent} unsent`}>
                                      <span className="ml-auto rounded-sm border border-status-warn/50 px-1 text-[10px] text-status-warn tabular-nums">{unsent}</span>
                                    </Tip>
                                  )}
                                </RouterLink>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          );
                        })}
                      </SidebarMenuSub>
                    )}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </>
  );
}
