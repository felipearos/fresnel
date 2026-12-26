/**
 * The Connectors page (#159): the project's Connectors, Slot by Slot — the
 * issue tracker, error monitoring, deploys, CI, chat and secrets — and whether each is connected.
 *
 * The Add connector modal (`add-connector.tsx`, #160) connects one: its
 * token goes into the host connector store and, when the project's config
 * does not read it yet, a setup PR opens; a connected one disconnects the
 * same two ways back. Its Create with agent card (#167) opens a fresh agent
 * chat here, which writes a Custom connector. A phone lists the Slots as rows
 * (`connectors-phone.tsx`, #1044). Every decision is in `connectors-model.ts` and
 * `add-connector-model.ts`; this file only draws.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CircleCheck, Plus, RotateCw, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { AddConnectorDialog, type CreateWithAgentStart } from "./add-connector";
import { isRemote } from "./api";
import { ChatSheet, TalkButton, useCreateChat } from "./chat";
import type { TalkState } from "./chat-model";
import { ConnectorMark } from "./connector-marks";
import { ConnectorsSheet, SlotRows } from "./connectors-phone";
import { connectorsPage, type ConnectorRow } from "./connectors-model";
import { Quiet } from "./label";
import { Loading, SkeletonCard } from "./loading";
import { PageProse, useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { LOCAL_ONLY } from "./remote-model";
import { useDetailSheet } from "./use-detail-sheet";
import { useConnectors } from "./use-reads";

const TOKENS = "Tokens are kept on this machine, for this project only.";

function State({ row }: { row: ConnectorRow }) {
  if (row.tone === "good") {
    return (
      <span className="flex items-center gap-1 text-xs text-status-good">
        <CircleCheck className="size-3.5 shrink-0" aria-hidden />
        {row.stateLabel}
        {row.as !== null && <span className="text-muted-foreground">as <span className="font-mono">{row.as}</span></span>}
      </span>
    );
  }
  if (row.tone === "warn") {
    return (
      <span className="flex items-center gap-1 text-xs text-status-warn">
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
        {row.stateLabel}
      </span>
    );
  }
  return <span className="text-xs text-muted-foreground">{row.stateLabel}</span>;
}

function Row({ row }: { row: ConnectorRow }) {
  return (
    <li className="space-y-1 py-2.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ConnectorMark id={row.id} className="size-4 shrink-0" />
        <span className="text-sm">{row.name}</span>
        {row.builtin && (
          <Badge variant="outline" className="text-[11px]">
            Built in
          </Badge>
        )}
        <span className="ml-auto">
          <State row={row} />
        </span>
      </div>
      {row.detail !== "" && <p className="pl-6 text-xs text-muted-foreground">{row.detail}</p>}
    </li>
  );
}

/**
 * One Create with agent chat (#167). It is keyed by its press, so every press
 * mounts a fresh one and so a fresh session; it opens on mount. Closing the
 * sheet keeps the chat, and its button beside the page's actions reopens it
 * and says whether its agent is answering. The next press, or leaving the
 * page, unmounts it, which ends the chat (`useCreateChat`). `onStatus` tells
 * the page how it stands, so a press can ask before ending a running one.
 * The button goes in `spot`: the phone has it somewhere else, and a phone
 * turned on its side would end a chat that moved with it.
 */
