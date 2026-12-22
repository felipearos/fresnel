// @vitest-environment node
/**
 * A report whose Slack message was deleted after the batch was handed over
 * (#772): Slack then answers `thread_not_found` for its thread for ever. The
 * ticket stays as filed, that one reply is dropped and the journal says so, and
 * every report behind it is still filed and answered. Any other Slack failure
 * keeps the batch for the next poll, and a denial still stops the clerk.
 *
 * In-process through the gate, against the fake Slack and the fake Jira at the
 * HTTP seam.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { CLERK_DEFAULTS, type ClerkRules } from "../loop/project-config";
import { applyDecisions, followUpReply, groupedReply, RECEIVED_REPLY, type ApplyDeps, type Progress } from "./apply";
import { INTAKE_WORKFLOW, SITE, WORKSPACE, after, fakeJira, fakeSlack, type FakeFailure, type FakeJira, type FakeSlack, APP_LABELS } from "./fakes";
import { noCache, poll, type Denial, type PollDeps } from "./gate";
import { jiraClient } from "./jira";
import { intakePort } from "./live";
import type { Decision } from "./plan";
import { permalink } from "./reports";
import { slackClient, tsMs } from "./slack";
import { readClerkStore, type Batch } from "./store";

const CHANNEL = "C0TEAMCHAN1";
const RULES: ClerkRules = {
  ...CLERK_DEFAULTS,
  appLabels: APP_LABELS,
  mode: "live",
  channel: CHANNEL,
  canvas: "F0CHANCANV1",
  shadowCanvas: null,
  operator: null,
  jira: { site: SITE, project: "OA", intakeProject: "OAI" },
};
const T0 = "1760961600.000000";
const at = (minutes: number): number => tsMs(after(T0, minutes));
const linkOf = (ts: string): string => permalink(WORKSPACE, CHANNEL, ts);

/** Two reports by different people, too far apart to be one. */
const FIRST = after(T0, 1);
const SECOND = after(T0, 6);
const DELETED = "no thread reply: the message was deleted";

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

interface Rig {
  slack: FakeSlack;
  jira: FakeJira;
  plans: Map<string, unknown>;
  journal: { batch: string; entry: string }[];
  stops: Denial[];
  deps: (minutes: number) => PollDeps;
  store: () => ReturnType<typeof readClerkStore>["store"];
}

async function rig(): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "ralph-clerk-gone-"));
  dirs.push(dir);
  const storePath = join(dir, "clara.json");
  const slack = fakeSlack(CHANNEL, { users: { U0ANA: "Ana Pérez", U0BETO: "Beto" } });
  const jira = fakeJira("OA", { projects: ["OAI"], workflows: { OAI: INTAKE_WORKFLOW } });
  jira.add({ key: "OAI-12", summary: "No se puede exportar el reporte de checklists", labels: ["slack-intake", "acme-backoffice"], status: "Confirmado", statusCategory: "indeterminate", created: new Date(at(0) - 86_400_000).toISOString() });
  const plans = new Map<string, unknown>();
  const journal: Rig["journal"] = [];
  const stops: Denial[] = [];
  const deps = (minutes: number): PollDeps => ({
    rules: RULES,
    now: () => at(minutes),
    slack: slackClient("xoxb-fake", slack.fetch, CHANNEL),
    jira: jiraClient(SITE, { email: "clerk@example.com", token: "fake" }, jira.fetch),
    storePath,
    intervalSeconds: 300,
    readPlan: (batch) => plans.get(batch) ?? "no plan",
    journal: (batch, entry) => journal.push({ batch, entry }),
    notify: () => {},
    alert: () => {},
    secret: "test-secret",
    stop: (denial) => {
      stops.push(denial);
      return true;
    },
  });
  await poll({ ...deps(0), now: () => tsMs(T0) }, noCache());
  return { slack, jira, plans, journal, stops, deps, store: () => readClerkStore(storePath, CHANNEL).store };
}

function postTwo(r: Rig): void {
  r.slack.post({ ts: FIRST, user: "U0ANA", text: "No puedo exportar el reporte de tareas" });
  r.slack.post({ ts: SECOND, user: "U0BETO", text: "El calendario no carga" });
}

/** Hand the channel's settled reports over. */
async function handOver(r: Rig, minutes: number): Promise<Batch> {
  expect((await poll(r.deps(minutes), noCache())).verdict.work).toBe(true);
  return r.store().batch!;
}

/** The plan the session would have written, with `extra` for the reports it names. */
function plan(r: Rig, batch: Batch, extra: Record<string, Record<string, unknown>> = {}): void {
  const entries = batch.reports.map((report) => ({
    report: report.id,
    verdict: "issue",
    type: "Error",
    app: "Backoffice",
    priority: "Medium",
    assignee: "agent",
    difficulty: "medium",
    story_points: 3,
    duplicate_of: null,
    summary_es: `Falla reportada: ${report.messages[0]!.text}`,
    description_es: "Falla al usarlo.",
    ...extra[report.id],
  }));
  r.plans.set(batch.id, { batch: batch.id, entries });
}

