/** The line above data a panel keeps after a failed read (#619); `read-note-model.ts` words it. */
import { CircleAlert } from "lucide-react";

import type { Read } from "./query-reads";
import { readNote } from "./read-note-model";
import { useTimeFormat } from "./use-reads";

/** Draws nothing unless the read failed over data still on screen. `kept`: that data answers another filter or page. */
export function ReadNote({ read, kept = false }: { read: Read<unknown>; kept?: boolean }) {
  const tf = useTimeFormat();
  // The day too: a page left open overnight may show yesterday's data.
  const note = readNote(read, (at) => tf.dayTime(at), kept);
  if (note === null) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-status-warn">
      <CircleAlert className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{note}</span>
    </p>
  );
}
