/** What every drawing of an agent's menu shares: its icons, which items a lock turns off, and the count beside Models. */
import { Activity, Check, CircleStop, FolderPlus, type LucideIcon, Pause, Play, RotateCcw, RotateCw, Settings, Undo2, X, Zap } from "lucide-react";

import type { MenuIcon, MenuItem } from "./agent-actions-model";

const MENU_ICON: Record<MenuIcon, LucideIcon> = {
  retry: RotateCw,
  play: Play,
  undo: Undo2,
  check: Check,
  x: X,
  pause: Pause,
  stop: CircleStop,
  zap: Zap,
  restart: RotateCcw,
  activity: Activity,
  settings: Settings,
  folder: FolderPlus,
};

export function MenuGlyph({ icon }: { icon: MenuIcon }) {
  const Glyph = MENU_ICON[icon];
  return <Glyph aria-hidden />;
}

/** The page and Models open without a command, so nothing on its way turns them off. */
export const sends = ({ run }: MenuItem): boolean => run.kind !== "page" && run.kind !== "models";

export function Unsaved({ count }: { count: number }) {
  return count > 0 ? <span className="ml-auto text-xs text-status-info">{count} unsaved</span> : null;
}
