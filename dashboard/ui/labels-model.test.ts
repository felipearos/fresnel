// @vitest-environment node
/**
 * The Labels page's decisions. `.tsx` has no tests, so the ordering, the
 * missing count and the escaping of what the repository hands back are
 * pinned here.
 */
import { describe, expect, it } from "vitest";

import type { LabelsView, LabelUserView, LoopRole, ProjectLabelView } from "../contracts";
import {
  createCommand,
  findLabel,
  labelHref,
  labelKey,
  labelsPage,
  labelState,
  loopsByRole,
  loopsText,
  neededBy,
  phoneLabels,
  rowFact,
  stopsText,
  swatch,
} from "./labels-model";

const label = (name: string, fields: Partial<ProjectLabelView> = {}): ProjectLabelView => ({
  name,
  usedBy: [{ loop: "ralph", role: "coder" }],
  onRepo: true,
  color: null,
  description: null,
  ...fields,
});

const view = (labels: ProjectLabelView[]): LabelsView => ({ project: "p", repo: "o/r", labels, problems: [] });

const users = (loops: string[], role: LoopRole = "coder"): LabelUserView[] => loops.map((loop) => ({ loop, role }));

/** A roster too long to name on a phone: ada, bo and sixteen others. */
const EIGHTEEN = ["ada", "bo", ...Array.from({ length: 16 }, (_, index) => `loop${index}`)];

describe("labelsPage", () => {
  it("splits needed labels from the repository's others and puts missing ones first", () => {
    const page = labelsPage(
      view([
        label("ralph-wip"),
        label("ralph-done", { onRepo: false }),
        label("bug", { usedBy: [] }),
        label("ralph-blocked"),
        label("automerge", { usedBy: [] }),
      ]),
    );
    expect(page.needed.map((entry) => entry.name)).toEqual(["ralph-done", "ralph-blocked", "ralph-wip"]);
    expect(page.other.map((entry) => entry.name)).toEqual(["automerge", "bug"]);
    expect(page.missing).toBe(1);
  });

  it("does not count a label as missing when the repository could not be read", () => {
    // Unknown is not missing: a failed `gh label list` must not paint every
    // claim label red.
    const page = labelsPage(view([label("ralph-wip", { onRepo: null }), label("ralph-done", { onRepo: null })]));
    expect(page.missing).toBe(0);
  });
});

describe("swatch", () => {
  it("accepts a six-digit hex and nothing else", () => {
    expect(swatch("FBCA04")).toBe("#FBCA04");
    expect(swatch(null)).toBeNull();
    expect(swatch("red; background: url(x)")).toBeNull();
    expect(swatch("fff")).toBeNull();
  });
});

describe("labelHref", () => {
  it("links to the repository's items carrying the label, quoting names with spaces", () => {
    expect(labelHref("o/r", "good first issue")).toBe(
      "https://github.com/o/r/issues?q=label%3A%22good%20first%20issue%22",
    );
    expect(labelHref(null, "bug")).toBeNull();
  });
});

describe("createCommand", () => {
  it("quotes a name the shell would split", () => {
    expect(createCommand("o/r", "ralph-wip")).toBe("gh label create ralph-wip --repo o/r");
    expect(createCommand("o/r", "priority:urgent")).toBe("gh label create priority:urgent --repo o/r");
    expect(createCommand("o/r", "it's ok")).toBe("gh label create 'it'\\''s ok' --repo o/r");
  });
});

describe("phoneLabels", () => {
  const names = (labels: ProjectLabelView[]): string[] => labels.map((entry) => entry.name);

  it("puts every label in one of four lists, each by name", () => {
    const page = phoneLabels(
      view([
        label("ralph-wip"),
        label("ralph-done", { onRepo: false }),
        label("bug", { usedBy: [] }),
        label("ralph-new", { onRepo: null }),
        label("ralph-blocked"),
        label("ralph-asks", { onRepo: false }),
        label("automerge", { usedBy: [] }),
        label("ralph-hold", { onRepo: null }),
      ]),
    );
    expect(names(page.missing)).toEqual(["ralph-asks", "ralph-done"]);
    expect(names(page.unchecked)).toEqual(["ralph-hold", "ralph-new"]);
    expect(names(page.present)).toEqual(["ralph-blocked", "ralph-wip"]);
    expect(names(page.other)).toEqual(["automerge", "bug"]);
  });

  it("calls no label missing or present when the repository could not be read", () => {
    const page = phoneLabels(view([label("ralph-wip", { onRepo: null }), label("ralph-done", { onRepo: null })]));
    expect(page.missing).toEqual([]);
    expect(page.present).toEqual([]);
    expect(names(page.unchecked)).toEqual(["ralph-done", "ralph-wip"]);
  });
});

