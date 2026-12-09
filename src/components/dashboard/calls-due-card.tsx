"use client";

/**
 * "Calls due" dashboard tile — surfaces the same `tasks` rows the
 * /calls page lists in full (missed-call follow-ups from the 075
 * migration's trigger, plus auto-detected callback requests from the
 * Plivo webhook's transcript extraction), so an agent glancing at the
 * dashboard sees "someone needs calling back" without opening Calls
 * first. Intentionally self-contained (own fetch, own loading state)
 * rather than threaded through `DashboardOverview` — it's a distinct,
 * independently-refreshing data source, not part of the KPI snapshot.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight, Loader2, Phone } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { CallButton } from "@/components/calls/call-button";

interface DueTask {
  id: string;
  title: string;
  due_at: string | null;
  contact_id: string | null;
  contact: { phone: string } | null;
}

export function CallsDueCard() {
  const t = useTranslations("Calls");
  const { accountId } = useAuth();
  const [tasks, setTasks] = useState<DueTask[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("tasks")
      .select("id, title, due_at, contact_id, contact:contacts(phone)")
      .eq("account_id", accountId)
      .eq("status", "open")
      .in("source", ["call_missed", "call_callback_request"])
      .order("due_at", { ascending: true, nullsFirst: true })
      .limit(5)
      .then(({ data }) => {
        if (!cancelled) setTasks((data as unknown as DueTask[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (tasks !== null && tasks.length === 0) return null;

  return (
    <div className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Phone className="size-4" />
          {t("remindersTitle")}
        </h3>
        <Link
          href="/calls"
          className="flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
        >
          {t("title")}
          <ChevronRight className="size-3" />
        </Link>
      </div>
      {tasks === null ? (
        <div className="flex items-center justify-center py-4">
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <ul className="space-y-1.5">
          {tasks.map((task) => (
            <li key={task.id} className="flex items-center gap-2 rounded-lg px-1 py-1">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-foreground">{task.title}</p>
                {task.due_at && (
                  <p className="truncate text-[11px] text-muted-foreground">
                    {new Date(task.due_at).toLocaleString()}
                  </p>
                )}
              </div>
              <CallButton phone={task.contact?.phone} contactId={task.contact_id ?? undefined} className="p-1.5" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
