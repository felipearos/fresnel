import { type ReactNode, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { ArrowDown, ShieldAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { emptyOutputText, initialOutput, reduceOutput, type Connection, type OutputState } from "./output-model";
import { followOutput } from "./output-stream";
import { api } from "./api";
import { SkeletonLines } from "./loading";

const CONNECTION: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: "connecting", dot: "bg-muted-foreground" },
  open: { label: "live", dot: "bg-status-good animate-pulse" },
  reconnecting: { label: "reconnecting", dot: "bg-status-warn" },
  failed: { label: "not connected, will try again", dot: "bg-status-warn" },
  unavailable: { label: "not connected", dot: "bg-muted-foreground" },
};

/** Listens to the loop's log while mounted. */
function useOutput(loop: string): OutputState {
  const [state, dispatch] = useReducer(reduceOutput, initialOutput);
  useEffect(() => {
    const stream = followOutput({
      url: api(`/api/loops/${encodeURIComponent(loop)}/output`),
      onEvent: (event) => dispatch({ type: "event", event }),
      onConnection: (connection) => dispatch({ type: "connection", connection }),
    });
    // Closing the row or the page closes the stream, and the server stops following.
    return () => stream.close();
  }, [loop]);
  return state;
}

/** At the last line, or a few pixels off it. */
const atEnd = (element: HTMLElement): boolean => element.scrollHeight - element.scrollTop - element.clientHeight < 24;

function Connected({ connection }: { connection: Connection }) {
  const look = CONNECTION[connection];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("size-1.5 rounded-full", look.dot)} />
      {look.label}
    </span>
  );
}

/** What stands in the log's place; null when there are lines to show. */
function noLines(state: OutputState): ReactNode {
  if (state.withheld !== null) {
    return (
      <div className="flex items-start gap-2 rounded-md border border-status-warn/40 p-3 text-sm">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-status-warn" />
        <div className="space-y-1">
          <p className="font-medium">Output withheld</p>
          <p className="text-muted-foreground">
            The loop's output could not be redacted, so none of it is shown. Retrying every minute.{" "}
            {state.withheld}
          </p>
        </div>
      </div>
    );
  }
  if (state.lines.length > 0) return null;
  const emptyText = emptyOutputText(state);
  if (emptyText !== null) return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  // The log's own frame with placeholder lines, not "Nothing printed
  // yet": until the stream opens, nobody knows whether it has printed.
  return (
    <div className="rounded-md border bg-muted/30 p-4">
      <SkeletonLines count={4} />
    </div>
  );
}

/**
 * What the loop is printing, live: its iteration log, redacted by the harness,
 * held open over server-sent events. Read-only — the page only listens.
 */
export function LiveOutput({ loop, className }: { loop: string; className?: string }) {
  const state = useOutput(loop);
  const scroller = useRef<HTMLPreElement>(null);
  // Follow the bottom only while the operator is already there.
  const pinned = useRef(true);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && pinned.current) element.scrollTop = element.scrollHeight;
  }, [state.lines]);

  return (
    <Card className={cn("gap-4 py-5 shadow-none", className)}>
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Raw log</CardTitle>
        <CardAction className="flex items-center gap-2 text-xs text-muted-foreground">
          {state.log && <span className="font-mono">{state.log}</span>}
          <Connected connection={state.connection} />
        </CardAction>
      </CardHeader>
      <CardContent className="px-5">
        {noLines(state) ?? (
          <>
            {state.reason && <p className="mb-2 text-xs text-muted-foreground">{state.reason}</p>}
            <pre
              ref={scroller}
              onScroll={(event) => {
                const element = event.currentTarget;
                pinned.current = atEnd(element);
              }}
              className="max-h-96 overflow-auto rounded-md border bg-muted/30 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground"
            >
              {state.lines.join("\n")}
            </pre>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The same log on a phone (#1011): one line of connection, then the log at 60%
 * of the screen. It follows its end until a scroll up, and a button goes back.
 */
export function PhoneOutput({ loop }: { loop: string }) {
  const state = useOutput(loop);
  const scroller = useRef<HTMLPreElement>(null);
  const [following, setFollowing] = useState(true);
  const toEnd = () => {
    const element = scroller.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
  };
  // A reset empties the pane, and what comes next is another log: it is followed from its start.
  const empty = state.lines.length === 0;
  useLayoutEffect(() => setFollowing(true), [state.log, empty]);
  useLayoutEffect(() => {
    if (following) toEnd();
  }, [state.lines, following]);

  return (
    <div className="space-y-2 px-3">
      <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <Connected connection={state.connection} />
        {state.log && <span className="min-w-0 truncate font-mono">{state.log}</span>}
      </p>
      {noLines(state) ?? (
        <>
          {state.reason && <p className="text-xs text-muted-foreground">{state.reason}</p>}
          <div className="relative">
            <pre
              ref={scroller}
              data-raw-log
              // A box that scrolls is reached by the keyboard only when it takes the focus.
              tabIndex={0}
              aria-label="Raw log"
              onScroll={(event) => setFollowing(atEnd(event.currentTarget))}
              className="h-[60dvh] overflow-x-hidden overflow-y-auto rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"
            >
              {state.lines.join("\n")}
            </pre>
            {!following && (
              <Button
                type="button"
                variant="secondary"
                className="absolute bottom-3 left-1/2 h-11 -translate-x-1/2 border shadow-md"
                onClick={() => {
                  // The button goes, so the focus is put where the reader now is.
                  scroller.current?.focus({ preventScroll: true });
                  setFollowing(true);
                  toEnd();
                }}
              >
                <ArrowDown aria-hidden />
                Jump to the end
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
