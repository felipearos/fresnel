/**
 * A project's Prompts on a phone (#1044): a row per fragment, the broken ones
 * first, and one per role's rendered prompt. A tap opens the text over the
 * full height of the screen. What a row says is decided in `prompts-model.ts`.
 */
import { CircleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { WarnLines } from "./phone-parts";
import { promptsPhone, type PromptRow } from "./prompts-model";
import { RecordRow } from "./record-row";
import { RowGroup, RowsLoading } from "./setting-row";
import { TONE_TEXT } from "./shell-parts";
import { useDetailSheet, type DetailSheetControl } from "./use-detail-sheet";
import { useProjectPrompts } from "./use-reads";

export function PromptsPhone({ phone, project, repo }: { /** Whether the rows show. The sheet stays either way, so a phone turned on its side keeps an open one. */ phone: boolean; project: string; repo?: string }) {
  const { read } = useProjectPrompts(project, repo);
  useOldData(oldDataOf(read));
  const sheet = useDetailSheet("settings-prompt");
  const model = read.state === "loading" || read.data === null ? null : promptsPhone(read.data);
  const find = (id: string): PromptRow | null | undefined => (model === null ? undefined : ([...model.fragments, ...model.renders].find((row) => row.id === id) ?? null));
  return (
    <>
      {phone && read.state === "error" && read.data === null && (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>The prompts could not be read</AlertTitle>
          <AlertDescription>
            <p className="whitespace-pre-wrap">{read.message}</p>
          </AlertDescription>
        </Alert>
      )}
      {phone && !(read.state === "error" && read.data === null) && (
        <div className="space-y-4">
          {model !== null && <WarnLines lines={model.problems} />}
          <PromptRows title="Fragments" rows={model?.fragments ?? null} count={3} none="The config names no prompt fragments." sheet={sheet} />
          <PromptRows title="Rendered prompt" rows={model?.renders ?? null} count={6} none="No role to render: the roster names no loops." sheet={sheet} />
        </div>
      )}
      <DetailSheet sheet={sheet} find={find}>
        {promptSheet}
      </DetailSheet>
    </>
  );
}

function PromptRows({ title, rows, count, none, sheet }: { title: string; /** Null while they are read. */ rows: readonly PromptRow[] | null; count: number; none: string; sheet: DetailSheetControl }) {
  return (
    <RowGroup title={title}>
      {rows === null ? (
        <RowsLoading count={count} />
      ) : rows.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">{none}</p>
      ) : (
        <ul aria-label={title} className="divide-y">
          {rows.map((row) => (
            <li key={row.id}>
              <RecordRow
                className="px-4"
                title={
                  <>
                    {row.title}
                    {row.path !== null && <span className="font-mono text-xs text-muted-foreground"> {row.path}</span>}
                  </>
                }
                // One line of it, for the page's length: the sheet has the whole message.
                second={row.broken !== null && <span className={cn("block truncate text-xs leading-5", TONE_TEXT.bad)}>{row.broken}</span>}
                {...sheet.row(row.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </RowGroup>
  );
}

/** The text as Markdown source: that is what the agent reads. */
function promptSheet({ title, path, broken, body }: PromptRow): SheetRecord {
  const head = (
    <>
      <span className="block">{title}</span>{" "}
      <span className={cn("block text-xs font-normal text-muted-foreground", path !== null && "font-mono")}>{path ?? "Rendered prompt"}</span>
    </>
  );
  if (body.kind !== "text") return { title: head, body: <p className={cn("text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", TONE_TEXT.bad)}>{broken}</p> };
  return {
    title: head,
    whole: true,
    body: (
      // A box that scrolls has to be reached by the keyboard too.
      <pre tabIndex={0} aria-label={title} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap outline-none [overflow-wrap:anywhere] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
        {body.text}
      </pre>
    ),
  };
}
