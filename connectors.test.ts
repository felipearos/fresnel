import { describe, expect, it } from "vitest";

import { table } from "./connectors";
import type { ConnectorsReport } from "./connectors/status";

const REPORT: ConnectorsReport = {
  project: "acme-app",
  slots: [
    {
      id: "issue-tracker",
      title: "Issue tracker",
      connectors: [
        { id: "github-issues", slot: "issue-tracker", name: "GitHub issues", builtin: true, state: "connected", as: "acme-bot", detail: "the project's tracker is GitHub issues" },
        { id: "linear", slot: "issue-tracker", name: "Linear", builtin: false, state: "not-connected", as: null, detail: "not chosen: the project's tracker is GitHub issues" },
      ],
    },
  ],
  problems: ["the project id could not be read: no .git"],
};

describe("connectors.ts table", () => {
  it("lists each Connector under its Slot, with as and why, then the problems", () => {
    expect(table(REPORT)).toEqual([
      "Connectors for acme-app",
      "",
      "Issue tracker",
      "  GitHub issues        connected      as acme-bot",
      "    the project's tracker is GitHub issues",
      "  Linear               not-connected",
      "    not chosen: the project's tracker is GitHub issues",
      "",
      "Problems",
      "  the project id could not be read: no .git",
    ]);
  });

  it("names an unknown project rather than printing an empty heading", () => {
    expect(table({ project: "", slots: [], problems: [] })[0]).toBe("Connectors for (unknown project)");
  });
});
