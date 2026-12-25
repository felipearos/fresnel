/**
 * The Danger zone on a phone (#1038): what removing the project does, and the
 * button whose sheet asks before anything is sent.
 */
import { useLayoutEffect, useRef } from "react";
import { Loader2, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Said } from "./agent-setup";
import type { ProjectRemoval } from "./agents";
import { CommandNotice } from "./command";
import { DetailSheet } from "./detail-sheet";
import { TONE_TEXT } from "./shell-parts";
import { useDetailSheet } from "./use-detail-sheet";

/** It wraps: a project's name can be longer than the screen. */
const FOOT_BUTTON = "h-auto min-h-11 w-full whitespace-normal [overflow-wrap:anywhere]";

interface DangerPhoneProps {
  project: string;
  /** Whether the button shows. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** Held by the page: the sheet's content goes when it closes, and a send must not go with it. */
  removal: ProjectRemoval;
}

export function DangerPhone({ project, phone, removal }: DangerPhoneProps) {
  const sheet = useDetailSheet("settings-remove");
  const { isOpen } = sheet;
  const { busy, disabled, why, notice, forget, run } = removal;

  /** The last answer the open sheet showed. One that came after it closed is still news when it opens again. */
  const seen = useRef<Said | null>(null);
  const wasOpen = useRef(false);
  // Off `isOpen` and not the button: the browser's Forward opens the sheet too.
  useLayoutEffect(() => {
    const opens = isOpen && !wasOpen.current;
    wasOpen.current = isOpen;
    if (!isOpen || notice === null) return;
    if (opens && seen.current === notice) forget();
    else seen.current = notice;
  }, [isOpen, notice, forget]);

  const { onOpen, record } = sheet.row("project");
  return (
    <>
      {phone && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            Removes {project} from this dashboard. Its checkout, worktrees and repository stay as they are.
          </p>
          <Button type="button" variant="destructive" className="h-11 w-full" aria-haspopup="dialog" aria-expanded={isOpen} data-record={record} onClick={onOpen}>
            <Trash2 aria-hidden />
            Remove project
          </Button>
        </div>
      )}
      <DetailSheet sheet={sheet} find={() => project}>
        {(name) => ({
          title: `Remove ${name}?`,
          body: (
            <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
              <p>It leaves this dashboard. Its checkout, worktrees and repository stay as they are.</p>
              <p className="text-muted-foreground">Removal is refused while any of its agents runs.</p>
              {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
              <div role="status" className="space-y-3">
                {disabled && why !== null && <p className={TONE_TEXT.warn}>{why}</p>}
                {/* Not `Answer`, a status region itself: one in another speaks twice. */}
                {notice !== null &&
                  ("failure" in notice ? (
                    <div className={TONE_TEXT.bad}>
                      <CommandNotice error={notice.failure} />
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className={cn("font-medium", TONE_TEXT[notice.tone])}>{notice.title}</p>
                      <p className="whitespace-pre-wrap">{notice.detail}</p>
                    </div>
                  ))}
              </div>
            </div>
          ),
          foot: (
            <>
              <Button
                type="button"
                variant="destructive"
                className={FOOT_BUTTON}
                disabled={busy || disabled}
                onClick={() => {
                  forget();
                  void run();
                }}
              >
                {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Trash2 aria-hidden />}
                {busy ? `Removing ${name}…` : `Remove ${name}`}
              </Button>
              {/* Last, under the thumb: a second tap by accident then removes nothing. */}
              <Button type="button" variant="outline" className={FOOT_BUTTON} onClick={sheet.close}>
                Cancel
              </Button>
            </>
          ),
        })}
      </DetailSheet>
    </>
  );
}
