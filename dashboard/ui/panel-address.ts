/**
 * The address of a ticket or a pull request (#862): any page that carries the
 * side panel takes `?ticket=<number>` or `?pull=<number>` and shows it, in the
 * panel where that fits and as a full-screen sheet where it does not. In a
 * project of several repositories `&repo=<key>` says whose pull request it is;
 * without it, it is the home repository's (#925). Pure:
 * `usePanelAddress` in `app.tsx` reads the router's address, hands it here and
 * writes the answer to the history.
 */
import { tabKey, type PanelState, type PanelTab } from "./side-panel-model";

/** A tab an address can name: one ticket or one pull request, not a list. */
export type AddressTab = Extract<PanelTab, { number: number }>;

const KINDS = ["ticket", "pull"] as const;

/** A positive whole number as the router parsed it from the query; null for anything else. */
function numberOf(value: unknown): number | null {
  // The router parses `5` to a number and leaves `007` or a very long one a string.
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (!/^[1-9]\d*$/.test(String(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** A repository's key as the router parsed it: one that is all digits arrives as a number. */
const repoOf = (value: unknown): { repo?: string } => {
  const repo = typeof value === "number" ? String(value) : value;
  return typeof repo === "string" && repo !== "" ? { repo } : {};
};

/** What the query names, or null. A ticket wins over a pull request when an address names both. */
export function addressTab(search: Readonly<Record<string, unknown>>): AddressTab | null {
  for (const kind of KINDS) {
    const number = numberOf(search[kind]);
    if (number !== null) return kind === "pull" ? { kind, number, ...repoOf(search.repo) } : { kind, number };
  }
  return null;
}

/** `href` (path, query and hash) naming `tab`, or nothing when it is null. The rest of the query stays. */
export function withAddressTab(href: string, tab: AddressTab | null): string {
  // Only a base for parsing: the result is a path again.
  const url = new URL(href, "http://dashboard");
  for (const kind of [...KINDS, "repo"]) url.searchParams.delete(kind);
  if (tab !== null) url.searchParams.set(tab.kind, String(tab.number));
  if (tab?.kind === "pull" && tab.repo !== undefined) url.searchParams.set("repo", tab.repo);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Whether the panel has `tab` in front. */
export function showsTab(state: PanelState, tab: AddressTab): boolean {
  const front = state.active === null ? undefined : state.tabs[state.active];
  return state.open && front !== undefined && tabKey(front) === tabKey(tab);
}
