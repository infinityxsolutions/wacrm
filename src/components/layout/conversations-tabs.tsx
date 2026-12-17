"use client";

import { useTranslations } from "next-intl";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { useUnreadNotifications } from "@/hooks/use-unread-notifications";
import { SectionTabs } from "./section-tabs";

/**
 * Shared sub-nav for every customer-conversation channel: WhatsApp Inbox,
 * Messenger, Instagram, and Notifications. These used to live in three
 * separate, unrelated parts of the sidebar (Conversations vs. Growth),
 * even though they're the same job — "read and reply to a customer" —
 * just over a different channel. Grouping them with one tab strip (same
 * pattern as AutomationTabs) makes that single job read as one place,
 * without merging three channels' worth of fetch/send/realtime logic
 * into one risky mega-component.
 */
export function ConversationsTabs() {
  const t = useTranslations("Sidebar");
  const totalUnread = useTotalUnread();
  const unreadNotifications = useUnreadNotifications();

  return (
    <SectionTabs
      items={[
        { href: "/inbox", label: t("inbox"), badge: totalUnread },
        { href: "/messenger", label: t("messenger") },
        { href: "/instagram", label: t("instagram") },
        {
          href: "/notifications",
          label: t("notifications"),
          badge: unreadNotifications,
        },
      ]}
    />
  );
}
