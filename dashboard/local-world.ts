/**
 * The local server's route world (#350): every row of the route table, decided
 * by its feature group, which sits beside its feature's adapter. A group is a
 * function of its dependency: it answers its rows through handlers, and
 * decides `NOT_SERVED` for them when the dependency is not configured. The
 * return type is the registry's `RouteWorld`, so a row no group decides is a
 * compile error here.
 */
import { agentsRosterGroup, type AgentsRosterDeps, type ProjectRemovalDeps } from "./agents-roster-group";
import { automationsGroup, type AutomationsGroupDeps } from "./automations-group";
import { chatGroup, type ChatContext, type ChatGroupDeps } from "./chat-group";
import type { ClaudeAccountsAdapter } from "./claude-accounts-adapter";
import { claudeAccountsGroup } from "./claude-accounts-group";
import type { ConnectorsAdapter } from "./connectors-adapter";
import { connectorsGroup } from "./connectors-group";
import { controlGroup, type ControlGroupDeps } from "./control-group";
import { controlViewGroup, type ControlViewGroupDeps } from "./control-view-group";
import { dashboardGroup, type DashboardGroupDeps } from "./dashboard-group";
import { doctorGroup, type DoctorGroupDeps } from "./doctor-group";
import type { EvalsAdapter } from "./evals-adapter";
import { evalsGroup } from "./evals-group";
import type { Env } from "./contracts";
import type { HarnessVersionKeeper } from "./harness-version";
import { harnessVersionGroup } from "./harness-version-group";
import { hostSettingsGroup } from "./host-settings-group";
import type { PushAdapter } from "./push-adapter";
import { pushGroup } from "./push-group";
import type { IntakeAdapter } from "./intake-adapter";
import { intakeGroup } from "./intake-group";
import type { JavAdapter } from "./jav-adapter";
import { javGroup } from "./jav-group";
import type { LearningsFileAdapter } from "./learnings-file-adapter";
import { learningsFileGroup } from "./learnings-file-group";
import { lifecycleGroup, type LifecycleGroupDeps } from "./lifecycle-group";
import { lineupGroup } from "./lineup-group";
import { onboardingGroup, type OnboardingGroupDeps } from "./onboarding-group";
import { outputGroup, type OutputGroupDeps } from "./output-group";
import type { ProjectSleepAdapter } from "./project-sleep-adapter";
import { projectReposGroup, type ProjectReposGroupDeps } from "./project-repos-group";
import { projectSleepGroup } from "./project-sleep-group";
import type { PullDetailAdapter } from "./pull-detail-adapter";
import { pullDetailGroup, type PullsOf } from "./pull-detail-group";
import { projectsGroup, type ProjectsGroupDeps } from "./projects-group";
import { recordsGroup, type RecordsGroupDeps } from "./records-group";
import { remoteOnlyGroup } from "./remote-only-group";
import { settingsGroup, type SettingsGroupDeps } from "./settings-group";
import { streamGroup, type StreamGroupDeps } from "./stream-group";
import type { TicketDetailAdapter } from "./ticket-detail-adapter";
import { ticketDetailGroup } from "./ticket-detail-group";
import type { TicketOpenAdapter } from "./ticket-open-adapter";
import { ticketOpenGroup } from "./ticket-open-group";
import { usageGroup, type UsageGroupDeps } from "./usage-group";
import type { RouteWorld } from "./route-table";

/** What the groups that hold handlers need, keyed by the group's name. */
export interface LocalWorldDeps {
  pullDetail?: PullDetailAdapter;
  pullsOf?: PullsOf;
  chat?: ChatGroupDeps;
  control?: ControlGroupDeps;
  ticketDetail?: TicketDetailAdapter;
  ticketOpen?: TicketOpenAdapter;
  jav?: JavAdapter;
  projectSleep?: ProjectSleepAdapter;
  claudeAccounts?: ClaudeAccountsAdapter;
  connectors?: ConnectorsAdapter;
  learningsFile?: LearningsFileAdapter;
  doctor?: DoctorGroupDeps;
  dashboard?: DashboardGroupDeps;
  controlView?: ControlViewGroupDeps;
  usage?: UsageGroupDeps;
  stream?: StreamGroupDeps;
  output?: OutputGroupDeps;
  lifecycle?: LifecycleGroupDeps;
  evals?: EvalsAdapter;
  agentsRoster?: AgentsRosterDeps;
  projectRemoval?: ProjectRemovalDeps;
  records?: RecordsGroupDeps;
  projects?: ProjectsGroupDeps;
  settings?: SettingsGroupDeps;
  hostSettings?: Env;
  push?: PushAdapter;
  harnessVersion?: Pick<HarnessVersionKeeper, "latest" | "update">;
  intake?: IntakeAdapter;
  lineup?: (request: Request) => Promise<Response>;
  onboarding?: OnboardingGroupDeps;
  projectRepos?: ProjectReposGroupDeps;
  automations?: AutomationsGroupDeps;
}

/** What every local handler is called with: the HTTP request, for its body (a write row reads it) and its abort signal. */
export type LocalContext = ChatContext;

export function localWorld(deps: LocalWorldDeps): RouteWorld<LocalContext> {
  return {
    ...projectsGroup(deps.projects),
    ...dashboardGroup(deps.dashboard),
    ...controlViewGroup(deps.controlView),
    ...usageGroup(deps.usage),
    ...streamGroup(deps.stream),
    ...outputGroup(deps.output),
    ...javGroup(deps.jav),
    ...intakeGroup(deps.intake),
    ...ticketDetailGroup(deps.ticketDetail),
    ...ticketOpenGroup(deps.ticketOpen, deps.ticketDetail),
    ...projectSleepGroup(deps.projectSleep),
    ...claudeAccountsGroup(deps.claudeAccounts),
    ...connectorsGroup(deps.connectors),
    ...learningsFileGroup(deps.learningsFile),
    ...evalsGroup(deps.evals),
    ...controlGroup(deps.control),
    ...settingsGroup(deps.settings),
    ...onboardingGroup(deps.onboarding),
    ...projectReposGroup(deps.projectRepos),
    ...lifecycleGroup(deps.lifecycle),
    ...doctorGroup(deps.doctor),
    ...chatGroup(deps.chat),
    ...recordsGroup(deps.records),
    ...lineupGroup(deps.lineup),
    ...hostSettingsGroup(deps.hostSettings),
    ...pushGroup(deps.push),
    ...harnessVersionGroup(deps.harnessVersion),
    ...automationsGroup(deps.automations),
    ...pullDetailGroup(deps.pullDetail, deps.pullsOf),
    ...agentsRosterGroup(deps.agentsRoster, deps.projectRemoval),
    ...remoteOnlyGroup,
  };
}
