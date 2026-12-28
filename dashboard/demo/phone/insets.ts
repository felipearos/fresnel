/**
 * A phone with a notch and a home bar, for the tests of what every page shares.
 */
import type { Page } from "playwright-core";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { type Insets } from "../phone-audit";
import { panelsStill } from "./suite";

/** An iPhone with a notch, upright and on its side. */
export const UPRIGHT: Insets = { top: 47, right: 0, bottom: 34, left: 0 };
export const SIDEWAYS: Insets = { top: 0, right: 47, bottom: 21, left: 47 };
export const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Has the browser report `insets` as `env(safe-area-inset-*)`, and waits until the header has made room for them. */
export async function withInsets(page: Page, insets: Insets): Promise<void> {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets });
  await devtools.detach();
  // Also what proves the simulation took: without it every check below would pass on nothing.
  await page.waitForFunction(
    ({ top, right }) => {
      const px = (selector: string, side: "paddingTop" | "paddingRight"): number =>
        parseFloat(getComputedStyle(document.querySelector(selector)!)[side]);
      return px("[data-frame-header]", "paddingTop") === top && px('[data-slot="sidebar-inset"]', "paddingRight") === right;
    },
    insets,
    { timeout: RENDER_TIMEOUT_MS },
  );
  await panelsStill(page);
}
