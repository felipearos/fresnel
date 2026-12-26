/**
 * The Connectors page's decisions (#159): each Connector's tone, label and
 * "as" line, and how many of a Slot's Connectors are connected. `.tsx` has no
 * tests, so what the page shows is pinned in `connectors-model.test.ts`.
 */
import type { ConnectorState, ConnectorsView } from "../contracts";

export type ConnectorTone = "good" | "muted" | "warn";
export type ConnectorStateLabel = "Connected" | "Not connected" | "Unknown";

export interface ConnectorRow {
  id: string;
  name: string;
  builtin: boolean;
  tone: ConnectorTone;
  stateLabel: ConnectorStateLabel;
  /** Who it is connected as; null unless connected, so a stale login never reads as live. */
  as: string | null;
  detail: string;
}

export interface ConnectorSlotSection {
  id: string;
  title: string;
  /** How many of the Slot's Connectors are connected. */
  connected: number;
  /** Whether more than one may be on at once (chat only), so the page says so beside the count. */
  several: boolean;
  rows: ConnectorRow[];
}

export interface ConnectorsPage {
  /** In the view's order: `connectors.ts` already orders Slots and Connectors. */
  slots: ConnectorSlotSection[];
  problems: string[];
  /** No Slot to draw: the page then shows the problems or says nothing could be read. */
  empty: boolean;
}

const STATES: Record<ConnectorState, { tone: ConnectorTone; stateLabel: ConnectorStateLabel }> = {
  connected: { tone: "good", stateLabel: "Connected" },
  "not-connected": { tone: "muted", stateLabel: "Not connected" },
  // Amber, never muted: "we could not tell" sends the operator to a different fix than "not there".
  unknown: { tone: "warn", stateLabel: "Unknown" },
};

export function connectorsPage(view: ConnectorsView): ConnectorsPage {
  const slots = view.slots
    .filter((slot) => slot.connectors.length > 0)
    .map((slot) => {
      const rows = slot.connectors.map(
        (connector): ConnectorRow => ({
          id: connector.id,
          name: connector.name,
          builtin: connector.builtin,
          ...STATES[connector.state],
          as: connector.state === "connected" ? connector.as : null,
          detail: connector.detail,
        }),
      );
      return { id: slot.id, title: slot.title, several: slot.several, connected: rows.filter((row) => row.tone === "good").length, rows };
    });
  return { slots, problems: view.problems, empty: slots.length === 0 };
}

/** One Slot as the phone lists it: a line that says how it stands, and its Connectors behind it. */
export interface SlotRow {
  id: string;
  title: string;
  /** Of the line and its mark. */
  tone: ConnectorTone;
  line: string;
  /** In the Slot's order, each with the problems that explain why it could not be read. */
  connectors: (ConnectorRow & { problem: string | null })[];
}

export interface ConnectorsPhone {
  rows: SlotRow[];
  /** The problems no unreadable Connector's row shows. */
  problems: string[];
}

function slotLine(rows: ConnectorRow[]): { tone: ConnectorTone; line: string } {
  // Unreadable is told before connected: it is the one state that asks for a fix.
  const unknown = rows.filter((row) => row.tone === "warn");
  if (unknown.length > 0) {
    const others = unknown.length > 1 ? ` and ${unknown.length - 1} more` : "";
    return { tone: "warn", line: `${unknown[0]!.name}${others} could not be read` };
  }
  const connected = rows.filter((row) => row.tone === "good");
  if (connected.length === 0) return { tone: "muted", line: "Not connected" };
  const [first] = connected;
  if (connected.length === 1 && first!.as !== null) return { tone: "good", line: `${first!.name} as ${first!.as}` };
  return { tone: "good", line: connected.map((row) => row.name).join(", ") };
}

/** Whether a problem names a Connector as a whole word, so "Slack" is not found in "Slackbot". */
function names(problem: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(problem);
}

export function connectorsPhone(page: ConnectorsPage): ConnectorsPhone {
  // Only a problem some row shows leaves the list, so none is ever lost.
  const shown = new Set<string>();
  // A broken config is the detail of every Connector, and its message may name one (`connectors/status.ts`): it is of none.
  const details = page.slots.flatMap((slot) => slot.rows.map((row) => row.detail));
  const own = page.problems.filter((problem) => details.filter((detail) => detail === problem).length < 2);
  const problemOf = (row: ConnectorRow): string | null => {
    if (row.tone !== "warn") return null;
    const told = own.filter((problem) => names(problem, row.name));
    for (const problem of told) shown.add(problem);
    return told.length > 0 ? told.join("\n") : null;
  };
  const rows = page.slots.map(
    (slot): SlotRow => ({
      id: slot.id,
      title: slot.title,
      ...slotLine(slot.rows),
      connectors: slot.rows.map((row) => ({ ...row, problem: problemOf(row) })),
    }),
  );
  return {
    rows: [...rows.filter((row) => row.tone === "warn"), ...rows.filter((row) => row.tone !== "warn")],
    problems: page.problems.filter((problem) => !shown.has(problem)),
  };
}
