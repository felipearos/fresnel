/**
 * A ticket or PR number that opens in the project side panel. A plain click
 * shows it in the panel; Ctrl+click (⌘ on a Mac), like any modified click,
 * is left to the browser and opens the tracker's page; a right click offers
 * both, each with its key, like a small command menu.
 *
 * Where the panel does not fit, as on a phone, the same opener shows the
 * ticket or PR as a full-screen sheet instead (#862). Only a project page that
 * carries the panel provides one (`PanelOpenerContext`); everywhere else the
 * number is the plain link out it always was.
 */
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { ExternalLink, MousePointerClick, PanelRight } from "lucide-react";

import type { TrackerLinkView } from "../contracts";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { isPlainClick } from "./in-app-link";
import { trackerKind } from "./issue-link";
import type { AddressTab } from "./panel-address";

/** Opens a ticket or PR in the side panel or the sheet; null where the page carries neither. */
export const PanelOpenerContext = createContext<((tab: AddressTab, how?: OpenHow) => void) | null>(null);

export interface OpenHow {
  /** Closes the detail sheet the number was in, so that closing the ticket shows the page's list. */
  leavesSheet?: boolean;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The modifier that opens a link out: ⌘ on a Mac, Ctrl elsewhere. */
export const OPEN_OUT_KEY = isMac ? "⌘" : "Ctrl";

const TRACKER_WORD = { github: "GitHub", linear: "Linear", jira: "Jira", local: "the tracker" } as const;

/** Where the number's page is, in a word: a PR is always GitHub's. */
export const whereOf = (tab: AddressTab, kind: TrackerLinkView["kind"] = trackerKind()): string => (tab.kind === "pull" ? "GitHub" : TRACKER_WORD[kind]);

const ITEM = "py-1.5 text-[13px] tracking-normal normal-case";

export function PanelLink({
  href,
  tab,
  leavesSheet,
  className,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<"a">, "href"> & {
  /** The tracker's or GitHub's page for the number. */
  href: string;
  tab: AddressTab;
  children: ReactNode;
} & OpenHow) {
  // The rest (a ref and the hover props) come from a tooltip's trigger wrapping this link.
  const openInPanel = useContext(PanelOpenerContext);
  if (openInPanel === null) {
    return (
      <a {...props} href={href} target="_blank" rel="noreferrer" className={className} onClick={onClick}>
        {children}
      </a>
    );
  }
  const openOut = () => window.open(href, "_blank", "noopener,noreferrer");
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <a
          {...props}
          href={href}
          target="_blank"
          rel="noreferrer"
          className={className}
          onClick={(event) => {
            onClick?.(event);
            if (event.defaultPrevented) return;
            // A modified click keeps the browser's own meaning: open the page.
            if (!isPlainClick(event)) return;
            event.preventDefault();
            event.stopPropagation();
            openInPanel(tab, { leavesSheet });
          }}
        >
          {children}
        </a>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-52 p-1">
        <ContextMenuItem className={ITEM} onSelect={() => openInPanel(tab, { leavesSheet })}>
          <PanelRight />
          Open here
          <Shortcut />
        </ContextMenuItem>
        <ContextMenuItem className={ITEM} onSelect={openOut}>
          <ExternalLink />
          Open in {whereOf(tab)}
          <Shortcut modifier={OPEN_OUT_KEY} />
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A click, with its modifier when it has one: `Ctrl` then a mouse, kept small like a menu's key hint. */
function Shortcut({ modifier }: { modifier?: string }) {
  return (
    <ContextMenuShortcut className="flex items-center gap-1 tracking-normal">
      <span className="sr-only">{modifier ? `${modifier} click` : "click"}</span>
      {modifier && <kbd aria-hidden className="rounded-sm bg-muted px-1 font-sans text-[10px] leading-4 text-muted-foreground">{modifier}</kbd>}
      <MousePointerClick className="size-3 text-muted-foreground" aria-hidden />
    </ContextMenuShortcut>
  );
}
