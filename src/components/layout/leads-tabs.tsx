"use client";

import { useTranslations } from "next-intl";
import { SectionTabs } from "./section-tabs";

/**
 * Shared sub-nav for the three "where leads come from and how they move"
 * pages: Meta Leads, Capture Leads (website/Google lead forms), and the
 * Funnel. These used to be three unrelated stops scattered through the
 * Growth group; grouping them with one tab strip (same pattern as
 * AutomationTabs / ConversationsTabs) makes "everything about leads"
 * read and navigate as one place, without merging three pages' worth of
 * separately-shaped data (lead-ad config, capture-form config, funnel
 * analytics) into one risky mega-component.
 */
export function LeadsTabs() {
  const t = useTranslations("Sidebar");

  return (
    <SectionTabs
      items={[
        { href: "/leads/meta-ads", label: t("metaLeads") },
        { href: "/leads/capture", label: t("captureLeads") },
        { href: "/funnel", label: t("funnel") },
      ]}
    />
  );
}
