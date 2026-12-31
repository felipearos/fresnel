// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { HostSettingsView, LoopMemory } from "../contracts";
import { DEFAULT_LOOP_MEMORY } from "../loop-memory";
import type { CommandError, Result } from "./command-model";
import { createFormDraftSession } from "./form-draft-session";
import {
  loopMemoryChangedCount,
  loopMemoryFieldProblems,
  loopMemoryFields,
  loopMemoryFormFromView,
  loopMemoryFormProblems,
  loopMemoryNow,
  type LoopMemoryForm,
} from "./loop-memory-model";

const view = (loopMemory: LoopMemory | null): HostSettingsView => ({ version: 1, timeZone: "America/Santiago", loopMemory, ticketApps: true });
/** What a host from before the setting answers. */
const olderView = { version: 1, timeZone: null } as unknown as HostSettingsView;

const form = (mode: LoopMemoryForm["mode"], high: string = DEFAULT_LOOP_MEMORY.high, swap: string = DEFAULT_LOOP_MEMORY.swap): LoopMemoryForm => ({ mode, high, swap });

const MEMORY_PROBLEM = "Memory must be 10% to 100%, or at least 4G, in whole numbers.";
const SWAP_PROBLEM = "Swap must be 0% to 100%, or 0G or more, in whole numbers.";

describe("loopMemoryFormFromView", () => {
  it("seeds the mode, with the default sizes behind Default and Off", () => {
    expect(loopMemoryFormFromView(view(null))).toEqual(form("default"));
    expect(loopMemoryFormFromView(view("off"))).toEqual(form("off"));
    expect(loopMemoryFormFromView(view({ high: "12G", swap: "0%" }))).toEqual(form("custom", "12G", "0%"));
  });

  it("reads a view without the field as Default", () => {
    expect(loopMemoryFormFromView(olderView)).toEqual(form("default"));
  });

  it("makes Custom valid as soon as it is chosen", () => {
    for (const stored of [null, "off"] as const) {
      expect(loopMemoryFormProblems({ ...loopMemoryFormFromView(view(stored)), mode: "custom" })).toEqual([]);
    }
  });
});

describe("loopMemoryNow", () => {
  const now = (stored: LoopMemory | null): string => loopMemoryNow(loopMemoryFormFromView(view(stored)));

  it("names the sizes the default stands for", () => {
    expect(now(null)).toBe("Now set: 50% memory, 25% swap, for all loops together.");
  });

  it("says there is no limit when it is off, whatever sizes the form holds", () => {
    expect(now("off")).toBe("Now set: no limit.");
  });

  it("names a custom limit's own sizes", () => {
    expect(now({ high: "12G", swap: "0%" })).toBe("Now set: 12G memory, 0% swap, for all loops together.");
    expect(now({ high: "80%", swap: "4G" })).toBe("Now set: 80% memory, 4G swap, for all loops together.");
  });
});

describe("loopMemoryChangedCount", () => {
  it("counts no change for text left under Default or Off, or for spaces around a size", () => {
    expect(loopMemoryChangedCount(form("default", "junk", ""), form("default"))).toBe(0);
    expect(loopMemoryChangedCount(form("off", "junk", ""), form("off"))).toBe(0);
    expect(loopMemoryChangedCount(form("custom", " 12G ", "4G "), form("custom", "12G", "4G"))).toBe(0);
  });

  it("counts one change between two modes, or two custom limits", () => {
    expect(loopMemoryChangedCount(form("default"), form("off"))).toBe(1);
    expect(loopMemoryChangedCount(form("off"), form("custom"))).toBe(1);
    // The default sizes named as Custom stay put if the default ever changes, so it is a change.
    expect(loopMemoryChangedCount(form("default"), form("custom"))).toBe(1);
    expect(loopMemoryChangedCount(form("custom", "12G"), form("custom", "16G"))).toBe(1);
    expect(loopMemoryChangedCount(form("custom", "12G", "4G"), form("custom", "12G", "8G"))).toBe(1);
  });
});

describe("the form's problems", () => {
  it("names each bad size on its own field", () => {
    expect(loopMemoryFieldProblems(form("custom", "5%", "10%"))).toEqual({ high: MEMORY_PROBLEM, swap: null });
    expect(loopMemoryFieldProblems(form("custom", "50%", ""))).toEqual({ high: null, swap: SWAP_PROBLEM });
    expect(loopMemoryFormProblems(form("custom", "12", "x"))).toEqual([MEMORY_PROBLEM, SWAP_PROBLEM]);
  });

  it("accepts trimmed sizes, and any text left under Default or Off", () => {
    expect(loopMemoryFormProblems(form("custom", " 12G ", " 0G "))).toEqual([]);
    expect(loopMemoryFormProblems(form("default", "junk", ""))).toEqual([]);
    expect(loopMemoryFormProblems(form("off", "junk", ""))).toEqual([]);
  });
});

describe("loopMemoryFields", () => {
  it("sends its own field alone, trimmed", () => {
    expect(loopMemoryFields.body(form("default", "junk"))).toEqual({ loopMemory: null });
    expect(loopMemoryFields.body(form("off", "junk"))).toEqual({ loopMemory: "off" });
    const body = loopMemoryFields.body(form("custom", " 12G", "10% "));
    expect(body).toEqual({ loopMemory: { high: "12G", swap: "10%" } });
    expect(body).not.toHaveProperty("timeZone");
  });

  it("builds no body for a form with a problem, and says why it was not saved", () => {
    expect(loopMemoryFields.body(form("custom", "3G", "x"))).toBeNull();
    expect(loopMemoryFields.notSaved(form("custom", "3G", "x"))).toEqual({ tone: "bad", text: `Not saved: ${MEMORY_PROBLEM} ${SWAP_PROBLEM}` });
  });

  it("reads an answer only when it carries a limit, Off or the default", () => {
    for (const stored of [null, "off", { high: "12G", swap: "0%" }] as const) {
      expect(loopMemoryFields.answer(view(stored))).toEqual(view(stored));
    }
    for (const unreadable of [null, undefined, "", {}, olderView, { loopMemory: "on" }, { loopMemory: { high: "12G" } }, { loopMemory: { high: "1%", swap: "0%" } }]) {
      expect(loopMemoryFields.answer(unreadable)).toBeNull();
    }
  });

  it("settles a read answer as a landed save", () => {
    expect(loopMemoryFields.settle(view("off"))).toEqual({ landed: true, notice: { tone: "neutral", text: "Saved" } });
  });

  it("refuses an older host's answer through the session, and keeps the edit", async () => {
    const answered: Result<unknown, CommandError> = { ok: true, value: olderView };
    const session = createFormDraftSession(loopMemoryFields, { send: () => Promise.resolve(answered), refresh: () => {}, now: () => 0 });
    session.read(olderView);
    session.edit(form("off"));
    expect(await session.save()).toBe(false);
    expect(session.snapshot()).toMatchObject({ draft: form("off"), dirty: 1, awaitingRead: false, outcome: { kind: "refused" } });
  });
});
