"use client";

/**
 * Shared "place an outbound call" control — the same `/api/plivo/call`
 * POST that `contact-sidebar.tsx` already used (inbox only). Pulled out
 * so Contacts, Pipelines, and the new `/calls` page can all offer the
 * same one-tap call button instead of each wiring the fetch themselves.
 */
import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { PhoneCall, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ActiveCallOverlay } from "./active-call-overlay";

interface CallButtonProps {
  phone: string | null | undefined;
  contactId?: string;
  conversationId?: string;
  contactName?: string | null;
  className?: string;
  /** Icon-only (default) vs a labeled button — pipelines/contacts use icon-only to fit tight rows. */
  variant?: "icon" | "labeled";
  onCallStarted?: () => void;
  /** Set false to skip the full-screen in-call overlay (e.g. if a caller wants its own handling). Defaults to true. */
  showOverlay?: boolean;
  /** 'pstn' (default) dials the contact's regular phone number via Plivo. 'whatsapp' places a Business-Initiated WhatsApp voice call instead (requires the contact to have granted call permission). */
  channel?: "pstn" | "whatsapp";
}

export function CallButton({
  phone,
  contactId,
  conversationId,
  contactName,
  className,
  variant = "icon",
  onCallStarted,
  showOverlay = true,
  channel = "pstn",
}: CallButtonProps) {
  const t = useTranslations("Inbox.sidebar");
  const [calling, setCalling] = useState(false);
  const [activeCallId, setActiveCallId] = useState<string | null>(null);

  const handleCall = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      if (!phone || calling) return;
      setCalling(true);
      try {
        const res = await fetch("/api/plivo/call", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to: phone, contactId, conversationId, channel }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || t("callFailed"));
        toast.success(t("callStarted", { phone }));
        if (showOverlay && body?.callId) setActiveCallId(body.callId);
        onCallStarted?.();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("callFailed"));
      } finally {
        setCalling(false);
      }
    },
    [phone, contactId, conversationId, calling, t, onCallStarted, showOverlay, channel],
  );

  if (!phone) return null;

  const overlay = activeCallId ? (
    <ActiveCallOverlay
      callId={activeCallId}
      phone={phone}
      contactName={contactName}
      onClose={() => setActiveCallId(null)}
    />
  ) : null;

  if (variant === "labeled") {
    return (
      <>
        <button
          type="button"
          onClick={handleCall}
          disabled={calling}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50",
            className,
          )}
        >
          {calling ? <Loader2 className="size-3.5 animate-spin" /> : <PhoneCall className="size-3.5" />}
          {t("call")}
        </button>
        {overlay}
      </>
    );
  }

  return (
    <>
    <button
      type="button"
      onClick={handleCall}
      disabled={calling}
      title={t("call")}
      aria-label={t("call")}
      style={{ cursor: calling ? "not-allowed" : "pointer" }}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg p-2 text-primary transition-colors hover:bg-primary/10 disabled:opacity-50",
        className,
      )}
    >
      {calling ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneCall className="h-4 w-4" />}
    </button>
    {overlay}
    </>
  );
}
