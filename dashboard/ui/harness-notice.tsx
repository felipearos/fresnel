/**
 * The strip that says the harness the loops run is missing merged changes, or
 * that a loop needs a restart to pick an update up (#941). One line, which
 * opens to what is missing and the command that updates it. It only tells:
 * updating stays with the operator. About the host, so it is the same on
 * every page; the words are `harness-notice-model.ts`'s.
 */
import { ChevronRight, TriangleAlert } from "lucide-react";

import { CopyButton } from "@/components/copy-button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { dataOf } from "./full-lists-model";
import { harnessNotice, type HarnessCheckoutNotice, type HarnessLoop } from "./harness-notice-model";
import { ONE_LINE } from "./page-frame";
import { useNow } from "./side-panel";
import { useHarnessVersion, useTimeFormat } from "./use-reads";

function LoopNames({ text, loops }: { text: string; loops: HarnessLoop[] }) {
  return (
    <div>
      <p>{text}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {loops.map(({ project, loop }) => (
          <li key={`${project}\n${loop}`}>
            <span className="font-medium">{loop}</span> <span className="text-muted-foreground">in {project}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Checkout({ checkout }: { checkout: HarnessCheckoutNotice }) {
  const { path, status, subjects, more, update, old, unsure } = checkout;
  return (
    <section aria-label={path} className="space-y-2">
      <div>
        <p className="font-mono">{path}</p>
        <p className="text-muted-foreground">{status}</p>
      </div>
      {subjects.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5">
          {/* By place: two changes can have the same subject. */}
          {subjects.map((subject, index) => (
            <li key={index}>{subject === "" ? "(no subject)" : subject}</li>
          ))}
          {more !== null && <li className="list-none text-muted-foreground">{more}</li>}
        </ul>
      )}
      {update !== null &&
        ("why" in update ? (
          <p>{update.why}</p>
        ) : (
          <div>
            <p>{update.lead}</p>
            <div className="mt-1 flex w-fit max-w-full items-center gap-1 rounded-md border bg-background/60 py-0.5 pr-1 pl-2">
              {/* Scrolls inside its own box, so a long path never widens the page. */}
              <code className="min-w-0 overflow-x-auto py-1 font-mono whitespace-pre">{update.command}</code>
              <CopyButton text={update.command} label="Copy update command" className="shrink-0 max-md:size-8" />
            </div>
          </div>
        ))}
      {old !== null && <LoopNames {...old} />}
      {unsure !== null && <LoopNames {...unsure} />}
    </section>
  );
}

export function HarnessNotice() {
  // A failed poll keeps the last reading, and so the notice.
  const view = dataOf(useHarnessVersion().read);
  const notice = harnessNotice(view, useNow());
  const tf = useTimeFormat();
  if (notice === null) return null;
  return (
    // Not sticky, unlike the sleep banner: two sticky strips would cover each other.
    <Collapsible asChild>
      <section
        aria-label="Harness version"
        data-harness-notice
        className="border-b border-status-warn/30 bg-status-warn/[0.08] text-xs [overflow-wrap:anywhere]"
      >
        <CollapsibleTrigger className={cn("group flex w-full cursor-pointer items-center gap-2 px-4 py-1.5 text-left text-foreground hover:bg-status-warn/[0.06] max-md:data-[state=open]:py-1.5", ONE_LINE)}>
          <TriangleAlert className="size-3.5 shrink-0 text-status-warn" aria-hidden />
          {/* One line on a phone, all of it once open. */}
          <span className="min-w-0 max-md:group-data-[state=closed]:truncate">{notice.line}</span>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 px-4 pt-1 pb-3 md:pl-9.5">
          {notice.problem !== null && <p>{notice.problem}</p>}
          {notice.checkouts.map((checkout) => (
            <Checkout key={checkout.path} checkout={checkout} />
          ))}
          {notice.loops !== null && <p>{notice.loops}</p>}
          {view?.readAt != null && <p className="text-muted-foreground">Checked {tf.dayTime(view.readAt)}. An update or a restart can take 10 minutes to show here.</p>}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
