import { describe, expect, it } from "vitest";

import { DOCTOR_DISABLE_REPAIR, type DoctorCheckView, type DoctorHistoryEntry, type DoctorPluginView, type DoctorView } from "../contracts";
import {
  checkOutcomes,
  checkRepairs,
  disableOffer,
  doctorPresence,
  fixAllCount,
  fixAllLabel,
  mergeDoctorView,
  repairHistory,
  repairLabelsOf,
} from "./doctor-model";

const plugin = (name: string, status: "pass" | "fail"): DoctorPluginView => ({
  plugin: name,
  title: name,
  checks: [{ id: "reach", label: "Reachable", status, detail: "", repairs: [] }],
  problem: null,
});

const view = (plugins: DoctorPluginView[], over: Partial<DoctorView> = {}): DoctorView => ({
  loop: "ralph",
  plugins,
  steps: [],
  stopped: null,
  history: [],
  problem: null,
  ...over,
});

describe("folding an answer into the panel", () => {
  it("replaces everything on a diagnosis", () => {
    const next = view([plugin("a", "pass")]);
    expect(mergeDoctorView(view([plugin("a", "fail"), plugin("b", "fail")]), next, null)).toBe(next);
  });

  it("replaces only the repaired plugin's checks on a repair", () => {
    const merged = mergeDoctorView(
      view([plugin("a", "fail"), plugin("b", "fail")]),
      view([plugin("b", "pass")], { steps: [{ check: "reach", action: "fix", result: "repaired", why: "" }] }),
      "b",
    );
    expect(merged.plugins.map((row) => [row.plugin, row.checks[0]?.status])).toEqual([
      ["a", "fail"],
      ["b", "pass"],
    ]);
    expect(merged.steps).toHaveLength(1);
  });
});

const entry = (over: Partial<DoctorHistoryEntry>): DoctorHistoryEntry => ({
  at: "2026-12-01T12:00:00.000Z",
  plugin: "orca",
  run: "r",
  kind: "diagnosis",
  via: "operator",
  check: null,
  action: null,
  result: "failing",
  why: "",
  ...over,
});

const failing = (id: string, repairs: DoctorCheckView["repairs"]): DoctorCheckView => ({
  id,
  label: `${id} label`,
  status: "fail",
  detail: "",
  repairs,
});

const orca = (checks: DoctorCheckView[]): DoctorPluginView => ({ plugin: "orca", title: "Orca", checks, problem: null });

describe("repair labels", () => {
  it("remembers every repair's label, so a result can name it after the check passes", () => {
    const labels = repairLabelsOf(view([orca([failing("runtime", [{ id: "serve", label: "Start Orca headless", default: true }])])]));
    const kept = repairLabelsOf(view([orca([{ ...failing("runtime", []), status: "pass" }])]), labels);
    expect(kept.get("orca:runtime:serve")).toBe("Start Orca headless");
  });
});

describe("what one check offers", () => {
  it("leaves turning the plugin off out of a check's repairs and puts the default first", () => {
    const check = failing("runtime", [
      { id: "open", label: "Open", default: false },
      { id: DOCTOR_DISABLE_REPAIR, label: "Disable", default: false },
      { id: "serve", label: "Serve", default: true },
    ]);
    expect(checkRepairs(check).map((repair) => repair.id)).toEqual(["serve", "open"]);
  });

  it("offers turning the plugin off once, from the first failing check that has it", () => {
    const plugin = orca([
      failing("cli", []),
      failing("runtime", [{ id: DOCTOR_DISABLE_REPAIR, label: "Disable the Orca plugin for this project", default: false }]),
      failing("run", [{ id: DOCTOR_DISABLE_REPAIR, label: "Disable", default: false }]),
    ]);
    expect(disableOffer(plugin)).toEqual({ check: "runtime", label: "Disable the Orca plugin for this project" });
    expect(disableOffer(orca([failing("cli", [])]))).toBeNull();
  });

  it("says how many checks Fix all gets through before a check it has no default for", () => {
    expect(fixAllLabel(1)).toBe("Fix 1 check");
    expect(fixAllLabel(3)).toBe("Fix 3 checks");
    const plugin = orca([
      failing("cli", [{ id: DOCTOR_DISABLE_REPAIR, label: "Disable", default: false }]),
      failing("runtime", [{ id: "serve", label: "Serve", default: true }]),
      { ...failing("run", []), status: "skipped" },
    ]);
    // Fix all stops at the first failing check with no default, so it fixes nothing here.
    expect(fixAllCount(plugin)).toBe(0);
    const later = orca([
      failing("runtime", [{ id: "serve", label: "Serve", default: true }]),
      failing("cli", [{ id: DOCTOR_DISABLE_REPAIR, label: "Disable", default: false }]),
      failing("backoff", [{ id: "retry-now", label: "Retry", default: true }]),
    ]);
    expect(fixAllCount(later)).toBe(1);
  });
});

