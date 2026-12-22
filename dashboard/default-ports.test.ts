// @vitest-environment node
/**
 * Every local server's default port is its own, so any two run side by side:
 * the lineup editor once shared the design preview's 8792 (#625).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { DEFAULT_PORT as LINEUP_PORT } from "../lineup/config";
import { DEFAULT_PORT as DASHBOARD_PORT } from "./config";
import { DEFAULT_DEMO_PORT } from "./demo/serve";
import { DEFAULT_DEV_PORT } from "./dev";

/** Read from source: importing a preview starts its server. */
function portInSource(file: string, variable: string): number {
  const match = new RegExp(`process\\.env\\.${variable} \\?\\? (\\d+)\\)`).exec(readFileSync(join(__dirname, file), "utf8"));
  if (match === null) throw new Error(`${file} no longer spells its default port as \`process.env.${variable} ?? <port>\``);
  return Number(match[1]);
}

it("gives every local server a default port of its own", () => {
  const ports = {
    "dashboard/config.ts": DASHBOARD_PORT,
    "dashboard/preview.ts": portInSource("preview.ts", "RALPH_PREVIEW_PORT"),
    "dashboard/remote/preview.ts": portInSource("remote/preview.ts", "RALPH_REMOTE_PREVIEW_PORT"),
    "dashboard/dev.ts": DEFAULT_DEV_PORT,
    "dashboard/demo/serve.ts": DEFAULT_DEMO_PORT,
    "lineup/config.ts": LINEUP_PORT,
  };
  const shared = Object.entries(ports).filter(([file, port]) =>
    Object.entries(ports).some(([other, taken]) => other !== file && taken === port),
  );
  expect(shared).toEqual([]);
});
