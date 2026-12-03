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
