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
import { ChevronDown, LoaderCircle } from "lucide-react";

import type { TicketOpenerView, TicketOpenResult } from "../contracts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useCommand } from "./command";
import { noticeText } from "./command-model";
import { AppMark } from "./app-mark";
import { T3_MARK, t3Link } from "./open-ticket-in-model";
import { toast } from "./toast";
import { useTicketOpeners } from "./use-reads";

const OPEN_ROUTE = "/api/ticket/open";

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
            <AppMark mark={T3_MARK} />
            T3 Code
          </a>
        </DropdownMenuItem>
        {!disabled && <Openers project={project} pending={pending} onPick={openWith} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Mounted with the open menu, so the apps are looked for only then. */
function Openers({ project, pending, onPick }: { project: string; pending: boolean; onPick: (opener: TicketOpenerView) => void }) {
  const { read } = useTicketOpeners(project);
  if (read.state === "loading") return <DropdownMenuItem disabled>Looking for other apps…</DropdownMenuItem>;
  if (read.data === null || read.data.problem !== null) return <DropdownMenuItem disabled>Other apps could not be read</DropdownMenuItem>;
  return read.data.openers.map((opener) => (
    <DropdownMenuItem key={opener.id} disabled={pending} onSelect={() => onPick(opener)}>
      <AppMark mark={opener.mark} />
      {opener.title}
    </DropdownMenuItem>
  ));
}
