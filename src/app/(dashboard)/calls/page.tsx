"use client";

/**
 * Standalone "Calls" workspace — a left "Recents" rail (one row per
 * past call, like a chat app's conversation list) plus a main panel
 * that's either the dial pad / contact search / reminders, or a
 * selected call's live-bubble transcript. CallButton's ActiveCallOverlay
 * handles the big circular avatar + live transcript for a call you just
 * placed; selecting a past call here reuses the same transcript bubbles
 * for review.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Phone, Search, Clock, Check, Loader2, PhoneOutgoing, PhoneIncoming, PhoneMissed } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { CallButton } from "@/components/calls/call-button";
import { CallTranscriptBubbles } from "@/components/calls/call-transcript-bubbles";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { cn } from "@/lib/utils";
import type { Contact } from "@/types";
import type { ChatMessage } from "@/lib/ai/types";

interface CallTask {
  id: string;
  title: string;
  description: string | null;
  due_at: string | null;
  contact_id: string | null;
  contact: { id: string; name: string | null; phone: string } | null;
}

interface RecentCall {
  id: string;
  direction: "inbound" | "outbound";
  status: string;
  created_at: string;
  duration_seconds: number;
  ai_transcript: ChatMessage[] | null;
  contact: { id: string; name: string | null; phone: string } | null;
  pstn_number: string | null;
}

function callIcon(call: RecentCall) {
  if (call.status === "missed") return PhoneMissed;
  return call.direction === "outbound" ? PhoneOutgoing : PhoneIncoming;
}

/** mm:ss, or null for calls that never connected (missed/failed/ringing-only). */
function formatDuration(seconds: number): string | null {
  if (!seconds || seconds <= 0) return null;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function CallsPage() {
  const t = useTranslations("Calls");
  const { accountId } = useAuth();

  const [dialNumber, setDialNumber] = useState("");
  const [search, setSearch] = useState("");
  const [completingId, setCompletingId] = useState<string | null>(null);

  const [recentCalls, setRecentCalls] = useState<RecentCall[]>([]);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);

  // Fetched results remember which account / query they belong to, so the
  // loading flags are derived during render instead of being set
  // synchronously inside the effects (react-hooks/set-state-in-effect).
  // `undefined` = nothing fetched yet, so the reminders list starts loading.
  const [taskResult, setTaskResult] = useState<{ accountId: string | undefined; rows: CallTask[] }>({
    accountId: undefined,
    rows: [],
  });
  const [contactResult, setContactResult] = useState<{ query: string; rows: Contact[] }>({
    query: "",
    rows: [],
  });

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from("calls")
        .select(
          "id, direction, status, created_at, duration_seconds, ai_transcript, pstn_number, contact:contacts(id, name, phone)",
        )
        .eq("account_id", accountId)
        .order("created_at", { ascending: false })
        .limit(30);
      if (!cancelled) setRecentCalls((data as unknown as RecentCall[]) ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from("tasks")
        .select("id, title, description, due_at, contact_id, contact:contacts(id, name, phone)")
        .eq("account_id", accountId)
        .eq("status", "open")
        .in("source", ["call_missed", "call_callback_request"])
        .order("due_at", { ascending: true, nullsFirst: true })
        .limit(50);
      if (!cancelled) setTaskResult({ accountId, rows: (data as unknown as CallTask[]) ?? [] });
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const tasks = taskResult.rows;
  const loadingTasks = taskResult.accountId !== accountId;

  const query = search.trim();
  const searchActive = Boolean(accountId) && query.length >= 2;

  useEffect(() => {
    if (!accountId || query.length < 2) return;
    let cancelled = false;
    const handle = setTimeout(async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from("contacts")
        .select("*")
        .eq("account_id", accountId)
        .or(`name.ilike.%${query}%,phone.ilike.%${query}%`)
        .limit(20);
      if (!cancelled) setContactResult({ query, rows: (data as Contact[]) ?? [] });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, accountId]);

  const contacts = searchActive && contactResult.query === query ? contactResult.rows : [];
  const loadingContacts = searchActive && contactResult.query !== query;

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
        setTaskResult((prev) => ({ ...prev, rows: prev.rows.filter((task) => task.id !== taskId) }));
      }
      setCompletingId(null);
    },
    [t],
  );

  const isDialable = /^\+?[1-9]\d{6,14}$/.test(dialNumber.trim());
  const selectedCall = recentCalls.find((c) => c.id === selectedCallId) ?? null;

  return (
    <div className="flex h-[calc(100vh-0px)] min-h-0">
      {/* Recents rail — one row per past call, like a chat app's conversation list */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-border bg-card/40 md:flex">
        <div className="border-b border-border p-3">
          <h2 className="text-sm font-semibold text-foreground">{t("recentsTitle")}</h2>
        </div>
        <div className="flex-1 overflow-y-auto">
          {recentCalls.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">{t("noRecentCalls")}</p>
          ) : (
            recentCalls.map((call) => {
              const Icon = callIcon(call);
              const label = call.contact?.name || call.contact?.phone || call.pstn_number || t("unknownNumber");
              return (
                <button
                  key={call.id}
                  onClick={() => setSelectedCallId(call.id)}
                  className={cn(
                    "flex w-full items-center gap-2 border-b border-border/40 px-3 py-2.5 text-left hover:bg-muted/60",
                    selectedCallId === call.id && "bg-muted",
                  )}
                >
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      call.status === "missed" ? "text-destructive" : "text-muted-foreground",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-foreground">{label}</p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {new Date(call.created_at).toLocaleString()}
                      {formatDuration(call.duration_seconds) && ` · ${formatDuration(call.duration_seconds)}`}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main panel */}
      <div className="flex-1 overflow-y-auto">
        {selectedCall ? (
          <div className="mx-auto max-w-2xl space-y-4 p-4 md:p-6">
            <button
              onClick={() => setSelectedCallId(null)}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              {t("backToDialer")}
            </button>
            <div className="flex items-center justify-between rounded-xl border border-border bg-card p-4">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  {selectedCall.contact?.name || selectedCall.contact?.phone || selectedCall.pstn_number}
                </p>
                <p className="text-xs text-muted-foreground">
                  {new Date(selectedCall.created_at).toLocaleString()} ·{" "}
                  {Math.floor(selectedCall.duration_seconds / 60)}:
                  {String(selectedCall.duration_seconds % 60).padStart(2, "0")}
                </p>
              </div>
              <CallButton
                phone={selectedCall.contact?.phone || selectedCall.pstn_number}
                contactId={selectedCall.contact?.id}
                contactName={selectedCall.contact?.name}
                variant="labeled"
              />
            </div>
            <div className="rounded-xl border border-border bg-card p-4">
              <CallTranscriptBubbles transcript={selectedCall.ai_transcript ?? []} />
            </div>
          </div>
        ) : (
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
                <CallButton phone={isDialable ? dialNumber.trim() : null} variant="labeled" />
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
                          {task.due_at ? new Date(task.due_at).toLocaleString() : t("dueAnytime")}
                          {task.description ? ` · ${task.description}` : ""}
                        </p>
                      </div>
                      <CallButton
                        phone={task.contact?.phone}
                        contactId={task.contact_id ?? undefined}
                        contactName={task.contact?.name}
                      />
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
                      <CallButton phone={contact.phone} contactId={contact.id} contactName={contact.name} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
