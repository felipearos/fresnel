/**
 * The demo's plugin doctor: what `POST /api/doctor` answers a diagnosis with.
 * A project enables no plugin unless its config says so, and the simulated
 * projects say nothing, so their loops answer an empty diagnosis and the
 * panel stays out of the way. `kitchen-sink` enables three, between them a
 * check in every status, a plugin whose doctor did not answer, and a history
 * of every kind of entry. Only the diagnosis is answered: a repair would have
 * to change the world, and the demo refuses it like every other write here.
 *
 * Browser-safe: types and `./page-context` only.
 */
import type { DoctorView } from "../contracts";
import { SHOWCASE_ID, agoOf, type DemoPageContext } from "./page-context";

const MINUTE = 60_000;

/** The plugins `kitchen-sink`'s config enables: the snapshot names them, and the doctor diagnoses each. */
export const SHOWCASE_PLUGINS: readonly string[] = ["slack", "pagerduty", "webhook"];

/** `loop`'s diagnosis: nothing to say where no plugin is enabled. */
export function demoDoctor(context: DemoPageContext, loop: string): DoctorView {
  if (context.id !== SHOWCASE_ID) return { loop, plugins: [], steps: [], stopped: null, history: [], problem: null };
  const run = `run-${loop}-01`;
  return {
    loop,
    plugins: [
      {
        plugin: "slack",
        title: "Slack",
        problem: null,
        checks: [
          { id: "token", label: "A bot token is stored", status: "pass", detail: "SLACK_BOT_TOKEN is in the secrets manager.", repairs: [] },
          { id: "auth", label: "The token is accepted", status: "pass", detail: "Signed in as factory-bot in the example-org workspace.", repairs: [] },
          {
            id: "channel",
            label: "The alerts channel exists and the bot is in it",
            status: "fail",
            detail: "#factory-alerts is archived, so a message to it is refused.",
            repairs: [
              { id: "use-factory", label: "Post to #factory instead", default: true },
              { id: "unarchive", label: "Unarchive #factory-alerts", default: false },
              { id: "disable-plugin", label: "Turn the plugin off for this project", default: false },
            ],
          },
          { id: "thread", label: "A reply can be threaded under an alert", status: "skipped", detail: "Not checked: the channel check failed first.", repairs: [] },
        ],
      },
      {
        plugin: "pagerduty",
        title: "PagerDuty",
        problem: null,
        checks: [
          { id: "routing-key", label: "A routing key is stored", status: "pass", detail: "PAGERDUTY_ROUTING_KEY is in the secrets manager.", repairs: [] },
          // Failed, and nothing the doctor can do about it from here: no repair is offered.
          { id: "accepted", label: "The service accepts the key", status: "fail", detail: "The Events API answered 403: the key belongs to a service that was deleted.", repairs: [] },
        ],
      },
      // The plugin's own doctor did not answer: nothing is known about its checks.
      { plugin: "webhook", title: "Outgoing webhook", checks: [], problem: "the plugin's doctor timed out after 20s; the last diagnosis was 3 hours ago" },
    ],
    steps: [
      { check: "token", action: "re-read the token from the secrets manager", result: "repaired", why: "the token had been rotated" },
      { check: "channel", action: "Post to #factory instead", result: "failed", why: "the config could not be written: the worktree is mid-ticket" },
      { check: "accepted", action: null, result: "not-repairable", why: "a deleted service needs a person to make a new key" },
    ],
    stopped: "Fix all stopped at the channel check: its repair failed, and the checks after it depend on it.",
    history: [
      { at: agoOf(context, 600 * MINUTE), plugin: "slack", run, kind: "diagnosis", via: null, check: null, action: null, result: "1 of 4 checks failed", why: "the token was rejected" },
      { at: agoOf(context, 598 * MINUTE), plugin: "slack", run, kind: "repair", via: "operator", check: "token", action: "re-read the token from the secrets manager", result: "repaired", why: "the token had been rotated" },
      { at: agoOf(context, 180 * MINUTE), plugin: "webhook", run, kind: "diagnosis", via: null, check: null, action: null, result: "all checks passed", why: "the endpoint answered 200" },
      { at: agoOf(context, 31 * MINUTE), plugin: "slack", run, kind: "fix-all", via: "fix-all", check: null, action: null, result: "stopped", why: "the channel check's repair failed" },
      { at: agoOf(context, 31 * MINUTE), plugin: "slack", run: null, kind: "repair", via: "fix-all", check: "channel", action: "Post to #factory instead", result: "failed", why: "the config could not be written: the worktree is mid-ticket" },
      { at: agoOf(context, 30 * MINUTE), plugin: "pagerduty", run, kind: "diagnosis", via: null, check: null, action: null, result: "1 of 2 checks failed", why: "the Events API answered 403" },
    ],
    problem: null,
  };
}
