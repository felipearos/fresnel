/** The tab rows of Métricas, one for the desktop's tables and the phone's lists (#1072). */
import { TabsTrigger } from "@/components/ui/tabs";

import { TabStrip } from "./tab-strip";

/** As wide as its words: a thumb's minimum width would let the row squeeze a tab to that. */
const TAB = "max-md:flex-none";
const STRIP = "max-md:h-auto!";

/** The same before and after the read. */
export function MetricsTabList({ chosen }: { chosen: string }) {
  return (
    <TabStrip variant="default" chosen={chosen} className={STRIP}>
      <TabsTrigger value="reporter" className={TAB}>Por reportero</TabsTrigger>
      <TabsTrigger value="app" className={TAB}>Por app</TabsTrigger>
      <TabsTrigger value="week" className={TAB}>Por semana</TabsTrigger>
      <TabsTrigger value="participation" className={TAB}>Participación</TabsTrigger>
      <TabsTrigger value="precision" className={TAB}>Precisión</TabsTrigger>
    </TabStrip>
  );
}

/** `corrections` is null while they are read: the tab has no count yet. */
export function PrecisionTabList({ chosen, corrections }: { chosen: string; corrections: number | null }) {
  return (
    <TabStrip variant="default" chosen={chosen} className={STRIP}>
      <TabsTrigger value="field" className={TAB}>Por campo</TabsTrigger>
      <TabsTrigger value="week" className={TAB}>Por semana</TabsTrigger>
      <TabsTrigger value="corrections" className={TAB}>{corrections === null ? "Correcciones" : `Correcciones (${corrections})`}</TabsTrigger>
    </TabStrip>
  );
}
