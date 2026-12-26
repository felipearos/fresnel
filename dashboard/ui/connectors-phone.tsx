/**
 * The Connectors on a phone (#1044): a row per Slot, the unreadable ones
 * first, and one sheet for all the page opens. A Slot's sheet has everything
 * about its Connectors; Add connector lists the apps, and the form of one
 * takes the place of the list. What a row says is decided in
 * `connectors-model.ts`; the forms are those of `add-connector.tsx`.
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Plus, RotateCw, Search } from "lucide-react";

import type { ConnectorsView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { confirmText, ConnectorForm, CreateWithAgent, hasForm, useDisconnect, type CreateWithAgentStart } from "./add-connector";
import { addedCount, ALL_SLOTS, appCards, filterCards, slotChips, type AppCard } from "./add-connector-model";
import { ConnectorMark } from "./connector-marks";
import { connectorsPage, connectorsPhone, type ConnectorTone, type SlotRow } from "./connectors-model";
import { DetailSheet, type SheetRecord, type SheetView } from "./detail-sheet";
import { Quiet } from "./label";
import { WarnLines } from "./phone-parts";
import { RecordRow, StatusIcon, StatusMark, type RecordTone } from "./record-row";
import { RowsLoading } from "./setting-row";
import { SaveBanner } from "./rules-ui";
import type { SaveNotice } from "./rules-save-model";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useConnectors } from "./use-reads";

/** The records of the page's one sheet; Add connector's can name the Slot it opens on. */
const ADD = "add";
const addTo = (slot: string): string => `${ADD}:${slot}`;
const slotRecord = (slot: string): string => `slot:${slot}`;
/** The view of the custom Connector's form; the others go by their Connector's id. */
const CUSTOM = "custom";

const MARK: Record<ConnectorTone, RecordTone> = { good: "good", muted: "quiet", warn: "warn" };

/** On the section's top line. The read is shared, so it reads the rows' own data again. */
export function RefreshConnectors() {
  const { read, refresh, busy } = useConnectors();
  const waits = busy || read.state === "loading";
  return (
    <Button variant="ghost" className="-mr-2 size-11 shrink-0" aria-label="Refresh" disabled={waits} onClick={refresh}>
      <RotateCw aria-hidden className={cn(waits && "animate-spin")} />
    </Button>
  );
}

/** `chat` is the button of a running Create with agent chat. */
export function SlotRows({ view, sheet, chat }: { view: ConnectorsView | null; sheet: DetailSheetControl; chat: ReactNode }) {
  if (view === null) {
    return (
      <div className="-mx-4 border-y">
        <RowsLoading count={6} />
      </div>
    );
  }
  const { rows, problems } = connectorsPhone(connectorsPage(view));
  return (
    <div className="space-y-3">
      <WarnLines lines={problems} />
      {rows.length === 0 && problems.length === 0 && <Quiet>No Connectors could be read.</Quiet>}
      {rows.length > 0 && (
        <ul aria-label="Slots" className="-mx-4 divide-y border-y">
          {rows.map((row) => (
            <li key={row.id}>
              <RecordRow
                className="min-h-12 px-4"
                title={row.title}
                value={<StatusIcon tone={MARK[row.tone]} />}
                facts={[<span className={cn(row.tone === "warn" && TONE_TEXT.warn)}>{row.line}</span>]}
                {...sheet.row(slotRecord(row.id))}
              />
            </li>
          ))}
        </ul>
      )}
      {chat}
      <div className="-mx-4 border-y">
        <RecordRow className="min-h-12 px-4" leading={<Plus aria-hidden className="size-4 text-muted-foreground" />} title="Add connector" {...sheet.row(ADD)} />
      </div>
    </div>
  );
}

interface ConnectorsSheetProps {
  sheet: DetailSheetControl;
  /** Null while the first read is out. */
  view: ConnectorsView | null;
  refresh: () => void;
  onCreateWithAgent: (start: CreateWithAgentStart) => void;
}