function CreateChat({ start, spot, onStatus }: { start: CreateWithAgentStart; spot: HTMLElement | null; onStatus: (status: TalkState) => void }) {
  const { open, setOpen, chat, status } = useCreateChat({ app: start.app, slot: start.slot });
  useEffect(() => setOpen(true), [setOpen]);
  useEffect(() => onStatus(status), [onStatus, status]);
  return (
    <>
      {spot !== null && createPortal(<TalkButton label={start.title} status={status} onClick={() => setOpen(true)} className="max-md:min-h-11 max-md:w-full" />, spot)}
      <ChatSheet chat={chat} create={start} live={false} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function ConnectorsPage() {
  // The remote dashboard does not relay this read: it is read on the machine running the loops.
  if (isRemote()) return <Quiet>{LOCAL_ONLY}</Quiet>;
  return <ConnectorsList />;
}

/**
 * `GET /api/connectors` through the shared Query layer: on mount, a minute
 * after each read settles (`connectorsRead` in `reads.ts`), and on Refresh,
 * as the Labels page reads. A Connector changes when an operator sets one up,
 * not every five seconds. An error after a good read keeps it on screen.
 */
function ConnectorsList() {
  const phone = useIsMobile();
  const { read, refresh, busy } = useConnectors();
  useOldData(oldDataOf(read));
  const sheet = useDetailSheet("connectors");
  const [adding, setAdding] = useState(false);
  // The started Create with agent chat, with a fresh key per press.
  const [creating, setCreating] = useState<(CreateWithAgentStart & { key: number }) | null>(null);
  const [chatSpot, setChatSpot] = useState<HTMLElement | null>(null);
  const presses = useRef(0);
  // How the current Create chat stands; a ref, as only the next press reads it.
  const createStatus = useRef<TalkState>("none");
  const onCreateStatus = useCallback((status: TalkState) => {
    createStatus.current = status;
  }, []);
  const createWithAgent = (start: CreateWithAgentStart) => {
    // A new press ends the chat it replaces; one whose agent is mid-answer is
    // ended only when the operator says so.
    if (creating !== null && createStatus.current === "answering" && !window.confirm(`End the running ${creating.title} chat and start a new one?`)) return;
    createStatus.current = "none";
    presses.current += 1;
    setCreating({ ...start, key: presses.current });
  };
  const loading = read.state === "loading";
  const view = loading ? null : read.data;
  // Not loading and no data can only be a first read that failed.
  if (!loading && view === null) {
    const why = read.state === "error" ? read.message : "no answer";
    return <Quiet>The Connectors could not be read ({why}). They are read on the machine running the loops.</Quiet>;
  }
  const stale = read.state === "error" ? read.message : null;
  // `null` only while the first read is out: the intro and the buttons draw
  // at once, the Slot cards as placeholders. Add connector waits for the
  // read, since its modal lists what this project already has.
  const page = view === null ? null : connectorsPage(view);
  return (
    <div className="space-y-4">
      {phone ? (
        <>
          <PageProse text={TOKENS} />
          <SlotRows view={view} sheet={sheet} chat={creating !== null && <div ref={setChatSpot} />} />
        </>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <PageProse className="text-xs text-muted-foreground" text={TOKENS} />
            {creating !== null && <span ref={setChatSpot} className="ml-auto" />}
            <Button size="sm" variant="outline" className={creating === null ? "ml-auto" : undefined} disabled={view === null} onClick={() => setAdding(true)}>
              <Plus className="size-3.5" />
              Add connector
            </Button>
            <Button size="sm" variant="outline" disabled={busy || loading} onClick={refresh}>
              <RotateCw className="size-3.5" />
              Refresh
            </Button>
          </div>
          {stale !== null && <p className="text-xs text-status-warn">The last refresh failed ({stale}); these are the Connectors from the read before it.</p>}
          {page === null && <SlotCardsPlaceholder />}
          {page !== null && page.problems.length > 0 && (
            <Alert className="bg-transparent">
              <TriangleAlert />
              <AlertTitle>Some Connectors could not be read</AlertTitle>
              <AlertDescription>
                {page.problems.map((problem) => (
                  <p key={problem} className="text-xs">
                    {problem}
                  </p>
                ))}
              </AlertDescription>
            </Alert>
          )}
          {page !== null && page.empty && page.problems.length === 0 && <Quiet>No Connectors could be read.</Quiet>}
          {page?.slots.map((slot) => (
            <Card key={slot.id} className="gap-4 py-5 shadow-none">
              <CardHeader className="px-5">
                <CardTitle className="text-sm">
                  {slot.title}
                  <Badge variant="secondary" className="ml-2 tabular-nums">
                    {slot.connected} connected
                  </Badge>
                  {slot.several && <span className="ml-2 text-xs font-normal text-muted-foreground">Several can be on at once</span>}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-5">
                <ul className="divide-y">
                  {slot.rows.map((row) => (
                    <Row key={row.id} row={row} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </>
      )}
      {/* From here on at any width: a phone turned on its side keeps its open sheet and its running chat. */}
      {view !== null && <AddConnectorDialog open={adding} onOpenChange={setAdding} view={view} refresh={refresh} onCreateWithAgent={createWithAgent} />}
      <ConnectorsSheet sheet={sheet} view={view} refresh={refresh} onCreateWithAgent={createWithAgent} />
      {creating !== null && (
        <CreateChat key={creating.key} start={{ app: creating.app, slot: creating.slot, title: creating.title }} spot={chatSpot} onStatus={onCreateStatus} />
      )}
    </div>
  );
}

/**
 * How many Connectors each Slot card lists today, in the catalog's order
 * (`connectors/catalog.ts`). Only the placeholder's shape: the titles and
 * rows come from the read, so a catalog change costs a jump, not a lie.
 */
const SLOT_ROWS = [4, 1, 2, 2, 1, 2, 1] as const;

/** The Slot cards while the first read is out: a title and a row per Connector, as `Row` lays one out. */
function SlotCardsPlaceholder() {
  return (
    <Loading label="Loading the Connectors…">
      <div className="space-y-4">
        {SLOT_ROWS.map((rows, card) => (
          <SkeletonCard key={card}>
            <div className="divide-y">
              {Array.from({ length: rows }, (_, row) => (
                <div key={row} className="flex items-center gap-2 py-2.5 first:pt-0 last:pb-0">
                  <Skeleton className="size-4 shrink-0 rounded-full" />
                  <Skeleton className={cn("h-3.5", row % 2 === 0 ? "w-28" : "w-20")} />
                  <Skeleton className="ml-auto h-3 w-24" />
                </div>
              ))}
            </div>
          </SkeletonCard>
        ))}
      </div>
    </Loading>
  );
}
