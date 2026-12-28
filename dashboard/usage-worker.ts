/** Persistent worker: filesystem scans, parsing and aggregation stay off HTTP's event loop. */
import { parentPort } from "node:worker_threads";
import { createUsageReader, summarizeUsage, type UsageFile, type UsageTarget } from "./usage";

const reader = createUsageReader();
parentPort!.on("message", (message: { targets: UsageTarget[]; nowMs: number } | { moved: UsageFile[] }) => {
  if ("moved" in message) {
    let moved = null;
    try {
      moved = reader.moved(message.moved);
    } catch {
      // Null: the asker takes every file as moved, and the page's own read says what is wrong.
    }
    parentPort!.postMessage({ moved });
    return;
  }
  try {
    parentPort!.postMessage({ report: summarizeUsage(reader.read(message.targets), message.nowMs) });
  } catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