export function ConnectorsSheet({ sheet, view, refresh, onCreateWithAgent }: ConnectorsSheetProps) {
  // Here and not in the list: a Disconnect goes on when the sheet is closed, and its answer is there when it opens again.
  const [notices, setNotices] = useState<Readonly<Record<string, SaveNotice | null>>>({});
  const [leaving, setLeaving] = useState<Readonly<Record<string, boolean>>>({});
  /** The chat to start once this sheet is gone: two sheets at once would fight over the focus. */
  const starting = useRef<CreateWithAgentStart | null>(null);

  const find = (record: string): (() => SheetRecord) | null | undefined => {
    if (view === null) return undefined;
    if (record === ADD || record.startsWith(`${ADD}:`)) {
      const slot = record === ADD ? ALL_SLOTS : record.slice(ADD.length + 1);
      return () => ({
        title: (
          <>
            Add connector <span className="font-normal text-muted-foreground tabular-nums">{addedCount(view)} added</span>
          </>
        ),
        whole: true,
        body: (
          <AppList
            view={view}
            slot={slot}
            shown={sheet.view === null}
            notices={notices}
            onNotice={(id, notice) => setNotices((all) => ({ ...all, [id]: notice }))}
            leaving={leaving}
            onLeaving={(id, on) => setLeaving((all) => ({ ...all, [id]: on }))}
            onChanged={refresh}
            onShow={(next) => {
              // An app that is added again has no use for the answer of its Disconnect.
              setNotices((all) => ({ ...all, [next]: null }));
              sheet.show(next);
            }}
          />
        ),
        views: formViews(view),
      });
    }
    const row = connectorsPhone(connectorsPage(view)).rows.find(({ id }) => slotRecord(id) === record);
    return row === undefined ? null : () => slotSheet(row, () => sheet.open(addTo(row.id)));
  };

  const formViews = (from: ConnectorsView): Record<string, SheetView> => ({
    // One for every app with a form, connected or not: the form that connected it still has its answer to show.
    ...Object.fromEntries(
      appCards(from)
        .filter((card) => hasForm(card.id))
        .map((card): [string, SheetView] => [
          card.id,
          {
            title: `Connect ${card.name}`,
            whole: true,
            body: <ConnectorForm inSheet id={card.id} name={card.name} project={from.project} detail={card.detail} onBack={sheet.back} refresh={refresh} />,
          },
        ]),
    ),
    [CUSTOM]: {
      title: "Create with agent",
      whole: true,
      body: (
        <CreateWithAgent
          onBack={sheet.back}
          onStart={(start) => {
            starting.current = start;
            sheet.close();
          }}
        />
      ),
    },
  });

  return (
    <DetailSheet
      sheet={sheet}
      find={find}
      onClosed={() => {
        const start = starting.current;
        starting.current = null;
        if (start !== null) onCreateWithAgent(start);
      }}
    >
      {(record) => record()}
    </DetailSheet>
  );
}

function slotSheet(slot: SlotRow, onAdd: () => void): SheetRecord {
  return {
    title: slot.title,
    body: (
      <ul className="-my-3 divide-y">
        {slot.connectors.map((row) => (
          <li key={row.id} data-connector={row.id} className="space-y-1 py-3 text-xs [overflow-wrap:anywhere] text-muted-foreground">
            <div className="flex items-center gap-2 text-foreground">
              <ConnectorMark id={row.id} className="size-4 shrink-0" />
              <span className="min-w-0 text-sm">{row.name}</span>
              {row.builtin && (
                <Badge variant="outline" className="text-[11px]">
                  Built in
                </Badge>
              )}
              <span className="ml-auto shrink-0">
                <StatusMark status={{ tone: MARK[row.tone], label: row.stateLabel }} />
              </span>
            </div>
            {row.as !== null && (
              <p>
                as <span className="font-mono text-foreground">{row.as}</span>
              </p>
            )}
            {row.detail !== "" && <p>{row.detail}</p>}
            {row.problem !== null && row.problem !== row.detail && <p className={cn("whitespace-pre-wrap", TONE_TEXT.warn)}>{row.problem}</p>}
          </li>
        ))}
      </ul>
    ),
    foot: (
      <Button type="button" className="min-h-11 w-full" onClick={onAdd}>
        Add or change
      </Button>
    ),
  };
}

interface AppListProps {
  view: ConnectorsView;
  /** The Slot it opens on. */
  slot: string;
  /** Whether it is in front: a form lies over it, and hidden it forgets how far the Slots were scrolled. */
  shown: boolean;
  notices: Readonly<Record<string, SaveNotice | null>>;
  onNotice: (id: string, notice: SaveNotice) => void;
  /** The apps whose Disconnect is on its way, which a closed sheet does not stop. */
  leaving: Readonly<Record<string, boolean>>;
  onLeaving: (id: string, on: boolean) => void;
  onChanged: () => void;
  onShow: (view: string) => void;
}

