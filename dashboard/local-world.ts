/**
 * The local server's route world (#350): every row of the route table, decided
 * by the feature group whose route module answers it today. Each group sits
 * beside its feature's adapter or route module; the return type is the
 * registry's `RouteWorld`, so a row no group decides is a compile error here.
 */
import { agentsGroup } from "./agents-group";
import { automationsGroup } from "./automations-group";
import { chatGroup, type ChatContext, type ChatGroupDeps } from "./chat-group";
import { claudeAccountsGroup } from "./claude-accounts-group";
import { connectorsGroup } from "./connectors-group";
import { controlGroup, type ControlGroupDeps } from "./control-group";
import { doctorGroup } from "./doctor-group";
import { evalsGroup } from "./evals-group";
import { hostSettingsGroup } from "./host-settings-group";
import { intakeGroup } from "./intake-group";
import { javGroup } from "./jav-group";
import { learningsFileGroup } from "./learnings-file-group";
import { lifecycleGroup, type LifecycleGroupDeps } from "./lifecycle-group";
import { lineupGroup } from "./lineup-group";
import { onboardingGroup } from "./onboarding-group";
import { projectSleepGroup } from "./project-sleep-group";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { pullDetailGroup } from "./pull-detail-group";
import { recordsGroup } from "./records-group";
import { remoteOnlyGroup } from "./remote-only-group";
import { serverGroup } from "./server-group";
import { ticketDetailGroup } from "./ticket-detail-group";
import type { RouteWorld } from "./route-table";

/** What the groups that hold handlers need, keyed by the group's name. */
export interface LocalWorldDeps {
  pullDetail?: PullDetailAdapter;
  chat?: ChatGroupDeps;
  control?: ControlGroupDeps;
  lifecycle?: LifecycleGroupDeps;
}

/** What every local handler is called with: the HTTP request, for its body (a write row reads it) and its abort signal. */
export type LocalContext = ChatContext;

export function localWorld(deps: LocalWorldDeps): RouteWorld<LocalContext> {
  return {
    ...serverGroup,
    ...javGroup,
    ...intakeGroup,
    ...ticketDetailGroup,
    ...projectSleepGroup,
    ...claudeAccountsGroup,
    ...connectorsGroup,
    ...learningsFileGroup,
    ...evalsGroup,
    ...controlGroup(deps.control),
    ...onboardingGroup,
    ...agentsGroup,
    ...lifecycleGroup(deps.lifecycle),
    ...doctorGroup,
    ...chatGroup(deps.chat),
    ...recordsGroup,
    ...lineupGroup,
    ...hostSettingsGroup,
    ...automationsGroup,
    ...pullDetailGroup(deps.pullDetail),
    ...remoteOnlyGroup,
  };
}
