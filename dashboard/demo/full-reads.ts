/**
 * The demo's full reads (#1014): the side panel's ticket tab, its PR tab and
 * the PR's Code tab, for a few of the showcase's tickets and pull requests.
 * Live they are read from the tracker and from GitHub; here they are fixed
 * facts laid out beside the request's clock (`page-context.ts`), one of each
 * kind a visitor meets: a red pull request with a review on it, one in the
 * merge queue, a big draft that waits on the operator, and a merged one.
 *
 * `demoTicket`, `demoPull` and `demoPullDiff` answer `GET /api/ticket`,
 * `GET /api/pull` and `GET /api/pull/diff`, each null for a number it has
 * nothing written for, which `pages.ts` refuses as the demo's other gaps are.
 *
 * What the backlog says of a pull request, and a ticket's title, is read off
 * `showcase.ts`, so the row and the panel cannot disagree; what is typed again
 * here (a ticket's labels, an age) `full-reads.test.ts` holds to it. A file's counts
 * and a hunk's header are counted off the lines written here, never typed.
 *
 * Fictional by house rule 5: made-up people, `example-org`, `example-bot`.
 *
 * Browser-safe: it imports only the showcase and the demo's own modules (types
 * aside), and never reads a clock or `Math.random`.
 */
import type {
  PullActorView,
  PullCheckResult,
  PullCheckView,
  PullCommentView,
  PullCommitView,
  PullDetailView,
  PullDiffView,
  PullEventKind,
  PullEventView,
  PullLabelView,
  PullReviewerView,
  PullThreadView,
  PullVerdict,
  TicketCommentView,
  TicketDetailView,
  TicketLabelEventView,
} from "../contracts";
import { agoOf, SHOWCASE_ID, type DemoPageContext } from "./page-context";
import { commitOf, pullRows, pullStates, TITLES } from "./showcase";
import { HOUR, MINUTE, slugOf } from "./sim";

/** Minutes in an hour and in a day: every age here is written in minutes. */
const H = HOUR / MINUTE;
const D = 24 * H;

// The page draws a login's GitHub picture, so a bare first name would show a real person's: none of these is an account.
const BOT: PullActorView = { login: "example-bot", bot: true };
const REVIEW_APP: PullActorView = { login: "example-reviewer[bot]", bot: true };
const NOOR: PullActorView = { login: "example-noor", bot: false };
const SAM: PullActorView = { login: "example-sam", bot: false };

/* --------------------------------------------------------------- patches */

interface Hunk {
  header: string;
  lines: string[];
}

interface PatchFile {
  path: string;
  additions: number;
  deletions: number;
  hunks: Hunk[];
  text: string;
}

/** A hunk as written here: where it starts in the old file, the function it is in, and its signed lines. */
type WrittenHunk = [oldStart: number, section: string, lines: string | readonly string[]];

/** The lines of a template that opens with a line break; an empty one is a blank context line. */
const linesOf = (lines: string | readonly string[]): string[] => (typeof lines === "string" ? lines.replace(/^\n/, "").replace(/\n$/, "").split("\n") : [...lines]).map((line) => (line === "" ? " " : line));

const signed = (sign: "+" | "-", text: string): string[] => text.replace(/^\n/, "").replace(/\n$/, "").split("\n").map((line) => sign + line);

/** One file of a patch, as `git diff` prints it, with the hunk headers and the totals counted off its lines. */
function patchFile(path: string, status: "modified" | "added" | "deleted" | "renamed", written: readonly WrittenHunk[], from = path): PatchFile {
  let additions = 0;
  let deletions = 0;
  const hunks = written.map(([oldStart, section, body]): Hunk => {
    const lines = linesOf(body);
    const added = lines.filter((line) => line.startsWith("+")).length;
    const removed = lines.filter((line) => line.startsWith("-")).length;
    const kept = lines.length - added - removed;
    const newStart = status === "deleted" ? 0 : status === "added" ? 1 : oldStart + additions - deletions;
    additions += added;
    deletions += removed;
    return { header: `@@ -${oldStart},${kept + removed} +${newStart},${kept + added} @@${section === "" ? "" : ` ${section}`}`, lines };
  });
  const blob = commitOf(path.length * 31 + additions * 7 + deletions).slice(0, 7);
  const was = commitOf(path.length * 17 + deletions + 3).slice(0, 7);
  const head = {
    modified: [`index ${was}..${blob} 100644`, `--- a/${path}`, `+++ b/${path}`],
    added: ["new file mode 100644", `index 0000000..${blob}`, "--- /dev/null", `+++ b/${path}`],
    renamed: ["similarity index 80%", `rename from ${from}`, `rename to ${path}`, `index ${was}..${blob} 100644`, `--- a/${from}`, `+++ b/${path}`],
    deleted: ["deleted file mode 100644", `index ${was}..0000000`, `--- a/${path}`, "+++ /dev/null"],
  }[status];
  const text = [`diff --git a/${from} b/${path}`, ...head, ...hunks.flatMap((hunk) => [hunk.header, ...hunk.lines])].join("\n");
  return { path, additions, deletions, hunks, text };
}

const added = (path: string, lines: readonly string[]): PatchFile => patchFile(path, "added", [[0, "", lines]]);
const deleted = (path: string, lines: readonly string[]): PatchFile => patchFile(path, "deleted", [[1, "", lines]]);

/** Where a thread on the line holding `text` sits: its number, its side, and the hunk down to it, as GitHub quotes one. */
function anchorOn(files: readonly PatchFile[], path: string, text: string): Pick<PullThreadView, "path" | "line" | "side" | "hunk"> {
  for (const hunk of files.find((file) => file.path === path)?.hunks ?? []) {
    const at = hunk.lines.findIndex((line) => line.includes(text));
    if (at < 0) continue;
    const side = hunk.lines[at]!.startsWith("-") ? "left" : "right";
    const [, oldStart, newStart] = /^@@ -(\d+),\d+ \+(\d+)/.exec(hunk.header)!;
    const before = hunk.lines.slice(0, at).filter((line) => !line.startsWith(side === "left" ? "+" : "-")).length;
    return { path, line: Number(side === "left" ? oldStart : newStart) + before, side, hunk: [hunk.header, ...hunk.lines.slice(0, at + 1)].join("\n") };
  }
  return { path, line: null, side: "right", hunk: null };
}