describe("neededBy", () => {
  it("names up to three loops and counts the rest", () => {
    const text = (loops: string[]) => neededBy(label("x", { usedBy: users(loops) }));
    expect(text(["bo"])).toBe("Needed by bo");
    expect(text(["ada", "bo"])).toBe("Needed by ada and bo");
    expect(text(["ada", "bo", "veri"])).toBe("Needed by ada, bo and veri");
    expect(text(["ada", "bo", "veri", "tria"])).toBe("Needed by ada, bo and 2 more");
    expect(text(EIGHTEEN)).toBe("Needed by ada, bo and 16 more");
  });

  it("says nothing for a label no loop needs", () => {
    expect(neededBy(label("bug", { usedBy: [] }))).toBeNull();
    expect(loopsText([])).toBe("");
  });
});

describe("rowFact", () => {
  it("gives the description, else who needs it, else nothing", () => {
    expect(rowFact(label("ralph-wip", { description: "Claimed by ralph" }))).toBe("Claimed by ralph");
    expect(rowFact(label("ralph-wip"))).toBe("Needed by ralph");
    expect(rowFact(label("bug", { usedBy: [] }))).toBeNull();
  });

  it("counts an empty or blank description as none", () => {
    expect(rowFact(label("ralph-wip", { description: "" }))).toBe("Needed by ralph");
    expect(rowFact(label("ralph-wip", { description: "  " }))).toBe("Needed by ralph");
  });
});

describe("labelState", () => {
  it("keeps an unread repository apart from a missing label", () => {
    expect(labelState(label("x", { onRepo: false }))).toBe("Missing from the repository");
    expect(labelState(label("x", { onRepo: true }))).toBe("On the repository");
    expect(labelState(label("x", { onRepo: null }))).toBe("Not checked");
  });
});

describe("stopsText", () => {
  const missing = (name: string, usedBy: LabelUserView[]) => stopsText(label(name, { onRepo: false, usedBy }));

  it("names the loops that cannot start", () => {
    expect(missing("bo-wip", users(["bo"]))).toBe("bo cannot start");
    expect(missing("migration-applied", users(EIGHTEEN))).toBe("ada, bo and 16 more cannot start");
  });

  it("does not say a coder cannot start without a label its preflight does not ask for", () => {
    expect(missing("ready-for-agent", users(["ada", "bo"]))).toBe("Coders cannot pick work by it");
    expect(missing("Ready-For-Agent", users(["ada"]))).toBe("Coders cannot pick work by it");
  });

  it("still counts another role that needs the same label", () => {
    const tria = users(["tria"], "triager");
    expect(missing("ready-for-agent", [...users(["ada", "bo"]), ...tria])).toBe(
      "tria cannot start. Coders cannot pick work by it.",
    );
    expect(missing("ready-for-agent", tria)).toBe("tria cannot start");
  });

  it("says nothing for a label that is there or was not checked", () => {
    expect(stopsText(label("ralph-wip"))).toBeNull();
    expect(stopsText(label("ralph-wip", { onRepo: null }))).toBeNull();
  });
});

describe("loopsByRole", () => {
  it("groups by role in order of first appearance", () => {
    const mixed = [...users(["bo"]), ...users(["tria"], "triager"), ...users(["ada"])];
    expect(loopsByRole(mixed)).toEqual([
      { role: "coder", loops: ["bo", "ada"] },
      { role: "triager", loops: ["tria"] },
    ]);
    expect(loopsByRole([])).toEqual([]);
  });
});

describe("findLabel", () => {
  it("finds a label whose case changed since the last read", () => {
    const now = view([label("bug"), label("Ralph-WIP")]);
    expect(findLabel(now, labelKey("ralph-wip"))?.name).toBe("Ralph-WIP");
    expect(findLabel(now, "RALPH-wip")?.name).toBe("Ralph-WIP");
  });

  it("gives null for a label that is gone", () => {
    expect(findLabel(view([label("bug")]), labelKey("ralph-wip"))).toBeNull();
  });
});
