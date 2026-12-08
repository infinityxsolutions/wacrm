"use client";

import { useTranslations } from "next-intl";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { useUnreadNotifications } from "@/hooks/use-unread-notifications";
import { SectionTabs } from "./section-tabs";

/** Shared sub-nav for the Conversations group: Inbox + Notifications. */
export function ConversationsTabs() {
  const t = useTranslations("Sidebar");
  const totalUnread = useTotalUnread();
  const unreadNotifications = useUnreadNotifications();

  return (
    <SectionTabs
      items={[
        { href: "/inbox", label: t("inbox"), badge: totalUnread },
        {
          href: "/notifications",
          label: t("notifications"),
          badge: unreadNotifications,
        },
      ]}
    />
  );
}
