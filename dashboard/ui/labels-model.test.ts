// @vitest-environment node
/**
 * The Labels page's decisions. `.tsx` has no tests, so the ordering, the
 * missing count and the escaping of what the repository hands back are
 * pinned here.
 */
import { describe, expect, it } from "vitest";

import type { LabelsView, LabelUserView, LoopRole, ProjectLabelView } from "../contracts";
import {
  cannotStart,
  commandsWords,
  createCommand,
  createCommands,
  findLabel,
  headline,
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

describe("cannotStart", () => {
  const mixed = [...users(["ada"]), ...users(["tria"], "triager"), ...users(["doc"], "ci-doctor")];

  it("gives every loop that needs the label", () => {
    expect(cannotStart(label("ada-wip", { usedBy: mixed }))).toEqual(mixed);
  });

  it("leaves out the coders of a label they only pick work by, whatever its case", () => {
    for (const name of ["ready-for-agent", "priority:urgent", "Ready-For-Agent"]) {
      expect(cannotStart(label(name, { usedBy: mixed })).map((user) => user.loop)).toEqual(["tria", "doc"]);
    }
  });
});

describe("stopsText", () => {
  it("names the loops a missing label stops", () => {
    expect(stopsText(label("x", { onRepo: false, usedBy: users(EIGHTEEN) }))).toBe(
      "ada, bo and 16 more cannot start",
    );
    const usedBy = [...users(["ada"]), ...users(["tria"], "triager")];
    expect(stopsText(label("ready-for-agent", { onRepo: false, usedBy }))).toBe("tria cannot start");
  });

  it("says coders cannot pick work when the label stops nobody", () => {
    expect(stopsText(label("ready-for-agent", { onRepo: false }))).toBe("Coders cannot pick work by it");
    expect(stopsText(label("Priority:Urgent", { onRepo: false }))).toBe("Coders cannot pick work by it");
  });

  it("says nothing for a label that is present, unchecked or needed by no loop", () => {
    expect(stopsText(label("x"))).toBeNull();
    expect(stopsText(label("x", { onRepo: null }))).toBeNull();
    expect(stopsText(label("x", { onRepo: false, usedBy: [] }))).toBeNull();
  });
});

describe("headline", () => {
  const missing = (name: string, usedBy: LabelUserView[] = users(["ada"])): ProjectLabelView =>
    label(name, { onRepo: false, usedBy });

  it("says when no loop's labels could be read", () => {
    const expected = { title: "No loop's labels could be read", line: null };
    expect(headline(view([]))).toEqual(expected);
    expect(headline({ ...view([label("bug", { usedBy: [] })]), problems: ["No config."] })).toEqual(expected);
  });

  it("counts the missing labels and each loop they stop once", () => {
    expect(headline(view([missing("a", users(["ada", "bo"])), missing("b", users(["bo"])), label("c")]))).toEqual({
      title: "2 labels missing",
      line: "2 loops cannot start",
    });
    expect(headline(view([missing("ada-wip"), missing("ada-done")]))).toEqual({
      title: "2 labels missing",
      line: "1 loop cannot start",
    });
    expect(headline(view([missing("ada-wip")]))).toEqual({ title: "1 label missing", line: "1 loop cannot start" });
  });

  it("does not count a coder for a label it only picks work by", () => {
    const both = [...users(["ada", "bo"]), ...users(["tria"], "triager")];
    expect(headline(view([missing("ready-for-agent", both)])).line).toBe("1 loop cannot start");
    expect(headline(view([missing("Ready-For-Agent")])).line).toBe("Coders cannot pick work by it");
    expect(headline(view([missing("ready-for-agent"), missing("priority:urgent")]))).toEqual({
      title: "2 labels missing",
      line: "Coders cannot pick work by them",
    });
  });

  it("puts a missing label before an unchecked one and a read problem", () => {
    const labels = [missing("ada-wip"), label("ada-done", { onRepo: null })];
    expect(headline({ ...view(labels), problems: ["bo's labels could not be read."] }).title).toBe("1 label missing");
  });

  it("does not call labels present when the repository could not be read", () => {
    const labels = [label("a"), label("b", { onRepo: null })];
    expect(headline({ ...view(labels), problems: ["gh failed."] })).toEqual({
      title: "Labels not checked",
      line: "The repository's labels could not be read",
    });
  });

  it("does not call the check complete after a read problem", () => {
    expect(headline({ ...view([label("a")]), problems: ["bo's labels could not be read."] })).toEqual({
      title: "No missing label found",
      line: "The check is not complete",
    });
  });

  it("counts only needed labels when none is missing", () => {
    expect(headline(view([label("a"), label("b"), label("bug", { usedBy: [] })]))).toEqual({
      title: "No label is missing",
      line: "All 2 are on the repository",
    });
  });
});

describe("createCommands", () => {
  it("gives one command per missing label, in the order of the rows", () => {
    const labels = [
      label("ralph-wip", { onRepo: false }),
      label("ralph-hold", { onRepo: null }),
      label("ralph-done"),
      label("ralph-asks", { onRepo: false }),
    ];
    expect(createCommands(view(labels))).toEqual([
      "gh label create ralph-asks --repo o/r",
      "gh label create ralph-wip --repo o/r",
    ]);
  });
});

describe("commandsWords", () => {
  it("speaks of one command or of several", () => {
    expect(commandsWords(1)).toEqual({ button: "Show the create command", title: "Create 1 missing label" });
    expect(commandsWords(4)).toEqual({ button: "Show the 4 create commands", title: "Create 4 missing labels" });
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
