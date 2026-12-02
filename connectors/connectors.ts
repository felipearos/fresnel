#!/usr/bin/env bun
/**
 * The project's Connectors, Slot by Slot (#159): which it has, whether each is
 * connected on this host, and as whom. Read-only — it writes nothing anywhere.
 *
 *   bun connectors/connectors.ts           a short table
 *   bun connectors/connectors.ts --json    the report (`connectors/status.ts`) as JSON
 *
 * Exit 0 whenever it produced a report, however many Connectors are not
 * connected; 2 on a usage error; 3 when no project root can be found.
 */
import { connectorStatuses, type ConnectorsReport } from "./status";
import { projectRoot } from "../loop/paths";

const USAGE = "usage: bun connectors/connectors.ts [--json]";

/** The report as a few aligned lines, one per Connector under its Slot. */
export function table(report: ConnectorsReport): string[] {
  const lines = [`Connectors for ${report.project || "(unknown project)"}`];
  for (const slot of report.slots) {
    lines.push("", slot.title);
    for (const connector of slot.connectors) {
      const as = connector.as === null ? "" : ` as ${connector.as}`;
      lines.push(`  ${connector.name.padEnd(20)} ${connector.state.padEnd(14)}${as}`.trimEnd());
      lines.push(`    ${connector.detail}`);
    }
  }
  if (report.problems.length > 0) lines.push("", "Problems", ...report.problems.map((problem) => `  ${problem}`));
  return lines;
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  if (argv.some((arg) => arg !== "--json")) {
    console.error(USAGE);
    return 2;
  }
  // Anchored like `preflight.ts`, so the relative paths the config names
  // resolve from the worktree root wherever this was invoked from.
  const root = projectRoot();
  process.chdir(root);
  const report = await connectorStatuses({ root });
  if (json) console.log(JSON.stringify(report, null, 2));
  else for (const line of table(report)) console.log(line);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    // Only the project root lookup can get here (the report never throws):
    // say why in one line rather than a stack, like `preflight.ts`.
    console.error(`connectors: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 3;
  }
}