/** #7102: the widths kept, read back and reset. */
const COLUMN_WIDTHS: readonly PatchFile[] = [
  added(
    "web/column-widths.ts",
    signed(
      "+",
      `
/** The widths a person gave a table's columns, in pixels, by column id. */
export type ColumnWidths = Record<string, number>;

/** Narrower than this and the sort arrow no longer fits in the header. */
export const MIN_WIDTH = 64;
export const MAX_WIDTH = 720;

const keyOf = (tableId: string): string => "table-widths:" + tableId;

/** A width the table can draw: whole pixels, inside the limits. */
export const clampWidth = (width: number): number => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));

/** The saved widths, or none when nothing was saved or the record cannot be read. */
export function readWidths(store: Storage, tableId: string): ColumnWidths {
  const raw = store.getItem(keyOf(tableId));
  if (raw === null) return {};
  try {
    return onlyNumbers(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return {};
  }
}

/** Called when a drag ends. */
export function saveWidths(store: Storage, tableId: string, widths: ColumnWidths): void {
  store.setItem(keyOf(tableId), JSON.stringify(widths));
}

export function clearWidths(store: Storage, tableId: string): void {
  store.removeItem(keyOf(tableId));
}

function onlyNumbers(record: Record<string, unknown>): ColumnWidths {
  const widths: ColumnWidths = {};
  for (const [id, width] of Object.entries(record)) if (typeof width === "number") widths[id] = clampWidth(width);
  return widths;
}`,
    ),
  ),
  patchFile("web/table.test.ts", "modified", [
    [
      1,
      "",
      `
-import { describe, expect, it } from "vitest";
+import { beforeEach, describe, expect, it } from "vitest";
 import { renderTable } from "./test-table";
+import { MIN_WIDTH, saveWidths } from "./column-widths";

 describe("the table", () => {
+  beforeEach(() => localStorage.clear());
+
   it("draws one row per record", async () => {`,
    ],
    [
      38,
      `describe("the table", () => {`,
      `
     expect(await table.headers()).toEqual(["Name", "Owner", "Updated"]);
   });

-  it("starts every column at the same width", async () => {
-    const table = await renderTable({ id: "members" });
-    expect(await table.widths()).toEqual([160, 160, 160]);
+  it("keeps the widths after a reload", async () => {
+    const table = await renderTable({ id: "members" });
+    await table.drag("Name", 80);
+    // The width is saved when the drag ends, so the reload waits for that.
+    await table.saved();
+    const again = await table.reload();
+    expect(await again.widths()).toEqual([240, 160, 160]);
+  });
+
+  it("draws a column that was saved too narrow at the smallest width", async () => {
+    saveWidths(localStorage, "members", { name: 4 });
+    const table = await renderTable({ id: "members" });
+    expect((await table.widths())[0]).toBe(MIN_WIDTH);
+  });
+
+  it("keeps the widths of two tables apart", async () => {
+    const members = await renderTable({ id: "members" });
+    await members.drag("Name", 80);
+    await members.saved();
+    const reports = await renderTable({ id: "reports" });
+    expect((await reports.widths())[0]).toBe(160);
+  });
+
+  it("ignores a record that cannot be read", async () => {
+    localStorage.setItem("table-widths:members", "not JSON");
+    const table = await renderTable({ id: "members" });
+    expect(await table.widths()).toEqual([160, 160, 160]);
   });
 });`,
    ],
  ]),
  patchFile("web/table.tsx", "modified", [
    [
      1,
      "",
      `
-import { useMemo } from "react";
+import { useCallback, useMemo, useState } from "react";
+import { clampWidth, readWidths, saveWidths, type ColumnWidths } from "./column-widths";
 import { HeaderCell } from "./header-cell";
 import type { TableProps } from "./table-types";

-/** Every column has the same width,
- *  until a person can change it. */
-const COLUMN_WIDTH = 160;
+/** The width of a column nobody has changed. */
+const DEFAULT_WIDTH = 160;
`,
    ],
    [
      24,
      "",
      `
 export function Table({ id, columns, rows }: TableProps) {
   const sorted = useMemo(() => sortRows(rows, columns), [rows, columns]);
-  const template = columns.map(() => COLUMN_WIDTH + "px").join(" ");
+  const [widths, setWidths] = useState<ColumnWidths>(() => readWidths(localStorage, id));
+  const template = columns.map((column) => (widths[column.id] ?? DEFAULT_WIDTH) + "px").join(" ");
+
+  /** Saved when the drag ends, not on every pixel of it. */
+  const resize = useCallback(
+    (column: string, width: number, done: boolean) => {
+      const next = { ...widths, [column]: clampWidth(width) };
+      setWidths(next);
+      if (done) saveWidths(localStorage, id, next);
+    },
+    [id, widths],
+  );

   return (
     <div role="table" style={{ gridTemplateColumns: template }}>
       {columns.map((column) => (
-        <HeaderCell key={column.id} column={column} />
+        <HeaderCell key={column.id} column={column} width={widths[column.id] ?? DEFAULT_WIDTH} onResize={resize} />
       ))}`,
    ],
  ]),
  patchFile("web/view-settings.tsx", "modified", [
    [
      1,
      "",
      `
 import { Button } from "./button";
+import { clearWidths } from "./column-widths";
 import { Menu, MenuItem } from "./menu";

 interface ViewSettingsProps {
   tableId: string;
-  onChange: (change: { dense: boolean }) => void;
+  onChange: (change: { dense?: boolean; widths?: "default" }) => void;
 }
`,
    ],
    [
      17,
      "export function ViewSettings({ tableId, onChange }: ViewSettingsProps) {",
      `
     <Menu label="View settings">
       <MenuItem onSelect={() => onChange({ dense: true })}>Compact rows</MenuItem>
-      <MenuItem onSelect={() => onChange({ dense: false })}>Reset</MenuItem>
+      <MenuItem onSelect={() => onChange({ dense: false })}>Normal rows</MenuItem>
+      <MenuItem
+        onSelect={() => {
+          clearWidths(localStorage, tableId);
+          onChange({ widths: "default" });
+        }}
+      >
+        Reset column widths
+      </MenuItem>
     </Menu>`,
    ],
  ]),
];

