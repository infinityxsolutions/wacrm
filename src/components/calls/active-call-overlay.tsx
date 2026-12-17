"use client";

/**
 * Full-screen "in call" overlay shown the moment CallButton places an
 * outbound call — the big pulsing circular avatar + live status +
 * live transcript the user asked for (modeled on a chat app's big
 * circular assistant avatar). Subscribes to Realtime on this one
 * `calls` row so status/duration/transcript update live as Plivo's
 * webhook writes to it, with no polling.
 *
 * "End call" actually ends the live PSTN leg via POST
 * /api/plivo/call/[id]/hangup (Plivo's DELETE /Call/{uuid}/ under the
 * hood) — there used to be nothing to hang up from here because that
 * route didn't exist; Close alone only ever dismissed the overlay
 * while the call kept ringing/running on the phone itself.
 *
 * Also shows a "Call script" panel: the account's business context and
 * closest knowledge-base passages (src/app/api/call-script), so an
 * agent placing or taking this call manually — not the AI voice agent —
 * has a pitch to read from and the live transcript to watch and
 * respond to.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { X, PhoneOff, Loader2, FileText } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { uniqueChannelName } from "@/lib/supabase/realtime-channel";
import { CallTranscriptBubbles } from "./call-transcript-bubbles";
import type { ChatMessage } from "@/lib/ai/types";

interface CallScript {
  businessContext: string | null;
  scriptPassages: string[];
}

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
  const [endingCall, setEndingCall] = useState(false);
  const [script, setScript] = useState<CallScript | null>(null);
  const [scriptOpen, setScriptOpen] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/call-script")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) setScript(data as CallScript);
      })
      .catch(() => {
        // Best-effort: a missing/failed script fetch should never block
        // the call itself from being placed/shown.
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const handleEndCall = async () => {
    if (endingCall) return;
    setEndingCall(true);
    try {
      const res = await fetch(`/api/plivo/call/${callId}/hangup`, { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || t("endCallFailed"));
      // Realtime subscription above will flip `status` to "completed"
      // once Plivo's own hangup webhook lands a moment later; setting it
      // here too makes the button/label feel instant either way.
      setCall((prev) => (prev ? { ...prev, status: "completed" } : prev));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("endCallFailed"));
    } finally {
      setEndingCall(false);
    }
  };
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

        {isActive && (
          <button
            onClick={handleEndCall}
            disabled={endingCall}
            aria-label={t("endCall")}
            className="flex items-center gap-2 rounded-full bg-destructive px-5 py-2.5 text-sm font-medium text-destructive-foreground shadow-lg transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {endingCall ? <Loader2 className="size-4 animate-spin" /> : <PhoneOff className="size-4" />}
            {t("endCall")}
          </button>
        )}

        {(script?.businessContext || (script?.scriptPassages?.length ?? 0) > 0) && (
          <div className="w-full max-w-md rounded-xl border border-border bg-card">
            <button
              onClick={() => setScriptOpen((v) => !v)}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-foreground"
            >
              <FileText className="size-3.5 shrink-0" />
              {t("scriptTitle")}
              <span className="ml-auto text-muted-foreground">{scriptOpen ? "−" : "+"}</span>
            </button>
            {scriptOpen && (
              <div className="max-h-[30vh] space-y-2 overflow-y-auto border-t border-border px-3 py-2 text-xs text-muted-foreground">
                {script?.businessContext && <p className="whitespace-pre-wrap">{script.businessContext}</p>}
                {script?.scriptPassages?.map((passage, i) => (
                  <p key={i} className="whitespace-pre-wrap border-t border-border/60 pt-2 first:border-t-0 first:pt-0">
                    {passage}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        {call?.ai_transcript && call.ai_transcript.length > 0 && (
          <div className="w-full max-w-md max-h-[40vh] overflow-y-auto rounded-xl border border-border bg-card p-3">
            <CallTranscriptBubbles transcript={call.ai_transcript} />
          </div>
        )}
      </div>
    </div>
  );
}