/** The search and the Slots stay; the apps scroll under them. */
function AppList({ view, slot: first, shown, notices, onNotice, leaving, onLeaving, onChanged, onShow }: AppListProps) {
  const [search, setSearch] = useState("");
  const [slot, setSlot] = useState(first);
  const cards = filterCards(appCards(view), search, slot);
  const chips = useRef<HTMLDivElement>(null);
  // As it opens and as a form goes from over it: the chosen Slot may be past the edge. One that is tapped is not.
  useLayoutEffect(() => {
    const box = chips.current;
    const chosen = box?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (!shown || box == null || chosen == null) return;
    box.scrollLeft += chosen.getBoundingClientRect().left - box.getBoundingClientRect().left - 16;
  }, [shown]);
  return (
    <>
      <div className="shrink-0 border-b pt-3">
        <div className="relative mx-4">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            aria-label="Search connectors"
            className="h-11 pl-9 [&::-webkit-search-cancel-button]:hidden"
            placeholder="Search apps"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div ref={chips} role="group" aria-label="Filter by Slot" className="flex gap-1.5 overflow-x-auto overscroll-x-contain px-4 py-2 [scrollbar-width:none]">
          {slotChips(view).map((chip) => (
            <Button key={chip.id} variant={chip.id === slot ? "secondary" : "ghost"} className="h-11 shrink-0" aria-pressed={chip.id === slot} onClick={() => setSlot(chip.id)}>
              {chip.title}
            </Button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {cards.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">No app matches.</p>}
        <ul aria-label="Apps" className="divide-y border-b empty:hidden">
          {cards.map((card) => (
            <AppRow
              key={`${card.slot}/${card.id}`}
              card={card}
              notice={notices[card.id] ?? null}
              onNotice={(notice) => onNotice(card.id, notice)}
              leaving={leaving[card.id] === true}
              onLeaving={(on) => onLeaving(card.id, on)}
              onChanged={onChanged}
              onAdd={() => onShow(card.id)}
            />
          ))}
        </ul>
        <RecordRow
          className="min-h-12 px-4"
          leading={<Plus aria-hidden className="size-4 text-muted-foreground" />}
          title="Another app"
          facts={["An agent writes the Connector and opens a PR"]}
          factLines={2}
          onOpen={() => onShow(CUSTOM)}
        />
      </div>
    </>
  );
}

interface AppRowProps {
  card: AppCard;
  notice: SaveNotice | null;
  onNotice: (notice: SaveNotice) => void;
  leaving: boolean;
  onLeaving: (on: boolean) => void;
  onChanged: () => void;
  onAdd: () => void;
}

function AppRow({ card, notice, onNotice, leaving, onLeaving, onChanged, onAdd }: AppRowProps) {
  const { remove, confirming, setConfirming, run } = useDisconnect({ card, onChanged, onNotice });
  // A read may find it gone while the question stands.
  const asking = confirming && card.disconnectable;
  const disconnect = async () => {
    onLeaving(true);
    try {
      await run();
    } finally {
      onLeaving(false);
    }
  };
  const asks = useId();
  return (
    <li data-app={card.id} className="space-y-2 px-4 py-2">
      <div className="flex min-h-11 items-center gap-3">
        <ConnectorMark id={card.id} className="size-5 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
          <span className="text-sm">{card.name}</span>
          <span className="text-xs text-muted-foreground">{card.action === "unavailable" ? card.reason : card.slotTitle}</span>
        </span>
        {card.action === "added" && (
          <Badge variant="secondary" className="text-[11px]">
            Added
          </Badge>
        )}
        {card.action === "builtin" && (
          <Badge variant="outline" className="text-[11px]">
            Built in
          </Badge>
        )}
        {card.disconnectable && !asking && (
          <Button variant="outline" className="h-11" aria-label={`Disconnect ${card.name}`} disabled={leaving || remove.disabled} onClick={() => setConfirming(true)}>
            {leaving ? "Disconnecting…" : "Disconnect"}
          </Button>
        )}
        {card.action === "add" && (
          <Button variant="outline" className="h-11" aria-label={`Add ${card.name}`} onClick={onAdd}>
            <Plus aria-hidden />
            Add
          </Button>
        )}
      </div>
      {card.disconnectable && !asking && remove.why !== null && <p className="text-xs text-muted-foreground">{remove.why}</p>}
      {asking && (
        <div role="group" aria-labelledby={asks} className="space-y-2">
          <p id={asks} className="text-sm">
            {confirmText(card)}
          </p>
          <div className="flex gap-2">
            <Button variant="destructive" className="h-11 flex-1" disabled={remove.pending} onClick={() => void disconnect()}>
              {remove.pending ? "Disconnecting…" : "Disconnect"}
            </Button>
            <Button variant="outline" className="h-11 flex-1" disabled={remove.pending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {notice !== null && <SaveBanner notice={notice} />}
    </li>
  );
}
