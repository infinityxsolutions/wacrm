"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export interface SectionTabItem {
  href: string;
  label: string;
  /** Small unread/count badge, e.g. unread notification count. Omit if none. */
  badge?: number;
}

/**
 * Thin sub-nav strip shown at the top of a group of related pages that
 * live at separate routes (e.g. Inbox / Notifications, or Automations /
 * Flows / AI Agents / Autopilot). Keeps each page as its own route — no
 * risky merge of page logic — while making the group read and navigate
 * as one place, per the "everything related kept together" redesign.
 */
export function SectionTabs({ items }: { items: SectionTabItem[] }) {
  const pathname = usePathname();

  return (
    <div className="-mt-1 mb-4 flex gap-1 overflow-x-auto border-b border-border">
      {items.map((item) => {
        const isActive =
          pathname === item.href || pathname.startsWith(item.href + "/");
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-2 text-sm font-medium transition-colors",
              isActive
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {item.badge ? (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                {item.badge > 9 ? "9+" : item.badge}
              </span>
            ) : null}
            <span
              className={cn(
                "absolute inset-x-0 -bottom-px h-0.5 rounded-full",
                isActive ? "bg-primary" : "bg-transparent",
              )}
            />
          </Link>
        );
      })}
    </div>
  );
}
