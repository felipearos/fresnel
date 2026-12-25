/**
 * The Agents view of All projects on a phone (#1025), in place of the
 * desktop's Inbox, Matrix and Lanes: every agent of every project in one list,
 * by state, by project or by role. A row opens the agent's loop page. The
 * groups, their order and which start open are `floor-agents-model.ts`'s.
 */
import { type ReactNode, useLayoutEffect, useMemo, useState } from "react";

import type { LoopRole } from "../contracts";
import { Skeleton } from "@/components/ui/skeleton";
import type { ProjectRead } from "./factory-model";
import { age, type AgentLine } from "./factory-views-model";
import { AgentDot, AgentFace, LOADING_LABEL, placeholderIds, ProjectMark, ROLE_TITLE } from "./factory-views";
import { type AgentGroup, agentGroups, agentWord, type Grouping, GROUPINGS, isGrouping } from "./floor-agents-model";
import { ROW, RowPlaceholder, useProjectName } from "./floor-phone";
import { emptyFloorLine, NO_AGENTS } from "./floor-reads-model";
import { Fold, type FoldHandle, useFold } from "./fold";
import { Loading } from "./loading";
import { RecordList, RecordRow } from "./record-row";
import { Segmented } from "./usage-parts";

/** How many of a group's agents show before the button. */
const GROUP_FIRST = 8;

const GROUPING_KEY = "ralph.factory.grouping";

/** How the list is grouped, kept for the browser's session. */
export function useGrouping(): [Grouping, (next: Grouping) => void] {
  const [grouping, setGrouping] = useState<Grouping>(() => {
    try {
      const kept = sessionStorage.getItem(GROUPING_KEY) ?? "";
      return isGrouping(kept) ? kept : "state";
    } catch {
      return "state";
    }
  });
  return [
    grouping,
    (next) => {
      setGrouping(next);
      try {
        sessionStorage.setItem(GROUPING_KEY, next);
      } catch {
        // A blocked store only loses the choice on the way back.
      }
    },
  ];
}

/** The groups on the page by id, so a counter of another view can open the one it counts. */
export type GroupFolds = Map<string, FoldHandle>;

function AgentRecord({ agent, nowMs }: { agent: AgentLine; nowMs: number }) {
  const nameOf = useProjectName();
  const held = [agent.issue !== null && `#${agent.issue}`, agent.title].filter(Boolean).join(" ");
  const since = age(agent.lastAt, nowMs);
  return (
    <RecordRow
      className={ROW}
      href={agent.href}
      // The project is in the title, which wraps, and not among the facts, which are cut.
      title={
        <>
          <span className="font-medium">{agent.loop}</span> <span className="text-muted-foreground">· {nameOf(agent.project)}</span>
        </>
      }
      facts={[held || agent.doing]}
      value={
        <span className="inline-flex items-center gap-1.5">
          <AgentDot state={agent.state} />
          <span>
            {agentWord(agent)}
            {since !== null ? (
              <>
                <span className="sr-only">, last seen</span> {since} <span className="sr-only">ago</span>
              </>
            ) : (
              // Said, not left out: a row without an age would read as one that was cut.
              <>
                {" "}
                <span aria-hidden>—</span>
                <span className="sr-only">, last seen at no known time</span>
              </>
            )}
          </span>
        </span>
      }
      leading={<AgentFace project={agent.project} loop={agent.loop} />}
    />
  );
}

/** What stands in a group with no agent to list, which only a project can be. */
function emptyLine({ outcome }: AgentGroup): string {
  if (outcome.state === "loading") return "Reading…";
  if (outcome.state === "failed") return outcome.message;
  return "No agent runs here.";
}

