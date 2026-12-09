"use client";

/**
 * Full-screen "in call" overlay shown the moment CallButton places an
 * outbound call — the big pulsing circular avatar + live status +
 * live transcript the user asked for (modeled on a chat app's big
 * circular assistant avatar). Subscribes to Realtime on this one
 * `calls` row so status/duration/transcript update live as Plivo's
 * webhook writes to it, with no polling.
 *
 * Purely a visual front for an existing PSTN call — there is nothing
 * to "hang up" from here (the call is on the phone network, not a
 * browser WebRTC session), so the only action is Close, which just
 * dismisses the overlay; the call keeps going on the phone itself.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { uniqueChannelName } from "@/lib/supabase/realtime-channel";
import { CallTranscriptBubbles } from "./call-transcript-bubbles";
import type { ChatMessage } from "@/lib/ai/types";

interface CallRowState {
  status: string;
  duration_seconds: number;
  ai_transcript: ChatMessage[] | null;
}

const ACTIVE_STATUSES = new Set(["ringing", "connecting", "in_progress"]);

function initials(name?: string | null, phone?: string | null) {
  const source = (name || phone || "?").trim();
  return source.charAt(0).toUpperCase();
}

export function ActiveCallOverlay({
  callId,
  phone,
  contactName,
  onClose,
}: {
  callId: string;
  phone: string;
  contactName?: string | null;
  onClose: () => void;
}) {
  const t = useTranslations("Calls");
  const [call, setCall] = useState<CallRowState | null>(null);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    supabase
      .from("calls")
      .select("status, duration_seconds, ai_transcript")
      .eq("id", callId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled && data) setCall(data as CallRowState);
      });

    const channel = supabase
      .channel(uniqueChannelName(`call-${callId}`))
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "calls", filter: `id=eq.${callId}` },
        (payload) => setCall(payload.new as CallRowState),
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [callId]);

  const status = call?.status ?? "ringing";
  const isActive = ACTIVE_STATUSES.has(status);
  const statusLabel =
    status === "ringing"
      ? t("statusRinging")
      : status === "connecting"
        ? t("statusConnecting")
        : status === "in_progress"
          ? t("statusInProgress")
          : status === "completed"
            ? t("statusCompleted")
            : status === "missed"
              ? t("statusMissed")
              : t("statusFailed");

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center bg-background/95 backdrop-blur-sm">
      <button
        onClick={onClose}
        aria-label={t("closeOverlay")}
        className="absolute top-4 right-4 flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
      >
        <X className="size-5" />
      </button>

      <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6">
        <div className="relative flex size-36 items-center justify-center">
          {isActive && (
            <span className="absolute inset-0 animate-ping rounded-full bg-teal-400/30" />
          )}
          <span
            className={`relative flex size-32 items-center justify-center rounded-full bg-gradient-to-br from-teal-300 via-cyan-400 to-blue-600 text-4xl font-semibold text-white shadow-xl ${
              isActive ? "animate-pulse" : ""
            }`}
          >
            {initials(contactName, phone)}
          </span>
        </div>

        <div className="text-center">
          <p className="text-lg font-semibold text-foreground">{contactName || phone}</p>
          {contactName && <p className="text-sm text-muted-foreground">{phone}</p>}
          <p className="mt-1 text-sm font-medium text-primary">{statusLabel}</p>
          {status === "in_progress" && call && (
            <p className="text-xs text-muted-foreground">
              {Math.floor(call.duration_seconds / 60)}:{String(call.duration_seconds % 60).padStart(2, "0")}
            </p>
          )}
        </div>

        {call?.ai_transcript && call.ai_transcript.length > 0 && (
          <div className="w-full max-w-md max-h-[40vh] overflow-y-auto rounded-xl border border-border bg-card p-3">
            <CallTranscriptBubbles transcript={call.ai_transcript} />
          </div>
        )}
      </div>
    </div>
  );
}
