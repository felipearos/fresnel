import { useEffect, useState } from "react";

/**
 * Work that waits for a sheet to be gone and must happen all the same. What
 * `leave` is given is dropped when the sheet opens again or the page goes
 * first; what is owed here is then done at that moment. Once, whichever comes.
 */
export function useOwed(): { owe: (work: () => void) => void; pay: () => void } {
  const [owed, setOwed] = useState<{ work: () => void } | null>(null);
  // The work is the cleanup: it runs when `pay` clears it, and when the page goes.
  useEffect(() => owed?.work, [owed]);
  return { owe: (work) => setOwed({ work }), pay: () => setOwed(null) };
}
