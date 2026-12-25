/**
 * The settings PRs on a phone (#1039): one row that says what waits, and the
 * sheet it opens, with every PR and the one restart they share. What the row
 * says and the order of the sheet are decided in `settings-suggestions-model.ts`.
 */
import { useId, useRef, useState } from "react";
import { Check, ExternalLink, GitPullRequest, Loader2, RotateCcw } from "lucide-react";

import type { RestartResult } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCommand } from "./command";
import { noticeText } from "./command-model";
import { DetailSheet } from "./detail-sheet";
import { readAnswer, settleResult } from "./form-draft-session";
import { InAppLink } from "./in-app-link";
import { RecordRow } from "./record-row";
import { restartLine, settingsPrsRow, settingsPrsSheetOrder, type SettingsPrItem } from "./settings-suggestions-model";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";

export interface LoopRestart {
  /** The restart command is not offered here. */
  disabled: boolean;
  /** The loop being restarted now. */
  busy: string | null;
  /** Each loop's answer in the last run, as they came. */
  lines: ReturnType<typeof restartLine>[];
  /** The PRs, by address, that the last run was for: a PR merged since then still waits for one. */
  applied: readonly string[];
  run: (loops: readonly string[], prs?: readonly string[]) => Promise<void>;
}

/** Restarts loops onto the merged config, for the wide strip and the phone's sheet. `reload` re-reads the settings after. */
export function useLoopRestart(project: string, reload: () => void): LoopRestart {
  const { disabled, send } = useCommand("/api/restart");
  const [busy, setBusy] = useState<string | null>(null);
  const [lines, setLines] = useState<LoopRestart["lines"]>([]);
  const [applied, setApplied] = useState<readonly string[]>([]);
  /** Off the state: a second tap can come before the page has drawn the first. */
  const running = useRef(false);

  const run = async (loops: readonly string[], prs: readonly string[] = []): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setLines([]);
    setApplied(prs);
    // One at a time, in order: each restart reads its own loop's checkout, and a stack of them at once is load nobody asked for.
    for (const loop of loops) {
      setBusy(loop);
      // To this project by name: the operator may open another one before the last loop is asked.
      const result = await send<unknown>({ loop, why: "restarted from Settings to apply a merged settings PR", confirm: true }, { project });
      const settled = settleResult(result, readAnswer<RestartResult>);
      // A cancelled send shows nothing; the loops after it are still asked.
      if (settled === null) continue;
      const line: ReturnType<typeof restartLine> = settled.ok ? restartLine(settled.answer) : { loop, tone: "bad", text: noticeText(settled.error) };
      setLines((current) => [...current, line]);
    }
    running.current = false;
    setBusy(null);
    // Re-read whatever the answers (#336): a refused or cancelled restart may still have landed.
    reload();
  };
  return { disabled, busy, lines, applied, run };
}

interface SettingsPrsPhoneProps {
  project: string;
  /** Whether the row shows. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** Held by the page, whose save bar makes way for it. */
  sheet: DetailSheetControl;
  /** Null while the settings are not read yet. */
  items: readonly SettingsPrItem[] | null;
  loops: readonly string[];
  /** Held by the page: the sheet's content goes when it closes, and a restart must not go with it. */
  restart: LoopRestart;
  /** Null where the page is read only. */
  onDismiss: ((url: string) => void) | null;
}

export function SettingsPrsPhone({ project, phone, sheet, items, loops, restart, onDismiss }: SettingsPrsPhoneProps) {
  const row = phone && items !== null ? settingsPrsRow(items) : null;
  return (
    <>
      {row !== null && (
        <RecordRow
          className={cn("rounded-md border", row.tone === "warn" && "border-status-warn/50 bg-status-warn/5")}
          leading={<GitPullRequest aria-hidden className={cn("size-4", TONE_TEXT[row.tone])} />}
          // One line: the sheet has it all, and a second one would push the page down.
          title={<span className="block truncate">{row.title}</span>}
          facts={[row.detail]}
          {...sheet.row("all")}
        />
      )}
      {/* Never null, even with none left: the answers of a restart are still to be read. */}
      <DetailSheet sheet={sheet} find={() => items ?? undefined}>
        {(shown) => {
          const merged = shown.filter((item) => item.stage === "merged").map((item) => item.url);
          // Under a PR merged since that run, its answers would read as if the loops had this one too.
          const lines = merged.every((url) => restart.applied.includes(url)) ? restart.lines : [];
          return {
            title: "Settings PRs",
            body: <PrsBody items={settingsPrsSheetOrder(shown)} lines={lines} onDismiss={onDismiss} />,
            foot: (restart.busy !== null || merged.length > 0) && <RestartFoot project={project} loops={loops} merged={merged} restart={restart} />,
          };
        }}
      </DetailSheet>
    </>
  );
}

