/**
 * A project's unsent settings on a phone (#1039): one row above the bottom bar
 * that counts them, or leads to what is wrong with them, and the sheet that
 * reviews them and sends them as one PR.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { GitPullRequest, Loader2, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ActionBar } from "./bottom-bar";
import { DetailSheet } from "./detail-sheet";
import { fieldSettingsSection, type ChangeRow, type FieldProblem } from "./settings-form-model";
import { ChangeLines, FieldError, SentText, TooLongNote, type Sent } from "./settings-save-parts";
import type { ProjectSectionId } from "./settings-sections";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";

/** The one record of the review sheet: the whole draft. */
const DRAFT = "draft";

const changes = (count: number): string => (count === 1 ? "1 change" : `${count} changes`);

/** Brings the first problem of the draft on screen to the middle of it, with the focus. A setting that is a row opens its sheet. */
function goToFirstProblem(): void {
  const row = document.querySelector<HTMLElement>("[data-draft-rows] [data-setting-problem]");
  if (row !== null) {
    row.scrollIntoView({ block: "center" });
    // The mark is on the row itself, or on the item that holds it.
    (row instanceof HTMLButtonElement ? row : row.querySelector("button"))?.click();
    return;
  }
  // Only the draft's own fields: another form of the page can be wrong too, and does not hold this up.
  const found = document.querySelector<HTMLElement>('[data-draft-fields] :is([aria-invalid="true"], [data-field-error])');
  if (found === null) return;
  // A list of problems names its field; one about no single field is the place itself.
  const field = document.getElementById(found.dataset.fieldError ?? "") ?? found;
  field.scrollIntoView({ block: "center" });
  field.focus({ preventScroll: true });
  if (document.activeElement === field) return;
  field.setAttribute("tabindex", "-1");
  field.focus({ preventScroll: true });
}

/** Goes to the draft's first problem, on another section when this one has none; null when no field has one. */
function useProblemJump(project: string, section: ProjectSectionId, problems: readonly FieldProblem[]): (() => void) | null {
  const router = useRouter();
  /** The section being gone to, whose fields are not drawn yet. */
  const [going, setGoing] = useState<ProjectSectionId | null>(null);
  useEffect(() => {
    if (going !== section) return;
    setGoing(null);
    goToFirstProblem();
  }, [going, section]);

  const on = problems.map((problem) => fieldSettingsSection(problem.field)).filter((each) => each !== null);
  const target = on.find((each) => each === section) ?? on[0];
  const jump = useCallback(() => {
    if (target === undefined) return;
    if (target === section) {
      goToFirstProblem();
      return;
    }
    setGoing(target);
    // Not to the top: the problem's own place is where the page goes.
    const options = { href: `/p/${encodeURIComponent(project)}/settings/${target}`, resetScroll: false };
    // A built string is no typed route, as in `usePanelAddress`.
    void router.navigate(options as unknown as Parameters<typeof router.navigate>[0]);
  }, [router, project, section, target]);
  return target === undefined ? null : jump;
}

interface SettingsSaveBarProps {
  project: string;
  section: ProjectSectionId;
  /** The review, which the bar opens. */
  sheet: DetailSheetControl;
  /** Whether the draft holds something to send. */
  edit: boolean;
  count: number;
  problems: readonly FieldProblem[];
  /** Too long to relay from the remote page. */
  tooLong: boolean;
  sent: Sent | null;
  onDismiss: () => void;
}

