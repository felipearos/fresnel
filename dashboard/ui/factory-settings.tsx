/**
 * The Factory's Settings, at `/settings/<section>`: what is set once for this
 * machine and reaches every project on it. General holds the time zone and the
 * loops' memory limit, Claude accounts the logins every project's agents pick
 * from, Automations the scheduled actions that reach one project or all of
 * them, Notifications the phones and desktops that get the host's alerts.
 *
 * The pages under a project (`settings.tsx`) are the other scope; the
 * Settings sidebar (`settings-nav.tsx`) lists both side by side.
 */
import { Layers } from "lucide-react";

import { useIsMobile } from "@/hooks/use-mobile";
import { AutomationsPage } from "./automations";
import { ClaudeAccounts } from "./claude-accounts";
import { SettingsHeading } from "./form-section";
import { HostSettings } from "./host-settings";
import { Quiet } from "./label";
import { PageHelp } from "./page-frame";
import { PushSettings } from "./push-settings";
import { factorySection, type FactorySectionId } from "./settings-sections";

const SCOPE = "Factory · applies to every project";

/** The chip that says a page writes for the whole machine. */
function FactoryScope() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-factory/50 px-2.5 py-1 text-xs whitespace-nowrap text-factory-wait">
      <Layers aria-hidden className="size-3.5" />
      {SCOPE}
    </span>
  );
}

export function FactorySettings({ section, project }: { section: FactorySectionId; project: string | null }) {
  const page = factorySection(section);
  const phone = useIsMobile();
  return (
    <section className="max-w-4xl space-y-8" aria-label={`Factory settings: ${page.title}`}>
      {/* On a phone the scope is behind the header's help button, with the blurb (#1047). */}
      <SettingsHeading title={page.title} blurb={page.blurb} scope={phone ? undefined : <FactoryScope />} />
      <PageHelp>{SCOPE}</PageHelp>
      <FactoryBody section={page.id} project={project} />
    </section>
  );
}

function FactoryBody({ section, project }: { section: FactorySectionId; project: string | null }) {
  switch (section) {
    case "general":
      return <HostSettings />;
    case "accounts":
      // The accounts are the machine's, but their read is served under a
      // project (it also answers that project's assignments): any one will do.
      return project === null ? <Quiet>Add a project first: the accounts are read through one.</Quiet> : <ClaudeAccounts project={project} show="accounts" />;
    case "automations":
      return project === null ? <Quiet>Add a project first: an automation runs against one.</Quiet> : <AutomationsPage project={project} />;
    case "notifications":
      return <PushSettings />;
  }
}
