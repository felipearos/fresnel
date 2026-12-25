/**
 * The bottom sheet a record opens in on a phone (#993): the title and Close at
 * the top, what there is to read in between, and the actions in a foot under
 * the thumb. The page says what is in it from its live data; `useDetailSheet`
 * holds what is open.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { type Keyboard, keyboardOver, rowMark } from "./detail-sheet-model";
import type { DetailSheetControl } from "./use-detail-sheet";

/** The words of the sheet itself. A page can set them, since one is in Spanish. */
export interface DetailSheetTexts {
  close: string;
  back: string;
  /** Over a record that has left the page's data. */
  gone: string;
  /** Instead of a record that was never read. */
  missing: string;
  loading: string;
}

const TEXTS: DetailSheetTexts = {
  close: "Close",
  back: "Back",
  gone: "This is no longer in the list. Below is how it was last seen.",
  missing: "This is no longer in the list.",
  loading: "Loading…",
};

export interface SheetView {
  title: ReactNode;
  body: ReactNode;
  /** The actions, always in sight. */
  foot?: ReactNode;
  /** Holds a form: the sheet takes the full height, so it does not move as the form grows. */
  form?: boolean;
  /** The body fills the sheet, at its full height, and brings its own scroll and padding: a scroll inside this one's would be two. */
  whole?: boolean;
}

export interface SheetRecord extends SheetView {
  /** What `sheet.show(name)` puts over the first view. */
  views?: Readonly<Record<string, SheetView>>;
}

export interface DetailSheetProps<T> {
  sheet: DetailSheetControl;
  /** The record in the page's live data: null once it is gone, undefined while the data is still being read. */
  find: (record: string) => T | null | undefined;
  /** What to draw of it. */
  children: (row: T) => SheetRecord;
  texts?: Partial<DetailSheetTexts>;
  /** After it is gone and the focus is back on the page: the moment to go somewhere on it. */
  onClosed?: () => void;
}

/** Follows the keyboard while `active`. */
function useKeyboard(active: boolean): Keyboard | null {
  const [keyboard, setKeyboard] = useState<Keyboard | null>(null);
  useEffect(() => {
    const seen = window.visualViewport;
    if (!active || seen === null) return;
    const read = (): void => {
      const next = keyboardOver(window.innerHeight, seen);
      setKeyboard((last) => (last?.bottom === next?.bottom && last?.room === next?.room ? last : next));
    };
    read();
    seen.addEventListener("resize", read);
    seen.addEventListener("scroll", read);
    return () => {
      seen.removeEventListener("resize", read);
      seen.removeEventListener("scroll", read);
      setKeyboard(null);
    };
  }, [active]);
  return keyboard;
}

/** Inline, over the side's own `bottom` and `height`. The safe areas are borders of the sheet, inside its height. */
function placeOf(form: boolean, keyboard: Keyboard | null): CSSProperties {
  const clear = "var(--safe-top, 0px)";
  if (keyboard !== null) {
    const room = `calc(${keyboard.room}px - ${clear})`;
    // The keyboard is over the home bar, so there is nothing to keep clear of.
    return { bottom: keyboard.bottom, maxHeight: room, ...(form && { height: room }), "--safe-bottom": "0px" } as CSSProperties;
  }
  // `--sheet-lifted` is what the sheet stands on instead of the screen's edge: the demo has a bar there.
  const whole = `calc(100dvh - ${clear} - var(--sheet-lifted, 0px) - 0.5rem)`;
  return form ? { height: whole } : { maxHeight: `min(90dvh, ${whole})` };
}

/** The row on the page that opens `record`: of several, the one that did. The hidden ones are a wider screen's. */
function rowOf(sheet: string, record: string | null, opener: Element | null): HTMLElement | null {
  if (record === null) return null;
  const rows = document.querySelectorAll<HTMLElement>(`[data-record="${CSS.escape(rowMark(sheet, record))}"]`);
  const shown = [...rows].filter((row) => row.getClientRects().length > 0);
  return shown.find((row) => row === opener) ?? shown[0] ?? null;
}