/** Whether all of a group or of the timeline shows, kept like its fold for the way back from an agent's page. */
export function useShowAll(id: string): [boolean, (all: boolean) => void] {
  const key = `ralph.factory.all.${id}`;
  const [all, setAll] = useState(() => {
    try {
      return sessionStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  return [
    all,
    (next) => {
      setAll(next);
      try {
        if (next) sessionStorage.setItem(key, "1");
        else sessionStorage.removeItem(key);
      } catch {
        // A blocked store only folds the list again on the way back.
      }
    },
  ];
}

function GroupFold({ group, title, folds, nowMs }: { group: AgentGroup; title: string; folds: GroupFolds; nowMs: number }) {
  const fold = useFold();
  useLayoutEffect(() => {
    folds.set(group.id, fold);
    return () => void folds.delete(group.id);
  }, [folds, group.id, fold]);
  const [all, setAll] = useShowAll(group.id);
  const read = group.outcome.state === "read";
  return (
    <Fold
      fold={fold}
      memory={`floor-agents:${group.id}`}
      level={3}
      title={title}
      {...(group.title === null ? {} : { count: group.agents.length })}
      {...(group.summary === null ? {} : { summary: group.summary })}
      {...(group.outcome.state === "failed" ? { tone: "warn" as const } : {})}
      startsOpen={group.startsOpen}
      // An agent that stops opens its group again, once.
      {...(read ? { needs: group.agents.filter(({ state }) => state === "blocked").map(({ key }) => key) } : {})}
      className="[&_h3>button]:px-4"
    >
      {group.agents.length === 0 ? (
        <p className="px-4 pb-3 text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">{emptyLine(group)}</p>
      ) : (
        <RecordList
          groups={[{ items: group.agents }]}
          itemKey={(agent) => agent.key}
          first={GROUP_FIRST}
          all={all}
          onAll={setAll}
          render={(agent) => <AgentRecord agent={agent} nowMs={nowMs} />}
        />
      )}
    </Fold>
  );
}

export interface PhoneAgentsProps {
  reads: readonly ProjectRead[];
  loaded: boolean;
  /** Every project's id, known before any has answered. */
  ids: readonly string[];
  nowMs: number;
  grouping: Grouping;
  onGrouping: (next: Grouping) => void;
  folds: GroupFolds;
}

export function PhoneAgents({ reads, loaded, ids, nowMs, grouping, onGrouping, folds }: PhoneAgentsProps) {
  const nameOf = useProjectName();
  const groups = useMemo(() => agentGroups(reads, grouping, nowMs), [reads, grouping, nowMs]);
  const titleOf = (group: AgentGroup): string => group.title ?? (grouping === "role" ? ROLE_TITLE[group.key as LoopRole] : nameOf(group.key));

  let list: ReactNode;
  if (!loaded) list = <AgentsLoading ids={ids} grouping={grouping} nameOf={nameOf} />;
  else if (groups.length === 0) list = <p className="text-sm text-muted-foreground">{emptyFloorLine(reads, NO_AGENTS)}</p>;
  else {
    list = (
      <div data-page-bleed className="divide-y border-y">
        {groups.map((group) => (
          <GroupFold key={group.id} group={group} title={titleOf(group)} folds={folds} nowMs={nowMs} />
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <Segmented label="Group the agents by" options={GROUPINGS.map(([value, label]) => ({ value, label }))} value={grouping} onChange={onGrouping} />
      {list}
    </div>
  );
}

/** The list before every project has answered; the projects' names are known already. */
function AgentsLoading({ ids, grouping, nameOf }: { ids: readonly string[]; grouping: Grouping; nameOf: (id: string) => string }) {
  return (
    <Loading label={LOADING_LABEL}>
      <div data-page-bleed className="divide-y divide-border border-y">
        {grouping === "project"
          ? placeholderIds(ids).map((id, index) =>
              id === null ? (
                <RowPlaceholder key={index} leading={<Skeleton className="size-6 shrink-0 rounded-md" />} />
              ) : (
                <RowPlaceholder key={id} leading={<ProjectMark id={id} />} title={nameOf(id)} />
              ),
            )
          : Array.from({ length: GROUP_FIRST }, (_, row) => <RowPlaceholder key={row} leading={<Skeleton className="size-5 shrink-0 rounded-full" />} />)}
      </div>
    </Loading>
  );
}
