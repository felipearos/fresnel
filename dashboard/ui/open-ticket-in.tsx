/**
 * **Open in**, in a ticket's header: the ticket as a new thread in T3 Code, or
 * in an app a plugin on this machine opens it in.
 *
 * T3 Code is a link, so it opens on whichever machine shows the page. The
 * others are asked for when the menu opens, since each is a process run, and
 * only on the local dashboard: they open on the machine it runs on. The ticket
 * on a phone (`ticket-phone.tsx`) does not draw this menu.
 */
import { useRef } from "react";
import { AppWindow, ChevronDown, LoaderCircle } from "lucide-react";

import type { TicketOpenerView, TicketOpenResult } from "../contracts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useCommand } from "./command";
import { noticeText } from "./command-model";
import { t3Link } from "./open-ticket-in-model";
import { toast } from "./toast";
import { useTicketOpeners } from "./use-reads";

const OPEN_ROUTE = "/api/ticket/open";

/** T3 Code's own wordmark (T3 Tools, Inc.), used only to name the app the link opens. */
const T3_MARK = {
  viewBox: "15.5309 37 94.3941 56.96",
  path: "M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832 93.96 78.9653 93.4533 75.1253 92.44C71.2853 91.3733 68.032 89.88 65.3653 87.96L70.4053 78.04C72.5386 79.5867 75.0186 80.8133 77.8453 81.72C80.672 82.6267 83.5253 83.08 86.4053 83.08C89.6586 83.08 92.2186 82.44 94.0853 81.16C95.952 79.88 96.8853 78.12 96.8853 75.88C96.8853 73.7467 96.0586 72.0667 94.4053 70.84C92.752 69.6133 90.0853 69 86.4053 69H80.4853V60.44L96.0853 42.76L97.5253 47.4H68.1653V37H107.365V45.4L91.8453 63.08L85.2853 59.32H89.0453C95.9253 59.32 101.125 60.8667 104.645 63.96C108.165 67.0533 109.925 71.0267 109.925 75.88C109.925 79.0267 109.099 81.9867 107.445 84.76C105.792 87.48 103.259 89.6933 99.8453 91.4C96.432 93.1067 92.0586 93.96 86.7253 93.96Z",
};

export function OpenTicketIn({
  project,
  number,
  ticket,
  repoUrl,
}: {
  project: string;
  number: number;
  ticket: { ref: string; title: string; url: string };
  /** The repository the ticket is built in; null when nobody can tell. */
  repoUrl: string | null;
}) {
  const { disabled, pending, send } = useCommand(OPEN_ROUTE);
  /** Off the state: a second click comes before the page has drawn the first. */
  const sending = useRef(false);

  const openWith = async (opener: TicketOpenerView) => {
    if (sending.current) return;
    sending.current = true;
    const answer = await send<TicketOpenResult>({ number, opener: opener.id }, { project });
    sending.current = false;
    const problem = answer.ok ? (answer.value === null ? "The dashboard gave no answer." : answer.value.problem) : noticeText(answer.error);
    const key = `open-ticket-${opener.id}-${number}`;
    if (problem === null) toast({ tone: "success", title: `${ticket.ref} is open in ${opener.title}`, key });
    else toast({ tone: "error", title: `${ticket.ref} did not open in ${opener.title}`, description: problem, key });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-muted-foreground" aria-busy={pending}>
          {pending ? "Opening…" : "Open in"}
          {pending ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : <ChevronDown className="size-3" aria-hidden />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem asChild>
          <a href={t3Link(ticket, repoUrl)}>
            <Mark mark={T3_MARK} />
            T3 Code
          </a>
        </DropdownMenuItem>
        {!disabled && <Openers project={project} pending={pending} onPick={openWith} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Mark({ mark }: { mark: NonNullable<TicketOpenerView["mark"]> }) {
  return (
    <svg viewBox={mark.viewBox} fill="currentColor" aria-hidden>
      <path d={mark.path} />
    </svg>
  );
}

/** Mounted with the open menu, so the apps are looked for only then. */
function Openers({ project, pending, onPick }: { project: string; pending: boolean; onPick: (opener: TicketOpenerView) => void }) {
  const { read } = useTicketOpeners(project);
  if (read.state === "loading") return <DropdownMenuItem disabled>Looking for other apps…</DropdownMenuItem>;
  if (read.data === null || read.data.problem !== null) return <DropdownMenuItem disabled>Other apps could not be read</DropdownMenuItem>;
  return read.data.openers.map((opener) => (
    <DropdownMenuItem key={opener.id} disabled={pending} onSelect={() => onPick(opener)}>
      {opener.mark === null ? <AppWindow aria-hidden /> : <Mark mark={opener.mark} />}
      {opener.title}
    </DropdownMenuItem>
  ));
}
