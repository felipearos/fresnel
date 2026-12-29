/**
 * The project's usage page as a registry decision (#354): the project's own
 * spend from its loops' logs, with the account's plan across every project and
 * the machine's UsageBar reading merged beside it when those are configured.
 * A page asks for the tasks it draws, and a loop page for its own loop
 * (`usage-tasks.ts`); a bare request gets the whole report. Without the
 * project's usage read the row is not served.
 */
import type {
  AccountUsageView,
  DailySpendView,
  MachineSpendView,
  PlanUsageView,
  ProjectUsageReport,
  SpendWindows,
  UsageBarView,
  UsageReport,
} from "./contracts";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";
import { isPartAsk, parseUsageAsk, usageAnswer } from "./usage-tasks";

/** A project's own spend, as its usage report carries it; a partial reader may lack either. */
export type OwnSpend = { spend?: SpendWindows; daily?: DailySpendView[] };

/** The project's usage and cost, read from its loops' own logs. */
export type UsageRead = () => Promise<UsageReport>;

/** The account's plan and spend across every project, given this project's own reading. */
export type AccountRead = (own: PlanUsageView | null, ownSpend: OwnSpend | undefined) => Promise<AccountUsageView>;

/** The machine's UsageBar reading, carried on every project's usage route. */
export type UsageBarRead = { usage(): Promise<UsageBarView>; cost(): Promise<MachineSpendView> };

export interface UsageGroupDeps {
  usage: UsageRead;
  account?: AccountRead;
  usagebar?: UsageBarRead;
}

type UsageRows = Pick<RouteWorld<LocalContext>, "GET /api/usage">;

export function usageGroup(deps: UsageGroupDeps | undefined): UsageRows {
  if (deps === undefined) return { "GET /api/usage": NOT_SERVED };
  const { usage, account, usagebar } = deps;
  return {
    "GET /api/usage": async ({ search }) => {
      const ask = parseUsageAsk(search);
      const report = await usage();
      // One loop's usage draws neither the plan nor the machine: not read for it.
      if (ask !== null && isPartAsk(ask)) return { body: usageAnswer(report, ask) satisfies ProjectUsageReport };
      // The account and UsageBar reads degrade on their own: none throws,
      // and neither UsageBar read waits on a slow CLI, so the project's
      // spend is never held back by another project or by UsageBar.
      const [accountView, usagebarView, machineView] = await Promise.all([
        account === undefined ? undefined : account(report.plan ?? null, report),
        usagebar?.usage(),
        usagebar?.cost(),
      ]);
      return {
        body: usageAnswer(
          {
            ...report,
            ...(accountView === undefined ? {} : { account: accountView }),
            ...(usagebarView === undefined ? {} : { usagebar: usagebarView }),
            ...(machineView === undefined ? {} : { machineSpend: machineView }),
          },
          ask,
        ) satisfies ProjectUsageReport,
      };
    },
  };
}