/** Every shortcut #7103 adds: its keys, what it does, and the group the help lists it under. */
const SHORTCUTS: readonly [keys: string, label: string, group: string][] = [
  ["g h", "Go to the home page", "Go to"],
  ["g r", "Go to reports", "Go to"],
  ["g m", "Go to members", "Go to"],
  ["g s", "Go to settings", "Go to"],
  ["g i", "Go to imports", "Go to"],
  ["g e", "Go to exports", "Go to"],
  ["g a", "Go to the activity feed", "Go to"],
  ["g b", "Go to billing", "Go to"],
  ["c r", "Create a report", "Create"],
  ["c m", "Invite a member", "Create"],
  ["c i", "Start an import", "Create"],
  ["c e", "Start an export", "Create"],
  ["c f", "Save the filter", "Create"],
  ["c n", "Write a note", "Create"],
  ["j", "Next row", "Table"],
  ["k", "Previous row", "Table"],
  ["x", "Select the row", "Table"],
  ["shift+x", "Select up to the row", "Table"],
  ["enter", "Open the row", "Table"],
  ["e", "Edit the row", "Table"],
  ["shift+e", "Edit every selected row", "Table"],
  ["a", "Archive the row", "Table"],
  ["u", "Undo the last change", "Table"],
  ["s", "Sort by the column", "Table"],
  ["f", "Filter the table", "Table"],
  ["shift+f", "Clear the filters", "Table"],
  ["l", "Copy a link to the row", "Table"],
  ["d", "Download the table", "Table"],
  ["[", "Previous page", "Table"],
  ["]", "Next page", "Table"],
  ["mod+k", "Open the command palette", "Everywhere"],
  ["/", "Search", "Everywhere"],
  ["?", "Show every shortcut", "Everywhere"],
  ["esc", "Close what is open", "Everywhere"],
  ["mod+s", "Save", "Everywhere"],
  ["mod+enter", "Send the form", "Everywhere"],
  ["mod+b", "Show or hide the sidebar", "Everywhere"],
  ["mod+shift+l", "Switch between light and dark", "Everywhere"],
];

/** A command's id in the palette: its label, in kebab case. */
const commandOf = (label: string): string => label.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** #7103: one table of shortcuts, where the palette had a branch per key. */
const PALETTE_SHORTCUTS: readonly PatchFile[] = [
  added("docs/shortcuts.md", ["+# Keyboard shortcuts", "+", "+Press `?` in the app to see this list.", "+", "+| Keys | What it does | Where |", "+| --- | --- | --- |", ...SHORTCUTS.map(([keys, label, group]) => `+| \`${keys}\` | ${label} | ${group} |`)]),
  patchFile("web/command-palette.tsx", "modified", [
    [
      1,
      "",
      `
 import { useEffect, useState } from "react";
 import { run } from "./commands";
+import { isTyping, matchShortcut, SHORTCUTS } from "./shortcuts";
+import { Keys } from "./shortcuts-help";
 import { Dialog } from "./dialog";
`,
    ],
    [
      19,
      "export function CommandPalette() {",
      [
        "   const [open, setOpen] = useState(false);",
        "+  const [typed, setTyped] = useState<string[]>([]);",
        " ",
        "   useEffect(() => {",
        "     const onKey = (event: KeyboardEvent) => {",
        // Three lines for each of the twelve keys the palette knew, and the note above them.
        "-      // One branch per key. Keep docs/shortcuts.md in step by hand.",
        ...SHORTCUTS.slice(14, 26).flatMap(([keys, label]) => [`-      if (event.key === ${JSON.stringify(keys)}) {`, `-        run(${JSON.stringify(commandOf(label))});`, "-      }"]),
        "+      // A key pressed in a field is text, not a shortcut.",
        "+      if (isTyping(event.target)) return;",
        "+      const match = matchShortcut([...typed, event.key], event);",
        '+      if (match.kind === "found") {',
        "+        event.preventDefault();",
        "+        run(match.shortcut.command);",
        "+      }",
        '+      setTyped(match.kind === "partial" ? match.typed : []);',
        "     };",
        '     window.addEventListener("keydown", onKey);',
        '     return () => window.removeEventListener("keydown", onKey);',
        "-  }, []);",
        "+  }, [typed]);",
      ],
    ],
    [
      78,
      "export function CommandPalette() {",
      `
       {results.map((command) => (
         <CommandRow key={command.id} command={command}>
           {command.label}
+          <Keys of={SHORTCUTS.find((shortcut) => shortcut.command === command.id)} />
         </CommandRow>
       ))}`,
    ],
  ]),
  added(
    "web/shortcuts-help.tsx",
    signed(
      "+",
      `
import { Dialog } from "./dialog";
import { SHORTCUTS, type Shortcut } from "./shortcuts";

const GROUPS = [...new Set(SHORTCUTS.map((shortcut) => shortcut.group))];

/** \`mod\` as the person's own keyboard names it. */
const nameOf = (key: string): string => (key === "mod" ? (navigator.platform.startsWith("Mac") ? "Cmd" : "Ctrl") : key);

/** A shortcut's keys, each in its own box; nothing for a command without one. */
export function Keys({ of }: { of: Shortcut | undefined }) {
  if (of === undefined) return null;
  return (
    <span className="keys">
      {of.keys.split(/[ +]/).map((key) => (
        <kbd key={key}>{nameOf(key)}</kbd>
      ))}
    </span>
  );
}

/** Every shortcut, by group: what the question mark opens. */
export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      {GROUPS.map((group) => (
        <section key={group}>
          <h3>{group}</h3>
          <dl>
            {SHORTCUTS.filter((shortcut) => shortcut.group === group).map((shortcut) => (
              <div key={shortcut.keys}>
                <dt>{shortcut.label}</dt>
                <dd>
                  <Keys of={shortcut} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Dialog>
  );
}`,
    ),
  ),
  added("web/shortcuts.test.ts", [
    ...signed(
      "+",
      `
import { describe, expect, it } from "vitest";
import { isTyping, matchShortcut, SHORTCUTS } from "./shortcuts";

const plain = { metaKey: false, ctrlKey: false, shiftKey: false };

describe("the shortcuts", () => {
  it("gives no two commands the same keys", () => {
    const keys = SHORTCUTS.map((shortcut) => shortcut.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("waits for the second key of a pair", () => {
    expect(matchShortcut(["g"], plain).kind).toBe("partial");
    expect(matchShortcut(["g", "r"], plain)).toMatchObject({ kind: "found", shortcut: { command: "go-to-reports" } });
  });

  it("forgets a pair that leads nowhere", () => {
    expect(matchShortcut(["g", "z"], plain).kind).toBe("none");
  });

  it("reads the command key and the control key as one", () => {
    for (const held of [{ metaKey: true }, { ctrlKey: true }]) {
      expect(matchShortcut(["k"], { ...plain, ...held }).kind).toBe("found");
    }
  });

  it("tells a key from the same key with shift", () => {
    expect(matchShortcut(["x"], plain)).toMatchObject({ shortcut: { command: "select-the-row" } });
    expect(matchShortcut(["X"], { ...plain, shiftKey: true })).toMatchObject({ shortcut: { command: "select-up-to-the-row" } });
  });

  it("lets no single key hide the start of a pair", () => {
    const starts = SHORTCUTS.flatMap(({ keys }) => (keys.includes(" ") ? [keys.split(" ")[0]] : []));
    expect(SHORTCUTS.filter(({ keys }) => starts.includes(keys))).toEqual([]);
  });

  it("names what each one does, and where the help lists it", () => {
    expect(SHORTCUTS.every(({ label }) => label !== "")).toBe(true);
    expect(SHORTCUTS.every(({ group }) => group !== "")).toBe(true);
  });
});

describe("a key pressed in a field", () => {
  it("is text in an input and in a text area", () => {
    for (const tag of ["input", "textarea", "select"]) {
      expect(isTyping(document.createElement(tag))).toBe(true);
    }
  });

  it("is a shortcut anywhere else", () => {
    expect(isTyping(document.createElement("button"))).toBe(false);
    expect(isTyping(document.body)).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});`,
    ),
  ]),
  added("web/shortcuts.ts", [
    ...signed(
      "+",
      `
export interface Shortcut {
  /** The keys, a pair with a space between them; \`mod\` is the command key or the control key. */
  keys: string;
  label: string;
  command: string;
  group: string;
}

export type Match = { kind: "found"; shortcut: Shortcut } | { kind: "partial"; typed: string[] } | { kind: "none" };

type Held = Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey">;

/** What the keys typed so far mean: a shortcut, the start of one, or nothing. */
export function matchShortcut(typed: string[], held: Held): Match {
  const last = typed.at(-1)?.toLowerCase() ?? "";
  const prefix = (held.metaKey || held.ctrlKey ? "mod+" : "") + (held.shiftKey && last !== "?" ? "shift+" : "");
  const keys = [...typed.slice(0, -1), prefix + last].join(" ");
  const shortcut = SHORTCUTS.find((entry) => entry.keys === keys);
  if (shortcut !== undefined) return { kind: "found", shortcut };
  return SHORTCUTS.some((entry) => entry.keys.startsWith(keys + " ")) ? { kind: "partial", typed } : { kind: "none" };
}

/** Whether a key pressed on this element writes text. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
}

export const SHORTCUTS: readonly Shortcut[] = [`,
    ),
    ...SHORTCUTS.flatMap(([keys, label, group]) => ["+  {", `+    keys: ${JSON.stringify(keys)},`, `+    label: ${JSON.stringify(label)},`, `+    command: ${JSON.stringify(commandOf(label))},`, `+    group: ${JSON.stringify(group)},`, "+  },"]),
    "+];",
  ]),
];

