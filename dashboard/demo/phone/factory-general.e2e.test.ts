// @vitest-environment node
/**
 * The phone tests of the Factory's General settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `factory-general.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { HostSettingsRequest, HostSettingsView } from "../../contracts";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./factory-general.screen";
import { boxOf, browser, demo, lengthOf, open, phoneSuite, SCREENS, settled, stillPhone, stoodStill } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the time zone and the memory limit (#1050)", () => {
    const PATH = "/settings/general";
    const CUSTOM: Partial<HostSettingsView> = { timeZone: "America/Santiago", loopMemory: { high: "12G", swap: "4G" } };
    const body = (page: Page): Locator => page.locator("[data-page-body]");
    // By id: a wide page's group is named after its help button too.
    const zone = (page: Page): Locator => page.locator("#time-zone");
    const memory = (page: Page): Locator => page.locator("#loop-memory");
    const save = (scope: Locator): Locator => scope.getByRole("button", { name: /^Sav/ });
    /** How far the page can be scrolled. */
    const scrolls = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    const pick = async (page: Page, group: Locator, option: string): Promise<void> => {
      await group.getByRole("combobox").first().tap();
      await page.getByRole("option", { name: option }).tap();
      await page.getByRole("listbox").waitFor({ state: "detached" });
    };

    type Host = Window & { __view: HostSettingsView; __refuse: string | null; __unread: string | null; __sent: HostSettingsRequest[] };
    const sent = (page: Page) => page.evaluate(() => (window as unknown as Host).__sent);

    /** The demo refuses the save, since it would change a machine; this keeps the settings in the page, as the server merges them. */
    async function withHost(
      use: (page: Page) => Promise<void>,
      { stored = {}, unread = null, remote = false }: { stored?: Partial<HostSettingsView>; unread?: string | null; remote?: boolean } = {},
    ): Promise<void> {
      const context = await stillPhone();
      try {
        await context.addInitScript(
          (set) => {
            const at = window as unknown as Host;
            Object.assign(at, { __view: { version: 1, timeZone: null, loopMemory: null, ...set.stored }, __refuse: null, __unread: set.unread, __sent: [] });
            let inner = window.fetch;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (!pathname.endsWith("/api/host-settings")) return inner(input, init);
              if (init?.method === "POST") {
                const asked = JSON.parse(String(init.body)) as HostSettingsRequest;
                at.__sent.push(asked);
                if (at.__refuse !== null) return Response.json({ error: "Invalid", message: at.__refuse }, { status: 400 });
                at.__view = { ...at.__view, ...asked };
              } else if (at.__unread !== null) return Response.json({ error: "Unread", message: at.__unread }, { status: 500 });
              return Response.json(at.__view);
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
          },
          { stored, unread },
        );
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        if (remote) {
          await page.route(`**${PATH}`, async (route) => {
            const answer = await route.fetch();
            await route.fulfill({ response: answer, body: (await answer.text()).replace("<head>", '<head><meta name="ralph-remote" content="1">') });
          });
        }
        await open(page, PATH);
        // The demo's own bar takes room no phone loses.
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await use(page);
      } finally {
        await context.close();
      }
    }

    /** What the walk asks of the page as it opens, asked of it in the state it is in now. */
    async function fits(page: Page, state: string): Promise<void> {
      const problems: string[] = [];
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        if (screen === SCREENS[0]) problems.push(...(await lengthOf(page, `factory:${PATH}`)));
        for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${state} at ${screen.width}px: ${rule}: ${element} (${detail})`);
      }
      await page.setViewportSize(SCREENS[0]);
      await settled(page, SCREENS[0].width);
      expect(problems, problems.join("\n")).toEqual([]);
    }

    it("shows both values on one screen that does not scroll, with no Save", async () => {
      await withHost(async (page) => {
        await memory(page).getByText("Now set: 50% memory, 25% swap, for all loops together.").waitFor();
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          expect(await zone(page).getByRole("combobox").innerText()).toMatch(/^Automatic \(.+\)$/);
          expect(await zone(page).innerText()).toMatch(/Now: \d\d:\d\d · UTC\S+ in \S+/);
          expect(await memory(page).getByRole("combobox").innerText()).toBe("Default (50% memory, 25% swap)");
          expect(await save(body(page)).count()).toBe(0);
          expect(await scrolls(page), `scrolls at ${screen.width}px`).toBeLessThanOrEqual(0);
          for (const group of [zone(page), memory(page)]) {
            const select = await boxOf(group.getByRole("combobox"));
            expect(select.width).toBe(screen.width - 32);
            expect(select.height).toBe(44);
          }
        }
        const text = await body(page).innerText();
        for (const prose of ["The zone every time", "The memory all loops", "Past the limit", "A change applies"]) expect(text).not.toContain(prose);
        await memory(page).getByRole("button", { name: "About Loop memory" }).tap();
        await page.getByRole("tooltip").getByText("Past the limit, the loops slow down.").waitFor();
      });
    });

    it("saves one setting and leaves the other's unsaved change alone", async () => {
      await withHost(async (page) => {
        await pick(page, memory(page), "Custom");
        await memory(page).getByLabel("Memory", { exact: true }).fill("12G");
        await memory(page).getByText("A change applies when a loop next starts").waitFor();
        expect(await save(zone(page)).count(), "only the changed setting has a Save").toBe(0);

        await pick(page, zone(page), "A named zone");
        // Not the zone of a host these tests run on: its clock would then say nothing new.
        await zone(page).getByRole("combobox", { name: "Time zone", exact: true }).fill("Asia/Tokyo");
        await zone(page).getByText(/^After saving: \d\d:\d\d · UTC\S+ in Asia\/Tokyo$/).waitFor();
        const box = await boxOf(save(zone(page)));
        expect(box.width).toBe(SCREENS[0].width - 32);
        expect(box.height).toBe(44);
        await save(zone(page)).tap();
        await zone(page).getByRole("status").getByText("Saved", { exact: true }).waitFor();
        await zone(page).getByText(/^Now: .+ in Asia\/Tokyo$/).waitFor();
        expect(await save(zone(page)).count(), "gone once it is saved").toBe(0);
        expect(await zone(page).getByRole("status").innerText(), "its answer stays").toBe("Saved");

        expect(await memory(page).getByLabel("Memory", { exact: true }).inputValue()).toBe("12G");
        await memory(page).getByText("Now set: 50% memory, 25% swap, for all loops together.").waitFor();
        await save(memory(page)).tap();
        await memory(page).getByText("Now set: 12G memory, 25% swap, for all loops together.").waitFor();
        expect(await save(body(page)).count()).toBe(0);
        expect(await body(page).getByText("A change applies").count()).toBe(0);
        expect(await sent(page)).toEqual([{ timeZone: "Asia/Tokyo" }, { loopMemory: { high: "12G", swap: "25%" } }]);
      });
    });

    it("says what is wrong with a zone or a size above a disabled Save, and keeps what was typed when the host refuses it", async () => {
      await withHost(async (page) => {
        const wrong = async (group: Locator, problem: string): Promise<void> => {
          const line = await boxOf(group.getByText(problem));
          expect(line.y + line.height).toBeLessThanOrEqual((await boxOf(save(group))).y);
          expect(await save(group).isDisabled()).toBe(true);
        };
        await pick(page, zone(page), "A named zone");
        const field = zone(page).getByRole("combobox", { name: "Time zone", exact: true });
        await wrong(zone(page), "Name a zone to save it.");
        await field.fill("Mars/Olympus");
        await wrong(zone(page), "Not a time zone this browser knows: pick one from the list.");
        await pick(page, memory(page), "Custom");
        const [high, swap] = [memory(page).getByLabel("Memory", { exact: true }), memory(page).getByLabel("Swap", { exact: true })];
        await high.fill("5%");
        await swap.fill("lots");
        await wrong(memory(page), "Memory must be 10% to 100%");
        await wrong(memory(page), "Swap must be 0% to 100%");
        await fits(page, "both wrong");

        await field.fill("America/Santiago");
        await page.evaluate(() => void ((window as unknown as Host).__refuse = "the settings file is locked"));
        await save(zone(page)).tap();
        await zone(page).getByText("The settings file is locked").waitFor();
        expect(await field.inputValue()).toBe("America/Santiago");
        expect(await save(zone(page)).isEnabled(), "it can be sent again").toBe(true);
      });
    });

    it("fits one screen with a named zone and a custom limit open, the two sizes side by side", async () => {
      await withHost(
        async (page) => {
          const [high, swap] = [memory(page).getByLabel("Memory", { exact: true }), memory(page).getByLabel("Swap", { exact: true })];
          await high.waitFor();
          expect(await zone(page).getByRole("combobox", { name: "Time zone", exact: true }).inputValue()).toBe("America/Santiago");
          expect(await high.inputValue()).toBe("12G");
          const [left, right] = [await boxOf(high), await boxOf(swap)];
          expect(left.y).toBe(right.y);
          expect(left.width).toBe(right.width);
          expect(right.x).toBeGreaterThan(left.x + left.width);
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            expect(await scrolls(page), `scrolls at ${screen.width}px`).toBeLessThanOrEqual(0);
          }
          await fits(page, "both open");

          await high.fill("16G");
          await zone(page).getByRole("combobox", { name: "Time zone", exact: true }).fill("Europe/Madrid");
          await save(memory(page)).waitFor();
          await save(zone(page)).waitFor();
          await fits(page, "both changed");
        },
        { stored: CUSTOM },
      );
    });

    it("keeps an unsaved change when the phone is turned on its side, and back", async () => {
      await withHost(async (page) => {
        await pick(page, memory(page), "Custom");
        await memory(page).getByLabel("Memory", { exact: true }).fill("12G");
        await page.setViewportSize({ width: 844, height: 390 });
        await body(page).getByText("The memory all loops of this machine may use together.").waitFor();
        expect(await memory(page).getByLabel("Memory", { exact: true }).inputValue()).toBe("12G");
        await page.setViewportSize(SCREENS[0]);
        await body(page).getByText("The memory all loops of this machine may use together.").waitFor({ state: "detached" });
        expect(await memory(page).getByLabel("Memory", { exact: true }).inputValue()).toBe("12G");
      });
    });

    it("reads both values on the remote page, and says once where they are changed", async () => {
      await withHost(
        async (page) => {
          await zone(page).getByText("America/Santiago", { exact: true }).waitFor();
          await memory(page).getByText("Now set: 12G memory, 4G swap, for all loops together.").waitFor();
          expect(await body(page).getByText("These are changed on the machine's own dashboard.").count()).toBe(1);
          expect(await body(page).getByRole("combobox").count()).toBe(0);
          expect(await save(body(page)).count()).toBe(0);
          expect(await body(page).getByText("Local dashboard only").count()).toBe(0);
          await fits(page, "remote");
        },
        { stored: CUSTOM, remote: true },
      );
    });

    it("says on the remote page that this browser does not know the stored zone, whose clock it cannot show", async () => {
      await withHost(
        async (page) => {
          await zone(page).getByText("Mars/Olympus", { exact: true }).waitFor();
          await zone(page).getByText("This browser does not know that zone, so times are in its own.").waitFor();
        },
        { stored: { timeZone: "Mars/Olympus" }, remote: true },
      );
    });

    it("says once that the settings could not be read", async () => {
      await withHost(
        async (page) => {
          await body(page).getByText("the settings file is unreadable").waitFor();
          expect(await body(page).getByText("the settings file is unreadable").count()).toBe(1);
          expect(await body(page).getByRole("combobox").count()).toBe(0);
        },
        { unread: "the settings file is unreadable" },
      );
    });

    it("is the two cards on a desktop, each with its blurb and its Save", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${PATH}`, { timeout: RENDER_TIMEOUT_MS });
        await zone(page).getByRole("combobox").waitFor();
        await zone(page).getByText("The zone every time on the dashboard is shown in.").waitFor();
        await memory(page).getByText("Past the limit, the loops slow down. A change applies when a loop next starts; running loops share whatever limit was set last.").waitFor();
        for (const group of [zone(page), memory(page)]) {
          expect(await save(group).isDisabled()).toBe(true);
          const select = await boxOf(group.getByRole("combobox"));
          expect([select.width, select.height]).toEqual([288, 32]);
        }
      } finally {
        await context.close();
      }
    });
  });
});