describe("what a repair did, on its check", () => {
  it("names the repair that fixed a check and says why one failed", () => {
    const labels = new Map([["orca:runtime:serve", "Start Orca headless"]]);
    const outcomes = checkOutcomes(
      "orca",
      [
        { check: "runtime", action: "serve", result: "repaired", why: "started" },
        { check: "run", action: "register", result: "failed", why: "no terminal for this loop" },
        { check: "backoff", action: null, result: "not-repairable", why: "needs the runtime" },
      ],
      labels,
    );
    expect(outcomes.get("runtime")).toEqual({ tone: "good", text: "Fixed · Start Orca headless" });
    expect(outcomes.get("run")).toEqual({ tone: "bad", text: "Repair failed: no terminal for this loop" });
    expect(outcomes.get("backoff")).toEqual({ tone: "warn", text: "Can't be repaired from here: needs the runtime" });
  });
});

describe("the repair history, repairs first", () => {
  const now = Date.parse("2026-12-01T13:00:00.000Z");

  it("lists repairs and Fix all runs by label, folding diagnoses into a count", () => {
    const labels = new Map([["orca:runtime:serve", "Start Orca headless"]]);
    const history = repairHistory(
      [
        entry({ at: "2026-12-01T11:00:00.000Z" }),
        entry({ at: "2026-12-01T12:00:00.000Z", kind: "repair", check: "runtime", action: "serve", result: "repaired" }),
        entry({ at: "2026-12-01T12:10:00.000Z", kind: "fix-all", result: "stopped", why: "register failed" }),
        entry({ at: "2026-12-01T12:56:00.000Z" }),
        entry({ at: "2026-12-01T12:57:00.000Z", plugin: "other" }),
      ],
      "orca",
      labels,
      now,
    );
    expect(history.rows.map((row) => [row.what, row.result, row.when])).toEqual([
      ["Fix all", "stopped", "50m ago"],
      ["Start Orca headless", "repaired", "1h ago"],
    ]);
    expect(history.count).toBe(2);
    expect(history.checkups).toEqual({ count: 2, last: "4m ago" });
  });

  it("nests a Fix all's own repairs under it, counting the run once, and names a repair by its id when no label was seen", () => {
    const history = repairHistory(
      [
        entry({ kind: "repair", via: "fix-all", check: "run", action: "register", result: "failed" }),
        entry({ kind: "fix-all", result: "stopped" }),
      ],
      "orca",
      new Map(),
      now,
    );
    expect(history.rows.map((row) => [row.what, row.nested])).toEqual([
      ["Fix all", false],
      ["register", true],
    ]);
    expect(history.count).toBe(1);
    expect(history.checkups).toBeNull();
  });
});

describe("whether the panel shows at all", () => {
  it("asks the doctor locally, and shows a placeholder only when the project names a plugin", () => {
    expect(doctorPresence(["orca"], true)).toEqual({ kind: "ask", placeholder: "Checking the orca plugin…" });
    expect(doctorPresence([], true)).toEqual({ kind: "ask", placeholder: null });
    expect(doctorPresence(null, true)).toEqual({ kind: "ask", placeholder: null });
  });

  it("shows nothing remotely unless the project enables a plugin", () => {
    expect(doctorPresence([], false)).toEqual({ kind: "hidden" });
    expect(doctorPresence(null, false)).toEqual({ kind: "hidden" });
    expect(doctorPresence(["orca", "board"], false)).toEqual({ kind: "remote", plugins: "orca, board" });
  });
});