/** The records of the fixture #7107 deletes: enough of them to make its 1280 lines. */
const V1_RECORDS = 1_230;

/** #7107: the old endpoint, and the generated fixture only its tests read. */
const DROP_V1: readonly PatchFile[] = [
  patchFile("docs/api.md", "modified", [
    [
      52,
      "## Exports",
      `
 Ask for an export with \`POST /v2/exports\`. The answer carries its id.

-The old \`GET /v1/export\` still works. It answers the whole file at once.
+The old \`GET /v1/export\` is gone: it answers 410 and names this page.
+
+Moving from v1: ask for the export, then read \`GET /v2/exports/<id>\` until it is ready.
`,
    ],
  ]),
  deleted("src/export/fixtures/v1-records.json", [
    "-[",
    ...Array.from({ length: V1_RECORDS }, (_, index) => {
      const day = String(1 + (index % 28)).padStart(2, "0");
      const month = String(1 + (index % 12)).padStart(2, "0");
      return `-  { "id": ${index + 1}, "workspace": "acme-${1 + (index % 40)}", "amount": ${1_000 + ((index * 37) % 9_000)}, "createdAt": "2025-${month}-${day}" }${index === V1_RECORDS - 1 ? "" : ","}`;
    }),
    "-]",
  ]),
  deleted(
    "src/export/v1.ts",
    signed(
      "-",
      `
import type { Request, Response } from "../http";
import { readRecords } from "../records";
import { toCsv } from "./csv";

/** The most records one answer holds: past it the request timed out. */
const LIMIT = 10_000;

/**
 * The first export: one request, one file. It holds the whole file in memory
 * and answers nothing until the last record is read. Use /v2/exports.
 */
export async function exportV1(request: Request, response: Response): Promise<void> {
  const workspace = request.query.get("workspace");
  if (workspace === null) {
    response.status(400).json({ error: "workspace is required" });
    return;
  }

  const records = await readRecords({ workspace, limit: LIMIT });
  const format = request.query.get("format") ?? "csv";

  if (format === "json") {
    response.json(records);
    return;
  }

  if (format !== "csv") {
    response.status(400).json({ error: "format must be csv or json" });
    return;
  }

  response.header("content-type", "text/csv; charset=utf-8");
  response.header("content-disposition", "attachment; filename=export.csv");
  if (records.length === LIMIT) {
    // The file is cut, and the header was the only place that said so.
    response.header("x-export-truncated", "true");
  }

  response.send(toCsv(records));
}

/** The name the first client library called it by. */
export const legacyExport = exportV1;`,
    ),
  ),
  patchFile("src/routes.ts", "modified", [
    [
      3,
      "",
      `
 import { createExport, readExport } from "./export/v2";
-import { exportV1, legacyExport } from "./export/v1";
 import { gone } from "./http";
`,
    ],
    [
      31,
      "export function routes(app: App): void {",
      `
   app.post("/v2/exports", createExport);
   app.get("/v2/exports/:id", readExport);
-  app.get("/v1/export", exportV1);
-  // The first client library asks for it by this name.
-  app.get("/export.csv", legacyExport);
+  app.get("/v1/export", gone("/docs/api#exports"));
 }`,
    ],
  ]),
];

/** #7099: the count under the table. */
const ROW_COUNT: readonly PatchFile[] = [
  added(
    "web/row-count.tsx",
    signed(
      "+",
      `
interface RowCountProps {
  shown: number;
  total: number;
}

/** "12 rows", or "12 of 340 rows" while a filter hides some. */
export function RowCount({ shown, total }: RowCountProps) {
  const rows = total === 1 ? "row" : "rows";
  const text = shown === total ? [total, rows] : [shown, "of", total, rows];
  return <p aria-live="polite">{text.join(" ")}</p>;
}`,
    ),
  ),
  patchFile("web/table-page.tsx", "modified", [
    [
      2,
      "",
      `
 import { FilterBar } from "./filter-bar";
+import { RowCount } from "./row-count";
 import { Table } from "./table";
`,
    ],
    [
      21,
      "export function TablePage({ id, columns, rows }: TablePageProps) {",
      `
       <FilterBar value={filter} onChange={setFilter} />
-      <Table id={id} columns={columns} rows={rows.filter(filter.matches)} />
+      <Table id={id} columns={columns} rows={shown} />
+      <RowCount shown={shown.length} total={rows.length} />
     </section>`,
    ],
  ]),
  // The one renamed file, and the one indented with tabs, as a makefile is.
  patchFile(
    "web/pages.mk",
    "renamed",
    [
      [
        4,
        "",
        [
          " preview: node_modules",
          "-\tbun run build --page table",
          '+\tbun run build --page table --page row-count --out "$(PREVIEW_DIR)/$(shell git rev-parse --short HEAD)"',
          " \t@echo done",
        ],
      ],
    ],
    "web/table.mk",
  ),
];