function PrsBody({ items, lines, onDismiss }: { items: SettingsPrItem[]; lines: LoopRestart["lines"]; onDismiss: SettingsPrsPhoneProps["onDismiss"] }) {
  return (
    <div className="space-y-3">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No settings PR is waiting.</p>
      ) : (
        <ul className="divide-y" aria-label="Settings PRs">
          {items.map((item) => (
            <li key={item.url} className="flex items-center gap-3">
              <a
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 py-2 text-sm font-medium underline-offset-2 hover:underline"
                href={item.url}
                target="_blank"
                rel="noreferrer"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  #{item.number} {item.title}
                </span>
                <ExternalLink className="size-3 shrink-0" aria-hidden />
              </a>
              <span className={cn("shrink-0 text-xs", item.stage === "merged" ? TONE_TEXT.warn : TONE_TEXT.info)}>{item.stage === "merged" ? "Merged" : "Open"}</span>
              {item.stage === "merged" && onDismiss !== null && (
                // A height, not a least one: `phone.css` sets a lower least height in a sheet, and outranks this.
                <Button type="button" variant="ghost" className="h-11 shrink-0" onClick={() => onDismiss(item.url)}>
                  <Check aria-hidden />
                  Done
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
      <div role="status">
        {lines.length > 0 && (
          <ul className="space-y-1 text-xs [overflow-wrap:anywhere]" aria-label="Restart results">
            {lines.map((line) => (
              <li key={line.loop} className={TONE_TEXT[line.tone]}>
                {line.loop}: {line.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const FOOT_BUTTON = "min-h-11 w-full";

function RestartFoot({ project, loops, merged, restart }: { project: string; loops: readonly string[]; merged: readonly string[]; restart: LoopRestart }) {
  /** Here, not with the restart: a question left open is asked again when the sheet comes back. */
  const [armed, setArmed] = useState(false);
  const question = useId();

  // First: a restart on its way is told whatever has changed since it began.
  if (restart.busy !== null) {
    return (
      <Button type="button" variant="outline" className={FOOT_BUTTON} disabled>
        <Loader2 aria-hidden className="animate-spin" />
        Restarting {restart.busy}…
      </Button>
    );
  }
  if (restart.disabled) {
    return (
      <Button variant="outline" className={FOOT_BUTTON} asChild>
        <InAppLink href={`/p/${encodeURIComponent(project)}/`}>
          <RotateCcw aria-hidden />
          Restart from Agents
        </InAppLink>
      </Button>
    );
  }
  if (loops.length === 0) {
    return <p className="text-xs text-muted-foreground">No loop is running: each reads the new config when it next starts.</p>;
  }
  if (!armed) {
    return (
      <Button type="button" className={FOOT_BUTTON} onClick={() => setArmed(true)}>
        <RotateCcw aria-hidden />
        {loops.length === 1 ? `Restart ${loops[0]}` : `Restart ${loops.length} loops`}
      </Button>
    );
  }
  return (
    <>
      {/* It scrolls when the loops are many: the buttons must stay on a low screen. */}
      <p id={question} className="max-h-32 w-full overflow-y-auto overscroll-contain text-xs [overflow-wrap:anywhere]">
        Restart {loops.join(", ")}? Each stops at its next iteration boundary and starts again on the merged config.
      </p>
      <Button
        type="button"
        variant="destructive"
        className={FOOT_BUTTON}
        onClick={() => {
          setArmed(false);
          void restart.run(loops, merged);
        }}
      >
        <RotateCcw aria-hidden />
        Confirm restart
      </Button>
      {/* Last, where the first tap was: a second one by accident then restarts nothing. */}
      <Button type="button" variant="outline" className={FOOT_BUTTON} autoFocus aria-describedby={question} onClick={() => setArmed(false)}>
        Cancel
      </Button>
    </>
  );
}