/** The thread and text of every reply the clerk tried to post, in order. */
const posts = (r: Rig) => r.slack.calls.filter((call) => call.method === "chat.postMessage").map((call) => [call.params.thread_ts, call.params.text]);

/** How many times the thread of `ts` was asked for. */
const reads = (r: Rig, ts: string): number => r.slack.calls.filter((call) => call.method === "conversations.replies" && call.params.ts === ts).length;

/** The tickets the clerk filed for the report at `ts`. */
const filedFor = (r: Rig, ts: string) => r.jira.issues.filter((issue) => (issue.description ?? "").includes(linkOf(ts)));

/** The line of the report at `ts` in the journal's only entry. */
function journalLine(r: Rig, ts: string): string {
  expect(r.journal).toHaveLength(1);
  const lines = r.journal[0]!.entry.split("\n").filter((line) => line.startsWith(`- ${linkOf(ts)} `));
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

describe("a report deleted after the hand-over", () => {
  it("is still filed, and the report behind it is filed and answered by the same poll", async () => {
    const r = await rig();
    postTwo(r);
    const batch = await handOver(r, 20);
    expect(batch.reports.map((report) => report.id)).toEqual([FIRST, SECOND]);
    r.slack.remove(FIRST);
    plan(r, batch);
    const polled = await poll(r.deps(21), noCache());

    expect(filedFor(r, FIRST)).toHaveLength(1);
    expect(filedFor(r, SECOND)).toHaveLength(1);
    expect(posts(r)).toEqual([[SECOND, RECEIVED_REPLY]]);
    expect(r.store().batch).toBeNull();
    expect(r.store().failures ?? 0).toBe(0);
    expect(polled.verdict.waitSeconds).toBeUndefined();
    expect(r.stops).toEqual([]);
    expect(journalLine(r, FIRST)).toContain(DELETED);
    expect(journalLine(r, SECOND)).toContain(", thread reply");
    expect(journalLine(r, SECOND)).not.toContain(DELETED);
  });

  it("does not hold back a report posted after the hand-over", async () => {
    const r = await rig();
    postTwo(r);
    const batch = await handOver(r, 20);
    r.slack.remove(FIRST);
    const later = after(T0, 21);
    r.slack.post({ ts: later, user: "U0ANA", text: "Tampoco abre el inventario" });
    plan(r, batch);

    // One poll applies the first batch and hands the later report over.
    const next = await handOver(r, 35);
    expect(next.reports.map((report) => report.id)).toEqual([later]);
    plan(r, next);
    await poll(r.deps(36), noCache());
    expect(filedFor(r, later)).toHaveLength(1);
    expect(posts(r)).toEqual([
      [SECOND, RECEIVED_REPLY],
      [later, RECEIVED_REPLY],
    ]);
    expect(r.store().batch).toBeNull();
  });

  it("that duplicates an open ticket is still a comment there, and the report behind it is answered", async () => {
    const r = await rig();
    postTwo(r);
    const batch = await handOver(r, 20);
    r.slack.remove(FIRST);
    plan(r, batch, { [FIRST]: { duplicate_of: "OAI-12", duplicate_confidence: "sure" } });
    await poll(r.deps(21), noCache());

    const comments = r.jira.issues.find((issue) => issue.key === "OAI-12")!.comments ?? [];
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(linkOf(FIRST));
    expect(filedFor(r, FIRST)).toEqual([]);
    expect(filedFor(r, SECOND)).toHaveLength(1);
    expect(posts(r)).toEqual([[SECOND, RECEIVED_REPLY]]);
    expect(r.store().batch).toBeNull();
    expect(r.store().processed[FIRST]).toMatchObject({ state: "commented", key: "OAI-12" });
    expect(journalLine(r, FIRST)).toContain(`duplicate of OAI-12: comment, ${DELETED}`);
  });

  it("is still said to be deleted by the rerun after a kill between the dropped reply and the report being done", async () => {
    const r = await rig();
    r.slack.post({ ts: FIRST, user: "U0ANA", text: "No puedo exportar el reporte de tareas" });
    const { reports } = await handOver(r, 20);
    r.slack.remove(FIRST);
    const decision: Decision = {
      report: FIRST,
      verdict: "issue",
      type: "Error",
      app: "Backoffice",
      priority: "Medium",
      assignee: "agent",
      difficulty: "medium",
      storyPoints: 3,
      summary: "No se puede exportar",
      description: "Falla al exportar.",
      duplicate: null,
      unverifiedDuplicate: null,
    };
    const saved: Record<string, Progress> = {};
    let killed = false;
    const { slack, jira } = r.deps(21);
    const deps: ApplyDeps = {
      rules: RULES,
      port: intakePort(jira!, slack!, RULES),
      now: () => at(21),
      progress: (id) => saved[id] ?? {},
      // Copied, as the store on disk would hold it.
      saveProgress: async (id, progress) => {
        saved[id] = structuredClone(progress);
      },
      done: async () => {
        if (killed) return;
        killed = true;
        throw new Error("killed");
      },
    };
    await expect(applyDecisions([decision], reports, deps)).rejects.toThrow("killed");
    expect(reads(r, FIRST)).toBe(1);

    const [again] = await applyDecisions([decision], reports, deps);
    expect(again!.line).toContain(DELETED);
    expect(again!.writes).toEqual([]);
    expect(reads(r, FIRST)).toBe(1);
    expect(filedFor(r, FIRST)).toHaveLength(1);
    expect(posts(r)).toEqual([]);
  });
});

describe("a follow-up message deleted after the hand-over", () => {
  it("has its grouping reply dropped with a note, and not tried again", async () => {
    const r = await rig();
    const roots = [after(T0, 1), after(T0, 2), after(T0, 3)];
    for (const [index, ts] of roots.entries()) r.slack.post({ ts, user: "U0ANA", text: `No puedo exportar, parte ${index + 1}` });
    const batch = await handOver(r, 20);
    expect(batch.reports.map((report) => report.roots)).toEqual([roots]);
    r.slack.remove(roots[1]!);
    plan(r, batch);
    const polled = await poll(r.deps(21), noCache());

    const expected = [
      [roots[0], groupedReply(RECEIVED_REPLY, batch.reports[0]!)],
      [roots[2], followUpReply(linkOf(roots[0]!))],
    ];
    expect(posts(r)).toEqual(expected);
    const dropped = (notes: string[] | undefined) => (notes ?? []).filter((note) => note.includes(`follow-up message ${roots[1]}`));
    expect(dropped(polled.verdict.notes)).toEqual([`${linkOf(roots[0]!)}: follow-up message ${roots[1]} was deleted, so its grouping reply is dropped`]);
    expect(r.store().batch).toBeNull();
    expect(r.store().processed[roots[0]!]!.pendingFollowUps).toBeUndefined();
    expect(reads(r, roots[1]!)).toBe(1);

    const next = await poll(r.deps(30), noCache());
    expect(dropped(next.verdict.notes)).toEqual([]);
    expect(reads(r, roots[1]!)).toBe(1);
    expect(posts(r)).toEqual(expected);
  });
});

describe("any other failure to answer in a report's thread", () => {
  // Both of a reply's calls: the read of its thread, and the post.
  it.each<[string, string, FakeFailure]>([
    ["a timeout", "conversations.replies", { network: "The operation timed out" }],
    ["a 503", "conversations.replies", { status: 503 }],
    ["a timeout", "chat.postMessage", { network: "The operation timed out" }],
    ["a 503", "chat.postMessage", { status: 503 }],
  ])("%s on %s keeps the batch, and the next poll replies and files nothing twice", async (_, method, failure) => {
    const r = await rig();
    postTwo(r);
    const batch = await handOver(r, 20);
    plan(r, batch);
    r.slack.fail(method, failure);
    const failed = await poll(r.deps(21), noCache());
    expect(failed.verdict).toMatchObject({ work: false, waitSeconds: expect.any(Number) });
    expect(r.store().batch?.id).toBe(batch.id);
    expect(r.store().failures).toBe(1);
    expect(filedFor(r, FIRST)).toHaveLength(1);
    // The refused post is one the clerk tried, so the fake counts it.
    const tried = method === "chat.postMessage" ? [[FIRST, RECEIVED_REPLY]] : [];
    expect(posts(r)).toEqual(tried);
    expect(r.journal).toEqual([]);

    await poll(r.deps(26), failed.cached);
    expect(filedFor(r, FIRST)).toHaveLength(1);
    expect(filedFor(r, SECOND)).toHaveLength(1);
    expect(posts(r)).toEqual([...tried, [FIRST, RECEIVED_REPLY], [SECOND, RECEIVED_REPLY]]);
    expect(r.store().batch).toBeNull();
    expect(r.store().failures ?? 0).toBe(0);
    expect(journalLine(r, FIRST)).not.toContain(DELETED);
  });

  it("a denial stops the clerk and keeps the batch", async () => {
    const r = await rig();
    postTwo(r);
    const batch = await handOver(r, 20);
    plan(r, batch);
    r.slack.fail("conversations.replies", { error: "not_in_channel" });
    const polled = await poll(r.deps(21), noCache());
    expect(polled.verdict.stop).toMatchObject({ queued: true });
    expect(r.stops.map((denial) => denial.code)).toEqual(["not_in_channel"]);
    expect(r.store().batch?.id).toBe(batch.id);
    expect(r.store().processed[FIRST]).toBeUndefined();
    expect(posts(r)).toEqual([]);
    expect(r.journal).toEqual([]);
  });
});