const PATCHES: Readonly<Record<number, readonly PatchFile[]>> = { 7102: COLUMN_WIDTHS, 7103: PALETTE_SHORTCUTS, 7107: DROP_V1, 7099: ROW_COUNT };

/* --------------------------------------------------------- pull requests */

const LABELS: Readonly<Record<string, Omit<PullLabelView, "name">>> = {
  "merge-rescue": { color: "d93f0b", description: "Red after its loop let go of it: a medic may take it" },
  "medi-wip": { color: "fbca04", description: "Claimed by the medi loop" },
  "merge-handoff": { color: "0e8a16", description: "Green and handed to the merge queue" },
};
const labelOf = (name: string): PullLabelView => ({ name, ...(LABELS[name] ?? { color: null, description: null }) });

/** The order the live adapter lists checks in: what needs a look first. */
const CHECK_ORDER: Readonly<Record<PullCheckResult, number>> = { fail: 0, pending: 1, pass: 2, neutral: 3, skipped: 4 };

/** One check as written here, its ages in minutes; it runs still without an end. */
type WrittenCheck = [name: string, workflow: string | null, result: PullCheckResult, startedAgo: number | null, endedAgo: number | null];

/** Builds the parts of one pull request, each stamped and linked the same way. */
function partsOf(context: DemoPageContext, number: number) {
  const repoUrl = `https://github.com/${context.repo}`;
  const url = `${repoUrl}/pull/${number}`;
  const at = (minutes: number): string => agoOf(context, Math.round(minutes * MINUTE));
  const event = (kind: PullEventKind, minutes: number, actor: PullActorView, over: Partial<PullEventView> = {}): PullEventView => ({ kind, at: at(minutes), actor, text: null, url: null, verdict: null, label: null, subject: null, ref: null, ...over });
  const comment = (id: number, minutes: number, author: PullActorView, body: string, verdict: PullVerdict | null = null): PullCommentView => ({ id: String(id), author, body, at: at(minutes), url: `${url}#${verdict === null ? "issuecomment" : "pullrequestreview"}-${id}`, verdict });
  return {
    url,
    at,
    event,
    comment,
    reply: (id: number, minutes: number, author: PullActorView, body: string): PullCommentView => ({ ...comment(id, minutes, author, body), url: `${url}#discussion_r${id}` }),
    commit: (index: number, minutes: number, headline: string, body = ""): PullCommitView => ({ oid: commitOf(number * 10 + index), headline, body, authors: [BOT.login], at: at(minutes) }),
    /** What the timeline says of a commit, a comment or a review the page shows elsewhere too. */
    committed: (commit: PullCommitView): PullEventView => ({ ...event("committed", 0, BOT), at: commit.at, text: commit.headline, ref: commit.oid.slice(0, 7) }),
    said: (entry: PullCommentView): PullEventView => ({ ...event(entry.verdict === null ? "commented" : "reviewed", 0, BOT), at: entry.at, actor: entry.author, text: entry.body, url: entry.url, verdict: entry.verdict }),
    labeled: (name: string, minutes: number): PullEventView => event("labeled", minutes, BOT, { label: labelOf(name) }),
    reviewer: ({ login, bot }: PullActorView, verdict: PullVerdict | null, minutes: number | null): PullReviewerView => ({ login, bot, verdict, requested: verdict === null, at: minutes === null ? null : at(minutes) }),
    checks: (written: readonly WrittenCheck[]): PullCheckView[] =>
      written
        .map(([name, workflow, result, startedAgo, endedAgo], index) => ({
          name,
          workflow,
          result,
          url: `${repoUrl}/actions/runs/${number}01/job/${index + 1}`,
          startedAt: startedAgo === null ? null : at(startedAgo),
          completedAt: endedAgo === null ? null : at(endedAgo),
        }))
        .sort((a, b) => CHECK_ORDER[a.result] - CHECK_ORDER[b.result] || a.name.localeCompare(b.name)),
  };
}

type Parts = ReturnType<typeof partsOf>;

/** What only the full read says of a pull request; the rest is the backlog's. */
type WrittenPull = Pick<PullDetailView, "body" | "createdAt" | "mergeState" | "assignees" | "reviewers" | "checks" | "commits" | "comments" | "threads" | "timeline"> & Partial<Pick<PullDetailView, "mergeable" | "problems">>;

