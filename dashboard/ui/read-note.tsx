/** The line above data a panel keeps after a failed read (#619); `read-note-model.ts` words it. */
import { CircleAlert } from "lucide-react";

import { useOldData } from "./page-frame";
import { oldDataBehind } from "./page-frame-model";
import type { Read } from "./query-reads";
import { readNote } from "./read-note-model";
import { useTimeFormat } from "./use-reads";

/** Draws nothing unless the read failed over data still on screen. `last`: the read that data came from, when `read` is another filter or page with none yet. */
export function ReadNote({ read, last = null }: { read: Read<unknown>; last?: Read<unknown> | null }) {
  const tf = useTimeFormat();
  // The frame says it too, where a phone shows it first.
  useOldData(oldDataBehind(read, last));
  // The day too: a page left open overnight may show yesterday's data.
  const note = readNote(read, (at) => tf.dayTime(at), last);
  if (note === null) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-status-warn">
      <CircleAlert className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{note}</span>
    </p>
  );
}
