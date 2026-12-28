#!/usr/bin/env bun
/**
 * The daily check that `fixtures/loggd/.ralph` still matches the real
 * `.ralph/` on felipearos/loggd's `origin/main`.
 *
 *   bun fixtures/mirror-check.ts [run]            # compare, and report drift as a ticket
 *   bun fixtures/mirror-check.ts install-timer    # run it daily (systemd --user)
 *   bun fixtures/mirror-check.ts uninstall-timer
 *
 * It is not a test because a merge in loggd would then block every pull
 * request here. It only reports: drift opens one ticket, or updates the open
 * one, and never a pull request. Exit status: 0 compared (and reported), 1 a
 * side could not be read or the tracker failed, 64 usage.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { RALPH_HOME } from "../loop/paths";
import { loadProjectConfig } from "../loop/project-config";
import { projectIdFor } from "../loop/project-id";
import { createTracker, type Tracker } from "../tracker/index";
import { FIXTURE_DIR, MIRROR_REF, compareMirror, type MirrorComparison } from "./fixture-mirror";

/** One word of letters and digits, because a tracker's search index splits on anything else. */
export const MARKER = "fresnelMirrorDriftReport";
// Whole comments, so an issue that merely mentions the word is not taken for
// the ticket, and an update replaces the report without a person's notes.
const REPORT_START = `<!-- ${MARKER} -->`;
const REPORT_END = `<!-- /${MARKER} -->`;
/** A mirror sync goes to a person: `.ralph/prompt.md` keeps it from the loops. */
export const LABEL = "ready-for-human";
const TITLE = `fixtures: ${FIXTURE_DIR} no longer matches loggd's main`;
const TIMER_NAME = "ralph-mirror-check";

const USAGE = "usage: bun fixtures/mirror-check.ts [run|install-timer|uninstall-timer]";

type Drift = Pick<Extract<MirrorComparison, { kind: "read" }>, "changed" | "missing" | "extra">;

/**
 * The ticket's body, between its two markers. The ticket is public and an unchanged drift must read the
 * same every day, so no host path, no file content and no time goes in.
 */
export function driftReport(drift: Drift): string {
  const section = (title: string, files: readonly string[]): string[] =>
    files.length === 0 ? [] : ["", `**${title}**`, "", ...files.map((file) => `- \`${file}\``)];
  return [
    REPORT_START,
    `\`${FIXTURE_DIR}\`, the copy of loggd's \`.ralph/\` directory our tests read, no longer matches the one on loggd's \`main\`.`,
    "Until it is refreshed, those tests check the harness against a configuration loggd does not have.",
    ...section("Changed (the two copies differ)", drift.changed),
    ...section("Missing (only loggd has it)", drift.missing),
    ...section("Extra (only the mirror has it)", drift.extra),
    "",
    "To refresh the mirror, run this and open a pull request with the result:",
    "",
    "```sh",
    "bun fixtures/sync-fixtures.ts",
    "```",
    "",
    "It reads the loggd checkout at `~/loggd`; set `RALPH_MIRROR_SOURCE` to name one that is somewhere else.",
    "Suites that read the mirror may need a fix in the same pull request.",
    REPORT_END,
  ].join("\n");
}

/** `body` with its report replaced, and everything a person wrote around it kept. */
export function withReport(body: string, report: string): string {
  const start = body.indexOf(REPORT_START);
  const end = body.indexOf(REPORT_END, start);
  // The end was edited away: nothing says where the old report stops, so keep it all.
  if (end === -1) return `${report}\n\n${body.replace(REPORT_START, "").trimStart()}`;
  return body.slice(0, start) + report + body.slice(end + REPORT_END.length);
}