/** #7102: red, asked to change, and in a medic's hands. */
function columnWidths({ at, checks, comment, commit, committed, event, labeled, reply, reviewer, said }: Parts): WrittenPull {
  const commits = [
    commit(1, 30, "Keep each column's width in the view settings", "The widths are saved per table, in the browser, when a drag ends."),
    commit(2, 22, "Read the saved widths when the table opens"),
    commit(3, 13, "Test that the widths survive a reload"),
    commit(4, 8.4, "Wait for the save before the test reloads", "The test reloaded the page before the drag had ended, so nothing was saved yet."),
  ];
  const preview = comment(9_102_001, 10.5, REVIEW_APP, "The preview is ready: open **Members**, drag a column's edge and reload the page.\n\n| Page | Before | After |\n| --- | --- | --- |\n| Members | 41.2 kB | 42.0 kB |\n| Reports | 58.7 kB | 58.7 kB |");
  const review = comment(
    9_102_002,
    9.4,
    NOOR,
    "This is close. Two things before it can merge:\n\n1. Saving must not break the table when the browser's storage is full.\n2. The reload test passes on my machine and fails in CI, so it does not wait for something.\n\nThe rest reads well.",
    "changes-requested",
  );
  const medic = comment(9_102_003, 8, BOT, "`medi` has this pull request now. `web/table.test.ts > keeps the widths after a reload` failed because the test reloaded before the save. The test waits for it now, and CI is running again.\n\n<!-- ralph:pr-medic attempt=1 -->");
  return {
    body: `Closes #4102

## What changed

- The table keeps each column's width when a drag ends, and reads it back when it opens.
- The widths live in \`localStorage\`, under \`table-widths:<table id>\`, so two tables never share them.
- **View settings** has a new entry, *Reset column widths*.

## How to check it

1. Open **Members** and drag the edge of the *Name* column.
2. Reload the page. The column keeps its width.
3. Choose *Reset column widths*. Every column is 160 px wide again.

## Not in this change

The widths stay in one browser. Sharing them between devices needs a place on the server, which the ticket leaves out.`,
    createdAt: at(11),
    mergeState: "blocked",
    assignees: [BOT],
    reviewers: [reviewer(NOOR, "changes-requested", 9.4), reviewer(SAM, null, null)],
    checks: checks([
      ["test", "CI", "fail", 8.1, 6.4],
      ["web/table.test.ts > keeps the widths after a reload", "Test report", "fail", 6.4, 6.3],
      ["test-e2e", "CI", "pending", 8.1, null],
      ["typecheck", "CI", "pass", 8.1, 7.4],
      ["lint", "CI", "pass", 8.1, 7.8],
      ["build", "CI", "pass", 8.1, 6.9],
      ["test-api", "CI", "pass", 8.1, 6.7],
      ["preview-build", "Preview", "pass", 8.1, 6.8],
      ["deploy-preview", "Preview", "pass", 6.8, 6.5],
      ["codeql", "Security", "pass", 8.1, 6.2],
      ["secret-scan", "Security", "pass", 8.1, 8],
      ["bundle-size", "Preview", "pass", 6.8, 6.7],
      ["accessibility", "Preview", "pass", 6.5, 6.1],
      ["migrations", "CI", "skipped", 8.1, 8.1],
    ]),
    commits,
    comments: [preview, review, medic],
    threads: [
      {
        id: "9102101",
        ...anchorOn(COLUMN_WIDTHS, "web/column-widths.ts", "store.setItem("),
        outdated: false,
        comments: [
          reply(9_102_101, 9.4, NOOR, "`setItem` throws when the storage is full or blocked. The drag then ends with an error, and the table stops drawing. Can it keep the width for this visit and go on?"),
          reply(9_102_102, 8.3, BOT, "Yes. The width is in the component's state already, so a failed save can be ignored here. I will add that and a test with a full storage."),
        ],
      },
      {
        id: "9102103",
        ...anchorOn(COLUMN_WIDTHS, "web/table.tsx", "columns.map(() => COLUMN_WIDTH"),
        outdated: false,
        comments: [reply(9_102_103, 9.4, NOOR, "The print page used this fixed width too. Does it still get 160 px for every column?")],
      },
      {
        id: "9102104",
        path: "web/table.test.ts",
        line: 47,
        side: "right",
        // Quoted from the patch the review was left on: the medic's commit moved the line away.
        hunk: linesOf(`
@@ -38,8 +41,32 @@ describe("the table", () => {
     expect(await table.headers()).toEqual(["Name", "Owner", "Updated"]);
   });

-  it("starts every column at the same width", async () => {
-    const table = await renderTable({ id: "members" });
-    expect(await table.widths()).toEqual([160, 160, 160]);
+  it("keeps the widths after a reload", async () => {
+    const table = await renderTable({ id: "members" });
+    await table.drag("Name", 80);
+    const again = await table.reload();`).join("\n"),
        outdated: true,
        comments: [
          reply(9_102_104, 9.4, NOOR, "Nothing waits for the save between these two lines. I think this is why CI is red."),
          reply(9_102_105, 8.2, BOT, "It is. The test calls `table.saved()` before the reload now."),
          reply(9_102_106, 8.1, NOOR, "Good, thank you."),
        ],
      },
    ],
    timeline: [
      ...commits.slice(0, 3).map(committed),
      event("review-requested", 10.9, BOT, { subject: SAM.login }),
      event("assigned", 10.8, BOT, { subject: BOT.login }),
      said(preview),
      said(review),
      labeled("merge-rescue", 8.8),
      labeled("medi-wip", 8.7),
      committed(commits[3]!),
      event("force-pushed", 8.3, BOT),
      said(medic),
    ],
  };
}

/** #7103: approved, green and in the merge queue. */
function paletteShortcuts({ at, checks, comment, commit, committed, event, labeled, reply, reviewer, said }: Parts): WrittenPull {
  const commits = [commit(1, 34, "Put every shortcut in one table"), commit(2, 25, "Show a command's keys in the palette and list them in the docs")];
  const review = comment(9_103_001, 9, NOOR, "One table instead of a branch per key: much easier to read. I tried the pairs on a Mac and on Windows.", "approved");
  const queued = comment(9_103_002, 3, REVIEW_APP, "This pull request is in the merge queue. It merges by itself when the queue's own run passes.");
  return {
    body: `Closes #4103

## What changed

- Every shortcut is one row of \`web/shortcuts.ts\`: its keys, its label, its command and its group.
- The palette reads that table, where it had one \`if\` per key.
- A pair such as \`g r\` waits for its second key.
- \`docs/shortcuts.md\` lists all ${SHORTCUTS.length}.

## How to check it

Press \`g\`, then \`r\`: the reports open. Type the same letters in a text field: nothing happens.`,
    createdAt: at(20),
    mergeState: "clean",
    assignees: [BOT],
    reviewers: [reviewer(NOOR, "approved", 9)],
    // The queue's own check runs while it is in the queue, which is how the backlog knows it is.
    checks: checks([
      ["Mergify Merge Queue", null, "pending", 3, null],
      ["test", "CI", "pass", 19, 16],
      ["test-e2e", "CI", "pass", 19, 13],
      ["typecheck", "CI", "pass", 19, 18],
      ["lint", "CI", "pass", 19, 18.5],
      ["preview-build", "Preview", "pass", 19, 17],
    ]),
    commits,
    comments: [review, queued],
    threads: [
      {
        id: "9103101",
        ...anchorOn(PALETTE_SHORTCUTS, "web/command-palette.tsx", "if (isTyping(event.target)) return;"),
        outdated: false,
        comments: [reply(9_103_101, 12, NOOR, "Does `esc` still close the palette while the search field has the focus?"), reply(9_103_102, 10, BOT, "Yes: the dialog closes itself on `esc`, before this runs. The palette's own files:\n\n| File | What it does with `esc` |\n| --- | --- |\n| `web/components/command-palette/command-palette-dialog.tsx` | closes |\n\n```tsx\n<Dialog open={open} onOpenChange={(next) => (next ? show() : close())} aria-label=\"Command palette\">\n```")],
      },
    ],
    timeline: [...commits.map(committed), event("review-requested", 20, BOT, { subject: NOOR.login }), said(review), labeled("merge-handoff", 3.5), said(queued)],
  };
}

