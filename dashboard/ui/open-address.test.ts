/** The page's side of a tapped alert (#872): what it answers the service worker. What counts as unsaved text needs a browser: `push-alerts.e2e.test.ts`. */
import { describe, expect, it, vi } from "vitest";

import { answerWorker } from "./open-address";

const ORIGIN = "https://dashboard.example.test";

function page(unsaved = false) {
  const go = vi.fn<(address: string) => void>();
  const reply = vi.fn<(answer: unknown) => void>();
  const hear = (data: unknown): void =>
    answerWorker({ data, ports: [{ postMessage: reply } as unknown as MessagePort] }, { origin: ORIGIN, hasUnsavedText: () => unsaved, go });
  return { go, reply, hear };
}

describe("a message of the service worker", () => {
  it("is told whether the window can be moved", () => {
    const clean = page();
    clean.hear({ type: "can-move" });
    expect(clean.reply.mock.calls).toEqual([[true]]);
    const drafting = page(true);
    drafting.hear({ type: "can-move" });
    expect(drafting.reply.mock.calls).toEqual([[false]]);
  });

  it("moves the page to an address of this dashboard, query included, and to no other", () => {
    const { go, hear } = page();
    hear({ type: "open", href: `${ORIGIN}/p/acme/loops/rafa?ticket=7` });
    expect(go.mock.calls).toEqual([["/p/acme/loops/rafa?ticket=7"]]);
    for (const data of [{ type: "open", href: "https://elsewhere.example.test/p" }, { type: "open", href: "not an address" }, { type: "open" }, { type: "other" }, "build-id", null]) hear(data);
    expect(go).toHaveBeenCalledTimes(1);
  });
});
