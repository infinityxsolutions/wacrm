"use client";

import { useTranslations } from "next-intl";
import { SectionTabs } from "./section-tabs";

/** Shared sub-nav for the Automation Hub: Automations, Flows, AI Agents, Autopilot. */
export function AutomationTabs() {
  const t = useTranslations("Sidebar");

  return (
    <SectionTabs
      items={[
        { href: "/automations", label: t("automations") },
        { href: "/flows", label: t("flows") },
        { href: "/agents", label: t("aiAgents") },
        { href: "/autopilot", label: t("autopilot") },
      ]}
    />
  );
}
