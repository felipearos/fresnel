/**
 * A ticket or PR number that opens in the project side panel. A plain click
 * shows it in the panel; Ctrl+click (⌘ on a Mac), like any modified click,
 * is left to the browser and opens the tracker's page; a right click offers
 * both, each with its key, like a small command menu.
 *
 * Only a project page that can show the panel provides an opener
 * (`PanelOpenerContext`); everywhere else the number is the plain link out it
 * always was.
 */
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { ExternalLink, MousePointerClick, PanelRight } from "lucide-react";

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { isPlainClick } from "./in-app-link";
import { trackerKind } from "./issue-link";
import type { PanelTab } from "./side-panel-model";

/** Opens a ticket or PR tab in the side panel; null where the page cannot show the panel. */
export const PanelOpenerContext = createContext<((tab: PanelTab) => void) | null>(null);

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The modifier that opens a link out: ⌘ on a Mac, Ctrl elsewhere. */
export const OPEN_OUT_KEY = isMac ? "⌘" : "Ctrl";

const TRACKER_WORD = { github: "GitHub", linear: "Linear", jira: "Jira", local: "the tracker" } as const;

/** Where the page's ticket links lead, for the menu's "Open in …". */
export const trackerWord = (): string => TRACKER_WORD[trackerKind()];

export function PanelLink({
  href,
  tab,
  where,
  className,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<"a">, "href"> & {
  /** The tracker's or GitHub's page for the number. */
  href: string;
  tab: Extract<PanelTab, { number: number }>;
  /** Where `href` leads, for the menu: "GitHub", "Linear", "Jira". */
  where: string;
  children: ReactNode;
}) {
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
          className={cn("cursor-pointer", className)}
          onClick={(event) => {
            onClick?.(event);
            if (event.defaultPrevented) return;
            // A modified click keeps the browser's own meaning: open the page.
            if (!isPlainClick(event)) return;
            event.preventDefault();
            event.stopPropagation();
            openInPanel(tab);
          }}
        >
          {children}
        </a>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-52 p-1">
        <ContextMenuItem className="py-1.5 text-[13px] tracking-normal normal-case" onSelect={() => openInPanel(tab)}>
          <PanelRight />
          Open in side panel
          <Shortcut />
        </ContextMenuItem>
        <ContextMenuItem className="py-1.5 text-[13px] tracking-normal normal-case" onSelect={openOut}>
          <ExternalLink />
          Open in {where}
          <Shortcut modifier={OPEN_OUT_KEY} />
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A click, with its modifier when it has one: `Ctrl` then a mouse, kept small like a menu's key hint. */
function Shortcut({ modifier }: { modifier?: string }) {
  return (
    <ContextMenuShortcut className="flex items-center gap-1 tracking-normal" aria-label={modifier ? `${modifier} click` : "click"}>
      {modifier && <kbd className="rounded-sm bg-muted px-1 font-sans text-[10px] leading-4 text-muted-foreground">{modifier}</kbd>}
      <MousePointerClick className="size-3 text-muted-foreground" aria-hidden />
    </ContextMenuShortcut>
  );
}