export function SettingsSaveBar({ project, section, sheet, edit, count, problems, tooLong, sent, onDismiss }: SettingsSaveBarProps) {
  const jump = useProblemJump(project, section, problems);
  const { onOpen, record } = sheet.row(DRAFT);
  if (sent !== null) {
    return (
      <ActionBar label="Unsent settings">
        {/* The record's mark: the sheet that sent it gives the focus back here, so a screen reader reads the answer. */}
        <div data-save-bar data-record={record} tabIndex={-1} className="flex min-w-0 flex-1 items-start gap-2 outline-none">
          <div role="status" className="max-h-[40dvh] min-w-0 flex-1 self-center overflow-y-auto overscroll-contain text-xs [overflow-wrap:anywhere]">
            <SentText sent={sent} />
          </div>
          <Button type="button" variant="ghost" className="size-11 shrink-0" aria-label="Dismiss" onClick={onDismiss}>
            <X aria-hidden />
          </Button>
        </div>
      </ActionBar>
    );
  }
  if (!edit) return null;
  const loose = problems.filter((problem) => problem.field.kind === "other");
  const blocked = problems.length > 0 || tooLong;
  const fix = problems.length === 1 ? "Fix 1 problem" : `Fix ${problems.length} problems`;
  return (
    <ActionBar label="Unsent settings">
      <div data-save-bar className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          {problems.length === 0 ? (
            <span className="text-sm font-medium text-status-warn">{changes(count)}</span>
          ) : jump === null ? (
            // No field to go to: the problem itself is under the row.
            <span className={cn("text-sm font-medium", TONE_TEXT.bad)}>{fix}</span>
          ) : (
            <Button type="button" variant="ghost" className={cn("-ml-2 h-11 px-2 underline underline-offset-2", TONE_TEXT.bad)} onClick={jump}>
              {fix}
            </Button>
          )}
          <div className="flex shrink-0 items-center gap-1">
            {/* The review holds Discard all, and a draft that cannot be sent must not be one that cannot be dropped. */}
            {blocked && (
              <Button type="button" variant="ghost" className="size-11" aria-label="Discard changes" data-record={record} onClick={onOpen}>
                <Trash2 aria-hidden />
              </Button>
            )}
            <Button type="button" className="h-11" disabled={blocked} data-record={blocked ? undefined : record} onClick={onOpen}>
              {/* Its room goes to the button beside it on the narrowest phone. */}
              {!blocked && <GitPullRequest aria-hidden />}
              Review and open PR
            </Button>
          </div>
        </div>
        {tooLong && <TooLongNote />}
        {loose.length > 0 && (
          <div className="max-h-32 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
            <FieldError problems={loose.map((problem) => problem.text)} />
          </div>
        )}
      </div>
    </ActionBar>
  );
}

interface SettingsReviewSheetProps {
  sheet: DetailSheetControl;
  /** Null while the settings are not read yet. */
  rows: readonly ChangeRow[] | null;
  count: number;
  /** The branch the PR is against. */
  base: string;
  pending: boolean;
  /** The draft has a problem or is too long: it can be read and discarded here, not sent. */
  blocked: boolean;
  /** Relayed from the remote page and not yet taken by the machine. */
  queued: boolean;
  onDiscard: () => void;
  onConfirm: () => void;
}

export function SettingsReviewSheet({ sheet, rows, count, base, pending, blocked, queued, onDiscard, onConfirm }: SettingsReviewSheetProps) {
  return (
    <DetailSheet sheet={sheet} find={() => rows ?? undefined}>
      {(shown) => ({
        title: "Open one config PR",
        body: (
          <div className="space-y-4">
            {shown.length > 0 && (
              <DiscardAll
                count={count}
                disabled={pending}
                onDiscard={() => {
                  onDiscard();
                  sheet.close();
                }}
              />
            )}
            <p className="text-sm text-muted-foreground">
              Against <span className="font-mono [overflow-wrap:anywhere]">{base}</span>. It applies once the PR is merged and the loops are restarted.
            </p>
            {shown.length === 0 ? (
              <p className="text-sm">Nothing to send.</p>
            ) : (
              <div className="space-y-3">
                <ChangeLines rows={shown} />
              </div>
            )}
            {queued && (
              <p role="status" className={cn("flex items-center gap-1.5 text-xs", TONE_TEXT.warn)}>
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                Queued: waiting for the machine to open the PR…
              </p>
            )}
          </div>
        ),
        foot: (
          <Button type="button" className="h-auto min-h-11 w-full whitespace-normal [overflow-wrap:anywhere]" disabled={pending || blocked || shown.length === 0} onClick={onConfirm}>
            <GitPullRequest aria-hidden />
            {pending ? "Opening…" : `Open PR against ${base}`}
          </Button>
        ),
      })}
    </DetailSheet>
  );
}

/** Away from the button that sends, and asked first: what it throws away was typed by hand. */
function DiscardAll({ count, disabled, onDiscard }: { count: number; disabled: boolean; onDiscard: () => void }) {
  const [armed, setArmed] = useState(false);
  const question = useId();
  return (
    <div className="border-b pb-3">
      {armed ? (
        <>
          <p id={question} className="text-sm">
            Discard {changes(count)}? {count === 1 ? "It was" : "They were"} not sent.
          </p>
          <div className="mt-2 flex gap-2">
            {/* First, where Discard all was: a second tap by accident then loses nothing. The focus stays in the sheet too. */}
            <Button type="button" variant="outline" className="h-11 flex-1" autoFocus aria-describedby={question} onClick={() => setArmed(false)}>
              Keep them
            </Button>
            <Button type="button" variant="destructive" className="h-11 flex-1" disabled={disabled} onClick={onDiscard}>
              Discard all
            </Button>
          </div>
        </>
      ) : (
        <Button type="button" variant="outline" className={cn("h-11", TONE_TEXT.bad)} disabled={disabled} onClick={() => setArmed(true)}>
          <Trash2 aria-hidden />
          Discard all
        </Button>
      )}
    </div>
  );
}
