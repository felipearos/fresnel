import { describe, expect, it } from "vitest";

import { firstUsageAsk } from "../usage-tasks";
import { usageRead } from "./reads";
import { liveReads } from "./use-reads";

const page = usageRead("acme", firstUsageAsk(null)).url;
const loopPage = (loop: string): string => usageRead("acme", firstUsageAsk(loop)).url;

describe("which usage reads a change event refreshes", () => {
  it("is the page of the loop that moved alone, on the local stream", () => {
    const reads = liveReads("acme", "acme", ["ada", "bo"], false);
    expect(reads.usage).toEqual([page]);
    expect(reads["usage/ada"]).toBe(loopPage("ada"));
    expect(reads["usage/bo"]).toBe(loopPage("bo"));
  });

  it("is every page cut from the one snapshot, on the remote page, whose keys the hosted function knows", () => {
    const reads = liveReads("acme", "acme", ["ada", "bo"], true);
    expect(reads.usage).toEqual([page, loopPage("ada"), loopPage("bo")]);
    expect(Object.keys(reads).filter((key) => key.startsWith("usage/"))).toEqual([]);
  });
});