/** #7107: a big deletion, held as a draft until the operator decides, and neither its review comments nor its timeline could be read. */
function dropV1({ at, checks, comment, commit, reviewer }: Parts): WrittenPull {
  const commits = [commit(1, 88, "Answer 410 on the v1 export endpoint"), commit(2, 74, "Delete the v1 export and its fixture")];
  const held = comment(9_107_001, 48, BOT, "`gus` waits here for a decision.\n\nThis removes a public endpoint two partners still call. Ship it now, or wait for the deprecation window?\n\nThe code is ready and the checks are green. Nothing merges until somebody answers.");
  return {
    body: `Closes #4107

## What changed

- \`GET /v1/export\` answers 410 and names the page that explains v2.
- \`GET /export.csv\`, the name the first client library used, is gone.
- The v1 code and its fixture of ${V1_RECORDS} records are deleted. That fixture is almost all of this diff.

## Before it merges

Two partners still call the endpoint. A person has to say whether they get more time.`,
    createdAt: at(70),
    // GitHub says "draft" over "dirty", so the conflict shows in `mergeable` alone.
    mergeable: "conflicting",
    mergeState: "draft",
    assignees: [BOT],
    reviewers: [reviewer(NOOR, null, null)],
    checks: checks([
      ["test", "CI", "pass", 69, 66],
      ["typecheck", "CI", "pass", 69, 68],
      ["lint", "CI", "pass", 69, 68.5],
      ["deploy-preview", "Preview", "skipped", 69, 69],
    ]),
    commits,
    comments: [held],
    // The one whose review comments and timeline GitHub did not give, which must not look like none.
    threads: null,
    timeline: null,
    problems: { timeline: "gh api timeline: HTTP 502: Bad Gateway", threads: "gh api comments: HTTP 502: Bad Gateway" },
  };
}

/** #7099: merged, its branch deleted. */
function rowCount({ at, checks, comment, commit, committed, event, reply, reviewer, said }: Parts): WrittenPull {
  const commits = [commit(1, 118, "Show the row count under the table"), commit(2, 104, "Say how many rows a filter hides")];
  const review = comment(9_099_001, 82, SAM, "Works with a filter and without one.", "approved");
  return {
    body: `Closes #4099

## What changed

- A line under every table says how many rows it has: \`340 rows\`.
- While a filter hides some, it says both numbers: \`12 of 340 rows\`.
- A screen reader hears the new count when the filter changes.

## How to check it

Open **Members** and type a name in the filter.`,
    createdAt: at(101),
    mergeState: "unknown",
    assignees: [BOT],
    reviewers: [reviewer(SAM, "approved", 82)],
    checks: checks([
      ["test", "CI", "pass", 100, 97],
      ["test-e2e", "CI", "pass", 100, 94],
      ["typecheck", "CI", "pass", 100, 99],
      ["lint", "CI", "pass", 100, 99.5],
    ]),
    commits,
    comments: [review],
    threads: [
      {
        id: "9099101",
        ...anchorOn(ROW_COUNT, "web/row-count.tsx", `total === 1 ? "row" : "rows"`),
        outdated: false,
        comments: [reply(9_099_101, 84, SAM, "Does it say \"1 row\" for a single one?"), reply(9_099_102, 83, BOT, "Yes, this line picks the word.")],
      },
    ],
    timeline: [
      ...commits.map(committed),
      event("review-requested", 100, BOT, { subject: SAM.login }),
      said(review),
      event("merged", 70, BOT, { ref: commitOf(7_099).slice(0, 7) }),
      event("closed", 70, BOT),
      event("head-deleted", 70, BOT),
    ],
  };
}

const PULLS: Readonly<Record<number, (parts: Parts) => WrittenPull>> = { 7102: columnWidths, 7103: paletteShortcuts, 7107: dropV1, 7099: rowCount };

/** What the backlog says of a pull request: an open one's row, or what it remembers of a merged one. */
function standingOf(context: DemoPageContext, number: number): Pick<PullDetailView, "title" | "state" | "draft" | "head" | "review" | "closes" | "updatedAt" | "mergedAt" | "labels"> | null {
  const ago = (ms: number): string => agoOf(context, ms);
  const status = pullStates(ago).find((entry) => entry.pr === number);
  if (status === undefined) return null;
  const labels = (status.labels ?? []).map(labelOf);
  const row = pullRows(ago).find((entry) => entry.number === number);
  if (row !== undefined) return { title: row.title, state: row.state, draft: row.draft, head: row.head, review: row.review, closes: row.closes, updatedAt: row.updatedAt, mergedAt: null, labels };
  // The backlog lists open pull requests only: a merged one keeps its ticket and its time, and `ada` built this one.
  return { title: TITLES[status.issue]!, state: status.state, draft: false, head: `ada/${status.issue}-${slugOf(TITLES[status.issue]!)}`, review: "approved", closes: [status.issue], updatedAt: status.mergedAt, mergedAt: status.mergedAt, labels };
}

/** `GET /api/pull`: the pull request in full, or null when the demo has none written for this number. */
export function demoPull(context: DemoPageContext, number: number): PullDetailView | null {
  const write = PULLS[number];
  if (context.id !== SHOWCASE_ID || write === undefined) return null;
  const standing = standingOf(context, number);
  if (standing === null) return null;
  const parts = partsOf(context, number);
  const files = PATCHES[number]!.map(({ path, additions, deletions }) => ({ path, additions, deletions }));
  return {
    number,
    url: parts.url,
    status: standing.mergedAt === null ? "open" : "merged",
    author: BOT,
    base: context.baseBranch,
    closedAt: standing.mergedAt,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    changedFiles: files.length,
    mergeable: standing.mergedAt === null ? "mergeable" : "unknown",
    files,
    problems: { timeline: null, threads: null },
    readAt: agoOf(context, 0),
    ...standing,
    ...write(parts),
  };
}

/** `GET /api/pull/diff`: its patch, or null as `demoPull` is. */
export function demoPullDiff(context: DemoPageContext, number: number): PullDiffView | null {
  const files = PATCHES[number];
  if (context.id !== SHOWCASE_ID || files === undefined) return null;
  return { number, diff: `${files.map((file) => file.text).join("\n")}\n`, truncated: false };
}

/* --------------------------------------------------------------- tickets */

type WrittenTicket = Pick<TicketDetailView, "body" | "assignees" | "author"> & {
  /** The pull request that closes it. */
  pull: number;
  /** When it was closed as completed, in minutes; null while it is open. */
  closedAgo: number | null;
  comments: [minutes: number, author: string, body: string][];
  /** Every label put on or taken off, oldest first: what it carries now is read off these. */
  labels: [minutes: number, action: TicketLabelEventView["action"], label: string, actor: string][];
};

