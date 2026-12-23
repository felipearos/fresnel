/**
 * The demo's push devices (#871): a phone whose last send arrived, a desktop
 * whose last send failed, a phone nothing was sent to yet and one entry no send
 * can use, so the list has each kind of row. Fixed facts laid out beside the
 * demo's clock, with the visitor's renames, choices and removes (`DemoEdit`)
 * replayed over them at each read.
 *
 * Registering is refused: it would subscribe the visitor's own browser for a
 * machine that does not exist. A test answers what a send would say and is
 * recorded nowhere, so the last sends stay as they are told here.
 *
 * Browser-safe: it imports the body parser, the alert kinds, the clock's stamp,
 * the edit log's cap and the world's project ids, and only types besides.
 */
import { parsePushDevice, readBody } from "../command-requests";
import type { PushChoices, PushDeviceResult, PushDeviceView, PushOutcomeView, PushView } from "../contracts";
import { DEFAULT_PUSH_CHOICES, PUSH_KINDS, patchPushChoices, pushPatchProblem } from "../push-kinds";
import type { RouteRefusal } from "../route-table";
import { DEMO_MAX_EDITS, EDITS_FULL } from "./controls";
import type { DemoHandlers, DemoLog } from "./decisions";
import { HOUR, MINUTE, stamperOf } from "./sim";
import { DEMO_PROJECT_IDS, projectIdsOf } from "./world";

const DAY = 24 * HOUR;
const ORIGIN = "https://dashboard.example.test";
/** Shaped like a real public key, and no key pair's: nothing can subscribe with it. */
const PUBLIC_KEY = `B${"A".repeat(86)}`;

/** The desktop's choices: a default kind off, another on, and one project, so the page has a device that is not on the defaults. */
const CHOSEN: PushChoices = { kinds: { "ci-incident": false, "pr-merged": true }, projects: [DEMO_PROJECT_IDS[0]!] };

/** The new phone's: the one project it was set to is not on the host any more. */
const STRANDED: PushChoices = { kinds: {}, projects: [] };

/** The seeded devices, oldest first; `why` is why the last send failed, and why a test fails again. */
const DEVICES = [
  { id: "3f9a1c27d4e80b56", name: "Pixel phone", addedAgo: 12 * DAY, sentAgo: 25 * MINUTE, why: null, choices: DEFAULT_PUSH_CHOICES },
  { id: "b8027e6d15fc394a", name: "Work desktop", addedAgo: 5 * DAY, sentAgo: 25 * MINUTE, why: "the push service did not answer within 8 s", choices: CHOSEN },
  { id: "c2a95d0e7b1f4386", name: "iPhone", addedAgo: 10 * MINUTE, sentAgo: null, why: null, choices: STRANDED },
] as const;

const MALFORMED = [{ id: "70c4d2e9a61b385f", why: "its file is not valid JSON" }] as const;

const REGISTER_REFUSED =
  "It would ask this browser for permission to notify you and send its push address to a machine, and the demo has no machine behind it.";

/** The devices as the visitor's edits leave them. An edit of a device already removed changes nothing. */
function pushView(log: DemoLog, nowMs: number): PushView {
  const ago = (ms: number): string => new Date(nowMs - ms).toISOString();
  const stamp = stamperOf(log.simAt(nowMs), nowMs);
  let devices: PushDeviceView[] = DEVICES.map(({ id, name, addedAgo, sentAgo, why, choices }) => ({
    id,
    name,
    origin: ORIGIN,
    addedAt: ago(addedAgo),
    updatedAt: ago(addedAgo),
    last: sentAgo === null ? null : { at: ago(sentAgo), ok: why === null, why },
    choices,
  }));
  let malformed: PushView["malformed"] = MALFORMED.map((entry) => ({ ...entry }));
  for (const edit of log.edits()) {
    if (edit.kind === "push-rename") {
      devices = devices.map((device) => (device.id === edit.device ? { ...device, name: edit.name, updatedAt: stamp(edit.at) } : device));
    } else if (edit.kind === "push-choose") {
      devices = devices.map((device) => (device.id === edit.device ? { ...device, choices: patchPushChoices(device.choices, edit), updatedAt: stamp(edit.at) } : device));
    } else if (edit.kind === "push-remove") {
      devices = devices.filter(({ id }) => id !== edit.device);
      malformed = malformed.filter(({ id }) => id !== edit.device);
    }
  }
  return {
    publicKey: PUBLIC_KEY,
    keyProblem: null,
    // As the host: the alerts go off with the last device, a malformed one counted.
    alerts: { on: devices.length + malformed.length > 0, why: null },
    kinds: [...PUSH_KINDS],
    projects: projectIdsOf(log.worldAt(log.simAt(nowMs))),
    devices,
    malformed,
  };
}

const refused = (message: string): RouteRefusal => ({ status: 409, error: "PushRefused", message });
const logFull = (): RouteRefusal => ({ status: 409, error: "DemoLogFull", message: EDITS_FULL });

export const DEMO_PUSH = {
  "GET /api/push": ({ context }) => ({ body: pushView(context.log, context.nowMs) }),
  "POST /api/push/devices": async ({ context }): Promise<{ body: PushDeviceResult } | RouteRefusal> => {
    const { log, nowMs } = context;
    const asked = parsePushDevice(await readBody(context.request));
    // The rest of the row is answered, so its one refused action says what a refused row does.
    if (asked.action === "register") return { status: 501, error: "NotInDemo", message: REGISTER_REFUSED };
    log.reload(nowMs);
    const { devices, malformed, alerts, projects } = pushView(log, nowMs);
    switch (asked.action) {
      case "rename": {
        const { device } = asked;
        const broken = malformed.find(({ id }) => id === device);
        if (broken !== undefined) return refused(`device ${device} cannot be renamed: ${broken.why}`);
        if (!devices.some(({ id }) => id === device)) return refused(`there is no device ${device}`);
        if (log.edits().length >= DEMO_MAX_EDITS) return logFull();
        log.appendEdit({ kind: "push-rename", at: log.editAt(nowMs), device, name: asked.name.trim() });
        return { body: { action: "rename", device } };
      }
      case "choose": {
        const { device, kinds, projects: chosen } = asked;
        const problem = pushPatchProblem(asked, projects ?? []);
        if (problem !== null) return refused(problem);
        const broken = malformed.find(({ id }) => id === device);
        if (broken !== undefined) return refused(`device ${device} cannot be changed: ${broken.why}`);
        const known = devices.find(({ id }) => id === device);
        if (known === undefined) return refused(`there is no device ${device}`);
        if (log.edits().length >= DEMO_MAX_EDITS) return logFull();
        log.appendEdit({ kind: "push-choose", at: log.editAt(nowMs), device, kinds, projects: chosen });
        return { body: { action: "choose", device, choices: patchPushChoices(known.choices, asked) } };
      }
      case "remove": {
        const { device } = asked;
        if (![...devices, ...malformed].some(({ id }) => id === device)) return { body: { action: "remove", device, removed: false, alerts } };
        if (log.edits().length >= DEMO_MAX_EDITS) return logFull();
        log.appendEdit({ kind: "push-remove", at: log.editAt(nowMs), device });
        return { body: { action: "remove", device, removed: true, alerts: pushView(log, nowMs).alerts } };
      }
      case "test": {
        const sent = devices.map(({ id, name, last }): PushOutcomeView => {
          const why = last?.why ?? null;
          return { id, name, outcome: why === null ? "delivered" : "failed", why };
        });
        return { body: { action: "test", sent, skipped: malformed } };
      }
    }
  },
} satisfies DemoHandlers;
