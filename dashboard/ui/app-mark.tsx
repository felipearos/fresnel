/** An app's icon in the text's own colour, as its plugin gives it; a plain window for an app with none. */
import { AppWindow } from "lucide-react";

import type { TicketOpenerView } from "../contracts";

export function AppMark({ mark, className }: { mark: TicketOpenerView["mark"]; className?: string }) {
  if (mark === null) return <AppWindow className={className} aria-hidden />;
  return (
    <svg viewBox={mark.viewBox} fill="currentColor" className={className} aria-hidden>
      <path d={mark.path} />
    </svg>
  );
}