export function DetailSheet<T>({ sheet, find, children, texts, onClosed }: DetailSheetProps<T>) {
  const words = { ...TEXTS, ...texts };
  const { record } = sheet;
  const found = record === null ? undefined : find(record);

  /** The record as last seen, for when it goes. */
  const last = useRef<{ record: string; row: T } | null>(null);
  useEffect(() => {
    if (record !== null && found != null) last.current = { record, row: found };
  });
  const row = found ?? (last.current?.record === record ? last.current?.row : undefined);
  const drawn = row == null ? null : children(row);
  const gone = found === null;
  const second = sheet.view === null ? undefined : drawn?.views?.[sheet.view];
  const front: SheetView = second ?? drawn ?? { title: gone ? words.missing : words.loading, body: null };

  /** After a swap or a refresh the record may have no such view: Back would have a step that changes nothing. */
  const { back } = sheet;
  const viewLess = sheet.isOpen && sheet.view !== null && drawn !== null && second === undefined;
  useEffect(() => {
    if (viewLess) back();
  }, [viewLess, back]);

  const keyboard = useKeyboard(sheet.isOpen);
  /** What had focus when it opened, for a sheet no row opened. */
  const opener = useRef<Element | null>(null);

  // A phone scrolls the field into view before the sheet has made room for the keyboard.
  useEffect(() => {
    const field = document.activeElement;
    if (keyboard !== null && field instanceof HTMLElement && field.closest("[data-detail-sheet]") !== null) field.scrollIntoView({ block: "nearest" });
  }, [keyboard]);

  return (
    <Sheet open={sheet.isOpen} onOpenChange={(next) => !next && sheet.close()}>
      <SheetContent
        side="bottom"
        data-detail-sheet
        showCloseButton={false}
        aria-describedby={undefined}
        className="gap-0 rounded-t-xl md:mx-auto md:max-w-xl"
        style={placeOf(front.form === true || front.whole === true, keyboard)}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The row by its mark: Safari gives a tapped button no focus, and after a swap it is another row.
          const target = rowOf(sheet.id, record, opener.current) ?? opener.current;
          if (target instanceof HTMLElement) target.focus({ preventScroll: true });
          onClosed?.();
        }}
        onEscapeKeyDown={(event) => {
          if (second === undefined) return;
          event.preventDefault();
          sheet.back();
        }}
      >
        <div className="flex shrink-0 items-start gap-1 border-b p-1">
          {second !== undefined && (
            <Button variant="ghost" className="size-11" aria-label={words.back} onClick={sheet.back}>
              <ChevronLeft aria-hidden />
            </Button>
          )}
          <SheetTitle className={cn("min-w-0 flex-1 py-3 text-sm leading-5 [overflow-wrap:anywhere]", second === undefined && "pl-3")}>{front.title}</SheetTitle>
          <SheetClose asChild>
            <Button variant="ghost" className="size-11" aria-label={words.close}>
              <X aria-hidden />
            </Button>
          </SheetClose>
        </div>
        {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
        <div role="status" className="shrink-0">
          {gone && drawn !== null && <p className="border-b bg-muted px-4 py-2 text-xs">{words.gone}</p>}
        </div>
        {/* By record: what was typed about one must not stay under the next. */}
        <SheetViews key={record} mark={encodeURIComponent(rowMark(sheet.id, record ?? ""))} first={drawn} second={second} name={sheet.view} gone={gone} />
      </SheetContent>
    </Sheet>
  );
}

/** The two views. The first stays under the second, hidden, so Back finds it as it was: its place, its open folds, its text. */
function SheetViews({ mark, first, second, name, gone }: { mark: string; first: SheetView | null; second: SheetView | undefined; name: string | null; gone: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);
  /** Where each box in the first view is scrolled to: its own, or those a `whole` body brings. */
  const places = useRef(new Map<Element, number>());
  const opener = useRef<HTMLElement | null>(null);
  const covered = second !== undefined;

  const was = useRef(false);
  useLayoutEffect(() => {
    if (covered === was.current) return;
    was.current = covered;
    if (covered) {
      // Still focused: the browser takes focus off a hidden button only at the next frame.
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && body.current?.parentElement?.contains(active) === true ? active : null;
      over.current?.focus({ preventScroll: true });
    } else {
      // A hidden box forgets where it was scrolled to.
      for (const [box, top] of places.current) box.scrollTop = top;
      opener.current?.focus({ preventScroll: true });
    }
  }, [covered]);

  return (
    <>
      <div
        ref={body}
        // The router puts back what was scrolled, by where it is in the page: without a name, the next record would get this one's place.
        data-scroll-restoration-id={mark}
        hidden={covered}
        // Capture: a box inside does not bubble its scroll.
        onScrollCapture={(event) => {
          if (!covered && event.target instanceof Element) places.current.set(event.target, event.target.scrollTop);
        }}
        className={first?.whole === true ? WHOLE : BODY}
      >
        {first?.body}
      </div>
      <Foot hidden={covered} disabled={gone}>
        {first?.foot}
      </Foot>
      {second !== undefined && (
        <div key={name} ref={over} tabIndex={-1} data-scroll-restoration-id={`${mark}/${encodeURIComponent(name ?? "")}`} className={second.whole === true ? WHOLE : BODY}>
          {second.body}
        </div>
      )}
      {second !== undefined && <Foot disabled={gone}>{second.foot}</Foot>}
    </>
  );
}

const BODY = "min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 outline-none";
/** `hidden` sets no display over a class that does, so it is said here too. */
const WHOLE = "flex min-h-0 min-w-0 flex-1 flex-col outline-none [&[hidden]]:hidden";

/** The actions. A record that is gone has nothing left to act on, so they stop working where they stand. */
function Foot({ hidden, disabled, children }: { hidden?: boolean; disabled: boolean; children: ReactNode }) {
  if (children == null || children === false) return null;
  return (
    <fieldset hidden={hidden} disabled={disabled} data-sheet-foot className="flex min-w-0 shrink-0 flex-wrap gap-2 border-t px-4 py-3">
      {children}
    </fieldset>
  );
}

/** What a record holds, label over value. A value wraps, anywhere if it must: nothing here is cut. */
export function DetailFields({ fields }: { fields: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="space-y-3">
      {fields.map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm leading-5 [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
