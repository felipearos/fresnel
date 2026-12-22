import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { ShieldAlert } from "lucide-react";

import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { emptyOutputText, initialOutput, reduceOutput, type Connection } from "./output-model";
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

/**
 * What the loop is printing, live: its iteration log, redacted by the harness,
 * held open over server-sent events. Read-only — the page only listens.
 */
export function LiveOutput({ loop, className }: { loop: string; className?: string }) {
  const [state, dispatch] = useReducer(reduceOutput, initialOutput);
  const scroller = useRef<HTMLPreElement>(null);
  // Follow the bottom only while the operator is already there.
  const pinned = useRef(true);

  useEffect(() => {
    const stream = followOutput({
      url: api(`/api/loops/${encodeURIComponent(loop)}/output`),
      onEvent: (event) => dispatch({ type: "event", event }),
      onConnection: (connection) => dispatch({ type: "connection", connection }),
    });
    // Closing the row or the page closes the stream, and the server stops following.
    return () => stream.close();
  }, [loop]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && pinned.current) element.scrollTop = element.scrollHeight;
  }, [state.lines]);

  const look = CONNECTION[state.connection];
  const empty = state.lines.length === 0;
  const emptyText = emptyOutputText(state);

  return (
    <Card className={cn("gap-4 py-5 shadow-none", className)}>
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Raw log</CardTitle>
        <CardAction className="flex items-center gap-2 text-xs text-muted-foreground">
          {state.log && <span className="font-mono">{state.log}</span>}
          <span className="inline-flex items-center gap-1.5">
            <span className={cn("size-1.5 rounded-full", look.dot)} />
            {look.label}
          </span>
        </CardAction>
      </CardHeader>
      <CardContent className="px-5">
        {state.withheld !== null ? (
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
        ) : empty && emptyText === null ? (
          // The log's own frame with placeholder lines, not "Nothing printed
          // yet": until the stream opens, nobody knows whether it has printed.
          <div className="rounded-md border bg-muted/30 p-4">
            <SkeletonLines count={4} />
          </div>
        ) : empty ? (
          <p className="text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          <>
            {state.reason && <p className="mb-2 text-xs text-muted-foreground">{state.reason}</p>}
            <pre
              ref={scroller}
              onScroll={(event) => {
                const element = event.currentTarget;
                pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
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