const TICKETS: Readonly<Record<number, WrittenTicket>> = {
  4102: {
    pull: 7102,
    closedAgo: null,
    author: "example-noor",
    assignees: ["example-bot"],
    body: `## Parent

None. This ticket stands on its own.

## What to build

A person can drag a column's edge to make it wider. The width is lost as soon as the page reloads, so people set the same widths again every morning.

Keep the width of each column, per table, in the browser:

- save it when the drag ends, not on every pixel of it
- read it back before the first draw, so the columns do not jump
- skip a saved column the table no longer has

The table is \`web/table.tsx\`, and the drag itself already works: \`HeaderCell\` calls \`onResize\`.

## Acceptance criteria

- [ ] A column keeps its width after a reload.
- [ ] Two tables on one page do not share their widths.
- [ ] A width smaller than \`64\` pixels is drawn at 64.
- [ ] **View settings** has an entry that puts every column back to its default width.
- [ ] A record that cannot be read is ignored: the table draws with the default widths.

## Out of scope

Sharing the widths between two devices.`,
    comments: [
      [2 * D, "example-sam", "Should this follow the person to another device?"],
      [2 * D - 40, "example-noor", "Not now. The browser is enough, and I wrote that under *Out of scope*."],
      [41, "example-bot", "<!-- ralph:claim loop=bo run=run-bo-01 -->"],
      [11, "example-bot", "PR #7102 is open for this ticket. It is waiting for CI."],
      [8, "example-bot", "CI is red on PR #7102: `web/table.test.ts > keeps the widths after a reload` failed. The pr-medic `medi` takes it."],
    ],
    labels: [
      [2 * D + 30, "added", "enhancement", "example-noor"],
      [2 * D + 30, "added", "repo:api", "example-noor"],
      [2 * D - 45, "added", "ready-for-agent", "example-noor"],
      [41, "added", "bo-wip", "example-bot"],
    ],
  },
  4094: {
    pull: 7094,
    closedAgo: null,
    author: "example-sam",
    assignees: [],
    body: `## Parent

None. #4123 waits for this ticket.

## What to build

A table that keeps who changed what, and when. The first thing written to it is a role change (#4123), and later work adds more kinds.

Add \`migrations/0042_audit_log.sql\` with the table \`audit_log\`:

- \`id\`, \`workspace_id\`, \`actor_id\` and \`created_at\`
- \`action\`, a short text such as \`role.changed\`
- \`details\`, a JSON column with the values before and after

Add one index, on \`(workspace_id, created_at)\`: the only list is a workspace's own, newest first.

## Acceptance criteria

- [ ] The migration only adds: it changes no table that exists.
- [ ] Nobody can update or delete a row through the API.
- [ ] \`recordAudit()\` writes a row in the same transaction as the change it records.
- [ ] A test proves that a change that fails leaves no row behind.`,
    comments: [
      [3 * D, "example-noor", "How long do we keep the rows?"],
      [3 * D - 90, "example-sam", "For now, always. We can delete old ones later without changing the table."],
      [421, "example-bot", "<!-- ralph:park loop=hal pr=7094 until=label-removed:needs-migration -->"],
      [
        420,
        "example-bot",
        "The code is ready, and it needs a new table in the production database. A loop may not change that database, so a person has to do it.\n\n1. Read `migrations/0042_audit_log.sql` in PR #7094. It adds one table and one index, and changes nothing else.\n2. Apply it.\n3. Take the `needs-migration` label off this ticket. `hal` then finishes the pull request.",
      ],
    ],
    labels: [
      [3 * D + 20, "added", "enhancement", "example-sam"],
      [3 * D + 20, "added", "repo:api", "example-sam"],
      [3 * D - 95, "added", "ready-for-agent", "example-sam"],
      [510, "added", "hal-wip", "example-bot"],
      [420, "added", "needs-migration", "example-bot"],
      [420, "added", "hal-blocked", "example-bot"],
      [420, "removed", "hal-wip", "example-bot"],
    ],
  },
  4099: {
    pull: 7099,
    closedAgo: 70,
    author: "example-noor",
    assignees: ["example-bot"],
    body: `## Parent

#4086

## What to build

People export a table to find out how many rows it has. Say it under the table, so that nobody makes a file only to count it.

- without a filter: \`340 rows\`
- with a filter that hides some: \`12 of 340 rows\`
- with one row: \`1 row\`

The page already holds every row, so this needs no new request. Put the text in its own component next to \`web/table-page.tsx\`: the reports page will use it later.

## Acceptance criteria

- [x] Every table has the line, also an empty one: \`0 rows\`.
- [x] The numbers change as soon as the filter does.
- [x] A screen reader says the new count, and does not move the focus.
- [x] The line does not make the page jump while the rows load.`,
    comments: [
      [D + 60, "example-sam", "Do we count archived rows?"],
      [D + 20, "example-noor", "No, only the rows the table can show."],
      [150, "example-bot", "<!-- ralph:claim loop=ada run=run-ada-01 -->"],
      [70, "example-bot", "PR #7099 is merged, so this ticket is done. The verifier follows it in production for the next two days."],
      [5, "example-bot", "First check, one hour after the deploy: the line is on every table, and there are no new errors. The next check is in five hours."],
    ],
    labels: [
      [D + 90, "added", "enhancement", "example-noor"],
      [D + 90, "added", "repo:api", "example-noor"],
      [D + 15, "added", "ready-for-agent", "example-noor"],
      [150, "added", "ada-wip", "example-bot"],
      [70, "removed", "ada-wip", "example-bot"],
      [70, "removed", "ready-for-agent", "example-bot"],
      [66, "added", "following", "example-bot"],
    ],
  },
};

/** `GET /api/ticket`: the ticket in full, or null when the demo has none written for this number. */
export function demoTicket(context: DemoPageContext, number: number): TicketDetailView | null {
  const written = TICKETS[number];
  if (context.id !== SHOWCASE_ID || written === undefined) return null;
  const at = (minutes: number): string => agoOf(context, minutes * MINUTE);
  const labels = new Set<string>();
  for (const [, action, label] of written.labels) {
    if (action === "added") labels.add(label);
    else labels.delete(label);
  }
  const closed = written.closedAgo !== null;
  return {
    number,
    ref: `${context.tracker.prefix}${number}`,
    title: TITLES[number]!,
    body: written.body,
    state: closed ? "closed" : "open",
    status: closed ? "CLOSED" : "OPEN",
    closedAs: closed ? "completed" : null,
    closedAt: written.closedAgo === null ? null : at(written.closedAgo),
    labels: [...labels],
    assignees: written.assignees,
    author: written.author,
    url: `https://github.com/${context.repo}/issues/${number}`,
    pullRequests: [`https://github.com/${context.repo}/pull/${written.pull}`],
    comments: written.comments.map(([minutes, author, body]): TicketCommentView => ({ author, body, at: at(minutes) })),
    labelEvents: written.labels.map(([minutes, action, label, actor]) => ({ label, action, actor, at: at(minutes) })),
    readAt: at(0),
  };
}
