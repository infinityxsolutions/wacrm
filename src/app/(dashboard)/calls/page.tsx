"use client";

/**
 * Standalone "Calls" workspace — a dial pad for an arbitrary number, a
 * searchable contact list to call from, and the open callback reminders
 * (tasks.source IN call_missed/call_callback_request) that need acting
 * on today. Everything here reuses existing pieces: CallButton wraps
 * the same `/api/plivo/call` the inbox sidebar already used, and the
 * reminders are the same `tasks` rows the 075 migration's missed-call
 * trigger (and now the callback-extraction webhook logic) already
 * creates — this page is the first place that actually surfaces them.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Phone, Search, Clock, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { CallButton } from "@/components/calls/call-button";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import type { Contact } from "@/types";

interface CallTask {
  id: string;
  title: string;
  description: string | null;
  due_at: string | null;
  contact_id: string | null;
  contact: { id: string; name: string | null; phone: string } | null;
}

export default function CallsPage() {
  const t = useTranslations("Calls");
  const { accountId } = useAuth();

  const [dialNumber, setDialNumber] = useState("");
  const [search, setSearch] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [tasks, setTasks] = useState<CallTask[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [completingId, setCompletingId] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    if (!accountId) return;
    setLoadingTasks(true);
    const supabase = createClient();
    const { data } = await supabase
      .from("tasks")
      .select("id, title, description, due_at, contact_id, contact:contacts(id, name, phone)")
      .eq("account_id", accountId)
      .eq("status", "open")
      .in("source", ["call_missed", "call_callback_request"])
      .order("due_at", { ascending: true, nullsFirst: true })
      .limit(50);
    setTasks((data as unknown as CallTask[]) ?? []);
    setLoadingTasks(false);
  }, [accountId]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    if (!accountId) return;
    const q = search.trim();
    if (q.length < 2) {
      setContacts([]);
      return;
    }
    setLoadingContacts(true);
    const supabase = createClient();
    const handle = setTimeout(async () => {
      const { data } = await supabase
        .from("contacts")
        .select("*")
        .eq("account_id", accountId)
        .or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
        .limit(20);
      setContacts((data as Contact[]) ?? []);
      setLoadingContacts(false);
    }, 300);
    return () => clearTimeout(handle);
  }, [search, accountId]);

  const markDone = useCallback(
    async (taskId: string) => {
      setCompletingId(taskId);
      const supabase = createClient();
      const { error } = await supabase
        .from("tasks")
        .update({ status: "done", completed_at: new Date().toISOString() })
        .eq("id", taskId);
      if (error) {
        toast.error(t("markDoneFailed"));
      } else {
        setTasks((prev) => prev.filter((task) => task.id !== taskId));
      }
      setCompletingId(null);
    },
    [t],
  );

  const isDialable = /^\+?[1-9]\d{6,14}$/.test(dialNumber.trim());

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      {/* Dial pad */}
      <div className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold text-foreground">{t("dialTitle")}</h2>
        <div className="flex items-center gap-2">
          <Input
            type="tel"
            value={dialNumber}
            onChange={(e) => setDialNumber(e.target.value)}
            placeholder={t("dialPlaceholder")}
            className="flex-1"
          />
          <CallButton
            phone={isDialable ? dialNumber.trim() : null}
            variant="labeled"
          />
        </div>
        {dialNumber.trim() && !isDialable && (
          <p className="mt-1.5 text-xs text-destructive">{t("dialInvalid")}</p>
        )}
      </div>

      {/* Callbacks due */}
      <div className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Clock className="size-4" />
          {t("remindersTitle")}
        </h2>
        {loadingTasks ? (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : tasks.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t("noReminders")}</p>
        ) : (
          <ul className="space-y-2">
            {tasks.map((task) => (
              <li
                key={task.id}
                className="flex items-center gap-3 rounded-lg border border-border/60 bg-background px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{task.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {task.due_at
                      ? new Date(task.due_at).toLocaleString()
                      : t("dueAnytime")}
                    {task.description ? ` · ${task.description}` : ""}
                  </p>
                </div>
                <CallButton phone={task.contact?.phone} contactId={task.contact_id ?? undefined} />
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={completingId === task.id}
                  onClick={() => markDone(task.id)}
                  className="shrink-0"
                >
                  {completingId === task.id ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Check className="size-3.5" />
                  )}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Contact search */}
      <div className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold text-foreground">{t("searchTitle")}</h2>
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("searchPlaceholder")}
            className="pl-9"
          />
        </div>
        {loadingContacts ? (
          <div className="flex items-center justify-center py-4">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : search.trim().length < 2 ? (
          <p className="py-2 text-center text-xs text-muted-foreground">{t("searchHint")}</p>
        ) : contacts.length === 0 ? (
          <p className="py-2 text-center text-xs text-muted-foreground">{t("noContactsFound")}</p>
        ) : (
          <ul className="space-y-1">
            {contacts.map((contact) => (
              <li
                key={contact.id}
                className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 hover:bg-muted/50"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">
                    <Phone className="size-3.5" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm text-foreground">
                      {contact.name || contactHandle(contact)}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{contact.phone}</p>
                  </div>
                </div>
                <CallButton phone={contact.phone} contactId={contact.id} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