/** The open ticket this check keeps, or null. Throws when the tracker cannot say. */
async function openTicket(tracker: Tracker): Promise<{ number: number; body: string } | null> {
  for (const { number } of await tracker.findByBodyMarker(MARKER, { state: "open" })) {
    // GitHub's web editor saves CRLF, which must not read as another report.
    const body = (await tracker.issue(number)).body.replaceAll("\r\n", "\n");
    if (body.includes(REPORT_START)) return { number, body };
  }
  return null;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `label` if the tracker has it or could create it. The ticket is worth opening without it, so this never throws. */
async function usableLabels(tracker: Tracker, label: string): Promise<string[]> {
  let why = "the tracker could not create it";
  try {
    if (!(await tracker.ensureLabels([label])).missing.includes(label)) return [label];
  } catch (error) {
    why = message(error);
  }
  console.error(`mirror check: opening the ticket without the label ${label}: ${why}`);
  return [];
}

/** Say what the comparison found, and keep the one open ticket in step with it; the exit status. */
export async function reportComparison(compared: MirrorComparison, tracker: Tracker): Promise<number> {
  if (compared.kind === "unreadable") {
    console.error(`mirror check: could not read both sides: ${compared.reason} — this is not "no drift"`);
    return 1;
  }
  const { changed, missing, extra } = compared;
  const against = `${FIXTURE_DIR} on ${MIRROR_REF} against ${compared.source}`;
  if (changed.length + missing.length + extra.length === 0) {
    console.log(`mirror check: no drift; compared ${compared.files} file(s), ${against}`);
    return 0;
  }
  const found = `mirror check: drift (${changed.length} changed, ${missing.length} missing, ${extra.length} extra), ${against}`;
  const report = driftReport(compared);
  try {
    // A lookup that throws leaves through the catch: creating on "do not
    // know" is how a second ticket would be opened.
    const open = await openTicket(tracker);
    if (open === null) {
      const labels = await usableLabels(tracker, LABEL);
      const created = await tracker.create({ title: TITLE, body: report, labels, marker: MARKER });
      console.log(`${found}; opened ${tracker.ref(created.number)}`);
      return 0;
    }
    if (open.body.includes(report)) {
      console.log(`${found}; ${tracker.ref(open.number)} already says so`);
      return 0;
    }
    await tracker.editBody(open.number, withReport(open.body, report));
    console.log(`${found}; updated ${tracker.ref(open.number)}`);
    return 0;
  } catch (error) {
    console.error(`${found}, but the tracker failed: ${message(error)}`);
    return 1;
  }
}

/** This repository's own tracker, whichever directory or loop the check is started from. */
function fresnelTracker(): Tracker {
  return createTracker(loadProjectConfig(RALPH_HOME), { projectId: projectIdFor(RALPH_HOME).id });
}

export function timerUnits(bun: string, script: string, path: string): { service: string; timer: string } {
  return {
    service: `[Unit]
Description=Software Factory: compare the loggd fixture mirror with loggd
# Four tries. The window is just longer than they take (20 min apart, 10 min
# each at most): a longer one, opened by a catch-up run at night, would refuse
# the next morning's start.
StartLimitIntervalSec=150min
StartLimitBurst=4

[Service]
Type=oneshot
ExecStart=${bun} ${script} run
Restart=on-failure
RestartSec=20min
TimeoutStartSec=10min
Environment=PATH=${path.replaceAll("%", "%%")}
`,
    timer: `[Unit]
Description=Software Factory: check the loggd fixture mirror daily

[Timer]
OnCalendar=*-*-* 08:00:00
Persistent=true

[Install]
WantedBy=timers.target
`,
  };
}

const unitDir = (): string =>
  join(process.env.XDG_CONFIG_HOME?.trim() || join(process.env.HOME?.trim() || homedir(), ".config"), "systemd", "user");

function installTimer(): void {
  const dir = unitDir();
  mkdirSync(dir, { recursive: true });
  const units = timerUnits(process.execPath, join(RALPH_HOME, "fixtures", "mirror-check.ts"), process.env.PATH ?? "/usr/bin:/bin");
  writeFileSync(join(dir, `${TIMER_NAME}.service`), units.service);
  writeFileSync(join(dir, `${TIMER_NAME}.timer`), units.timer);
  for (const args of [["daemon-reload"], ["enable", "--now", `${TIMER_NAME}.timer`]]) {
    const result = spawnSync("systemctl", ["--user", ...args], { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed`);
  }
  console.log(`installed ${join(dir, `${TIMER_NAME}.timer`)}; the mirror is now checked daily`);
}

function uninstallTimer(): void {
  spawnSync("systemctl", ["--user", "disable", "--now", `${TIMER_NAME}.timer`], { stdio: "inherit" });
  for (const name of [`${TIMER_NAME}.service`, `${TIMER_NAME}.timer`]) {
    try {
      unlinkSync(join(unitDir(), name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
  console.log("removed the mirror check timer");
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command = "run", ...rest] = argv;
  if (rest.length > 0 || !["run", "install-timer", "uninstall-timer"].includes(command)) {
    console.error(USAGE);
    return 64;
  }
  try {
    if (command === "install-timer") installTimer();
    else if (command === "uninstall-timer") uninstallTimer();
    else return await reportComparison(compareMirror(RALPH_HOME), fresnelTracker());
    return 0;
  } catch (error) {
    console.error(`mirror check: ${message(error)}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
