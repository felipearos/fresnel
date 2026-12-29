/**
 * The remote dashboard's addition to the page (spec #165 §8): the bridge
 * banner, the strip that takes its place once the session has ended (#860), and
 * the context carrying the bridge's status to the command module.
 *
 * It is inert on the local dashboard: `isRemote()` is false there and the
 * banner is never mounted. The rules are `remote-model.ts`.
 *
 * A relayed answer is settled only by the command module (`command-model.ts`,
 * which `command.tsx` binds to the page), from its route, so no view follows a
 * relay by hand. The local-only note is in `command.tsx` too
 * (`LocalOnlyNote`), driven by its command's route rather than by the page.
 */
import { createContext } from "react";

import type { BridgeStatusView } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { NoticeWords } from "./page-frame";
import { bridgeBanner, type BannerTone } from "./remote-model";
import { signIn } from "./session";
import { useTimeFormat } from "./use-reads";

/** The bridge's last status, one poll of `/api/bridge` per project page; null locally and until the first read. */
export const BridgeContext = createContext<BridgeStatusView | null>(null);

const TONE_DOT: Record<BannerTone, string> = {
  good: "bg-status-good",
  info: "bg-status-info",
  warn: "bg-status-warn",
  bad: "bg-status-bad",
};

const TONE_STRIP: Record<BannerTone, string> = {
  good: "border-status-good/25 bg-status-good/[0.06]",
  info: "border-status-info/25 bg-status-info/[0.06]",
  warn: "border-status-warn/30 bg-status-warn/[0.08]",
  bad: "border-status-bad/30 bg-status-bad/10",
};

const TONE_TEXT: Record<BannerTone, string> = {
  good: "text-foreground",
  info: "text-foreground",
  warn: "text-status-warn",
  bad: "text-status-bad",
};

const STRIP = "sticky top-12 z-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-1.5 text-xs backdrop-blur max-md:flex-nowrap max-md:py-0";

/** A line's tone. Beside its words on a phone, where they are one run of text. */
const DOT = "inline-flex size-2 shrink-0 rounded-full max-md:mr-2";

/**
 * In place of the machine's status, which nobody can read once the session has
 * ended, with one tap to the login and back to this address. Every page of the
 * hosted dashboard draws it; the intake, in its own Spanish.
 */
export function SessionEndedStrip({ text, action = "Sign in" }: { text: string; action?: string }) {
  return (
    <div data-bridge-banner className={cn(STRIP, TONE_STRIP.warn)}>
      <span role="status" aria-label="Session" className="inline-flex min-w-0 items-center gap-2 text-foreground max-md:flex-1">
        <NoticeWords>
          <span className={cn(DOT, TONE_DOT.warn)} />
          {text}
        </NoticeWords>
      </span>
      {/* 44px high where a finger presses it. */}
      <Button size="sm" className="max-sm:h-11 max-sm:px-4 pointer-coarse:h-11 pointer-coarse:px-4" onClick={signIn}>
        {action}
      </Button>
    </div>
  );
}

/**
 * The strip under the header: is the machine there, and how old is what the
 * page shows. `status` null with `error` set means `/api/bridge` itself failed.
 */
export function BridgeBanner({
  status,
  error,
  snapshotAt,
}: {
  status: BridgeStatusView | null;
  error: string | null;
  /** The dashboard snapshot's push time. */
  snapshotAt: Date | null;
}) {
  const tf = useTimeFormat();
  const lines =
    status !== null
      ? bridgeBanner(status, { nowMs: Date.now(), snapshotAt, time: tf.time })
      : error !== null
        ? [{ tone: "bad" as const, text: `The machine's status could not be read: ${error}` }]
        : [{ tone: "info" as const, text: "Checking whether the machine is there…" }];
  return (
    <div
      role="status"
      aria-label="Machine status"
      data-bridge-banner
      className={cn(STRIP, TONE_STRIP[lines[0]!.tone])}
    >
      <NoticeWords>
        {lines.map((line) => (
          <span key={line.text} data-tone={line.tone} className={cn("inline-flex items-center gap-2 max-md:mr-3 max-md:inline", TONE_TEXT[line.tone])}>
            <span className={cn(DOT, TONE_DOT[line.tone])} />
            {line.text}
          </span>
        ))}
      </NoticeWords>
    </div>
  );
}
