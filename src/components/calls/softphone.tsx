"use client";

/**
 * The agent's browser softphone — registers as the account's Plivo
 * Endpoint (see 086_plivo_endpoints.sql + /api/plivo/endpoint) so
 * inbound WhatsApp-voice calls ring here first, before falling back to
 * the AI (src/app/api/plivo/whatsapp-webhook/route.ts). One of these
 * mounted anywhere keeps the agent "on the line" for as long as the
 * tab stays open; closing the tab just means calls skip straight to
 * the AI, same as if no agent were connected at all.
 *
 * Plivo's Web SDK is a singleton tied to the page (it opens its own
 * WebSocket + manages getUserMedia), so this component owns one
 * `Plivo.Client` instance for its whole mounted lifetime and tears it
 * down on unmount.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PhoneCall, PhoneOff, Mic, MicOff, Sparkles, Loader2, Radio, Wand2, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Client as PlivoClient } from "plivo-browser-sdk/client";

interface CoachTurn {
  role: "agent" | "coach";
  text: string;
}

type LineStatus = "off" | "connecting" | "online" | "login-failed" | "unsupported";
type CallState = "idle" | "incoming" | "in-call" | "ending";

interface IncomingCallInfo {
  callUUID: string;
  callerName: string;
}

const AI_FALLBACK_SECONDS = 20; // mirrors buildDialEndpointThenContinueXml's default ringSeconds

export function Softphone() {
  const [line, setLine] = useState<LineStatus>("off");
  const [call, setCall] = useState<CallState>("idle");
  const [incoming, setIncoming] = useState<IncomingCallInfo | null>(null);
  const [muted, setMuted] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [ringLeft, setRingLeft] = useState(AI_FALLBACK_SECONDS);
  const [expanded, setExpanded] = useState(false);

  // Live call-coach: the agent jots what the caller just said and gets a
  // suggested line back (no ASR feed yet, see /api/plivo/call-assist).
  const [coachOpen, setCoachOpen] = useState(false);
  const [coachNote, setCoachNote] = useState("");
  const [coachTurns, setCoachTurns] = useState<CoachTurn[]>([]);
  const [coachLoading, setCoachLoading] = useState(false);

  const clientRef = useRef<PlivoClient | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearTimers = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (ringTimerRef.current) clearInterval(ringTimerRef.current);
    timerRef.current = null;
    ringTimerRef.current = null;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let client: PlivoClient | null = null;

    (async () => {
      setLine("connecting");
      const res = await fetch("/api/plivo/endpoint", { method: "POST" }).catch(() => null);
      if (!res || !res.ok) {
        if (!cancelled) setLine("off");
        return;
      }
      const { username, password } = (await res.json()) as { username: string; password: string };
      if (cancelled) return;

      const PlivoModule = (await import("plivo-browser-sdk")).default;
      const plivo = new PlivoModule({
        debug: "ERROR",
        permOnClick: false,
        enableTracking: false,
      });
      client = plivo.client;
      clientRef.current = client;

      if (!client.webRTC()) {
        setLine("unsupported");
        return;
      }

      client.on("onLogin", () => !cancelled && setLine("online"));
      client.on("onLoginFailed", () => !cancelled && setLine("login-failed"));
      client.on("onLogout", () => !cancelled && setLine("off"));

      client.on("onIncomingCall", (callerName: string, extraHeaders: Record<string, string>, callUUID: string) => {
        if (cancelled) return;
        setIncoming({ callUUID, callerName: callerName || "Unknown caller" });
        setCall("incoming");
        setExpanded(true);
        setRingLeft(AI_FALLBACK_SECONDS);
        ringTimerRef.current = setInterval(() => {
          setRingLeft((s) => (s <= 1 ? 0 : s - 1));
        }, 1000);
      });

      const resetToIdle = () => {
        clearTimers();
        setCall("idle");
        setIncoming(null);
        setElapsed(0);
        setMuted(false);
        setCoachOpen(false);
        setCoachTurns([]);
        setCoachNote("");
      };

      client.on("onIncomingCallCanceled", resetToIdle);
      client.on("onCallFailed", resetToIdle);
      client.on("onCallTerminated", resetToIdle);

      client.on("onCallAnswered", () => {
        if (cancelled) return;
        if (ringTimerRef.current) clearInterval(ringTimerRef.current);
        setCall("in-call");
        setElapsed(0);
        timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
      });

      client.login(username, password);
    })();

    return () => {
      cancelled = true;
      clearTimers();
      client?.logout();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const answer = useCallback(() => {
    if (!incoming) return;
    clientRef.current?.answer(incoming.callUUID, "ignore");
  }, [incoming]);

  const decline = useCallback(() => {
    if (!incoming) return;
    clientRef.current?.reject(incoming.callUUID);
    clearTimers();
    setCall("idle");
    setIncoming(null);
  }, [incoming, clearTimers]);

  const hangup = useCallback(() => {
    clientRef.current?.hangup();
    clearTimers();
    setCall("ending");
    setTimeout(() => {
      setCall("idle");
      setIncoming(null);
      setElapsed(0);
    }, 300);
  }, [clearTimers]);

  const toggleMute = useCallback(() => {
    if (!clientRef.current) return;
    if (muted) clientRef.current.unmute();
    else clientRef.current.mute();
    setMuted((m) => !m);
  }, [muted]);

  const askCoach = useCallback(async () => {
    const note = coachNote.trim();
    if (!note || coachLoading) return;
    const nextTurns: CoachTurn[] = [...coachTurns, { role: "agent", text: note }];
    setCoachTurns(nextTurns);
    setCoachNote("");
    setCoachLoading(true);
    try {
      const res = await fetch("/api/plivo/call-assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turns: nextTurns.map((t) => ({ role: t.role === "coach" ? "coach" : "agent", text: t.text })),
          fromNumber: incoming?.callerName ?? undefined,
        }),
      });
      const data = (await res.json()) as { suggestion?: string; error?: string };
      setCoachTurns((prev) => [
        ...prev,
        { role: "coach", text: res.ok && data.suggestion ? data.suggestion : data.error || "Couldn't get a suggestion." },
      ]);
    } catch {
      setCoachTurns((prev) => [...prev, { role: "coach", text: "Couldn't reach the coach — check your connection." }]);
    } finally {
      setCoachLoading(false);
    }
  }, [coachNote, coachTurns, coachLoading, incoming]);

  if (line === "off" || line === "unsupported") return null;

  const formattedElapsed = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  const ringPct = Math.round((ringLeft / AI_FALLBACK_SECONDS) * 100);

  return (
    <div className="fixed bottom-5 right-5 z-[60] flex flex-col items-end gap-3">
      {/* ---- Incoming call / in-call card ---- */}
      {(call === "incoming" || call === "in-call" || call === "ending") && (
        <div className="w-[320px] overflow-hidden rounded-2xl border border-border/60 bg-card/95 shadow-2xl backdrop-blur-md animate-in slide-in-from-bottom-4 fade-in duration-300">
          <div className="relative overflow-hidden bg-gradient-to-br from-teal-500 via-cyan-500 to-indigo-600 px-5 pb-5 pt-6 text-white">
            <div className="absolute -top-10 -right-10 size-40 rounded-full bg-white/10 blur-2xl" />
            <div className="absolute -bottom-12 -left-8 size-32 rounded-full bg-black/10 blur-2xl" />

            <div className="relative flex items-center gap-3">
              <div className="relative flex size-14 shrink-0 items-center justify-center">
                {call === "incoming" && (
                  <span className="absolute inset-0 animate-ping rounded-full bg-white/30" />
                )}
                <span
                  className={cn(
                    "relative flex size-12 items-center justify-center rounded-full bg-white/20 text-lg font-semibold backdrop-blur-sm",
                    call === "incoming" && "animate-pulse",
                  )}
                >
                  {incoming?.callerName?.charAt(0).toUpperCase() || <PhoneCall className="size-5" />}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{incoming?.callerName ?? "Call"}</p>
                <p className="flex items-center gap-1 text-xs text-white/80">
                  <Radio className="size-3" />
                  WhatsApp voice call
                </p>
              </div>
            </div>

            {call === "incoming" && (
              <div className="relative mt-4 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-white/85">
                  <span className="flex items-center gap-1">
                    <Sparkles className="size-3" />
                    AI picks up if you don&apos;t answer
                  </span>
                  <span>{ringLeft}s</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full rounded-full bg-white transition-all duration-1000 ease-linear"
                    style={{ width: `${ringPct}%` }}
                  />
                </div>
              </div>
            )}

            {call === "in-call" && (
              <p className="relative mt-3 text-xs font-medium tabular-nums text-white/90">
                {formattedElapsed} · connected
              </p>
            )}
          </div>

          <div className="flex items-center justify-center gap-3 bg-card px-5 py-4">
            {call === "incoming" && (
              <>
                <button
                  onClick={decline}
                  className="flex size-12 items-center justify-center rounded-full bg-rose-500/10 text-rose-600 transition hover:bg-rose-500/20"
                  aria-label="Decline"
                >
                  <PhoneOff className="size-5" />
                </button>
                <button
                  onClick={answer}
                  className="flex size-12 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 transition hover:bg-emerald-600"
                  aria-label="Answer"
                >
                  <PhoneCall className="size-5" />
                </button>
              </>
            )}
            {call === "in-call" && (
              <>
                <button
                  onClick={toggleMute}
                  className={cn(
                    "flex size-11 items-center justify-center rounded-full transition",
                    muted ? "bg-amber-500/15 text-amber-600" : "bg-muted text-muted-foreground hover:bg-muted/70",
                  )}
                  aria-label={muted ? "Unmute" : "Mute"}
                >
                  {muted ? <MicOff className="size-5" /> : <Mic className="size-5" />}
                </button>
                <button
                  onClick={() => setCoachOpen((o) => !o)}
                  className={cn(
                    "flex size-11 items-center justify-center rounded-full transition",
                    coachOpen
                      ? "bg-violet-500/15 text-violet-600"
                      : "bg-muted text-muted-foreground hover:bg-muted/70",
                  )}
                  aria-label="Toggle call coach"
                  title="AI call coach"
                >
                  <Wand2 className="size-5" />
                </button>
                <button
                  onClick={hangup}
                  className="flex size-12 items-center justify-center rounded-full bg-rose-500 text-white shadow-lg shadow-rose-500/30 transition hover:bg-rose-600"
                  aria-label="Hang up"
                >
                  <PhoneOff className="size-5" />
                </button>
              </>
            )}
            {call === "ending" && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
          </div>

          {/* ---- Live call coach ---- */}
          {call === "in-call" && coachOpen && (
            <div className="border-t bg-gradient-to-b from-violet-50/60 to-transparent px-4 pb-4 pt-3 dark:from-violet-950/20">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-violet-700 dark:text-violet-300">
                <Sparkles className="size-3.5" />
                AI call coach
              </div>

              {coachTurns.length > 0 && (
                <div className="mb-2 max-h-40 space-y-2 overflow-y-auto pr-1">
                  {coachTurns.map((t, i) => (
                    <div
                      key={i}
                      className={cn(
                        "rounded-lg px-3 py-1.5 text-xs leading-relaxed",
                        t.role === "agent"
                          ? "bg-muted text-foreground"
                          : "border border-violet-200 bg-white text-violet-900 shadow-sm dark:border-violet-900/40 dark:bg-violet-950/40 dark:text-violet-100",
                      )}
                    >
                      {t.role === "coach" && <span className="mr-1 font-semibold">Say:</span>}
                      {t.text}
                    </div>
                  ))}
                  {coachLoading && (
                    <div className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                      <Loader2 className="size-3 animate-spin" />
                      Thinking of the best reply…
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                <input
                  value={coachNote}
                  onChange={(e) => setCoachNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void askCoach();
                    }
                  }}
                  placeholder="What did they just say?"
                  className="flex-1 rounded-full border bg-background px-3 py-1.5 text-xs outline-none ring-violet-400 focus:ring-2"
                />
                <button
                  onClick={() => void askCoach()}
                  disabled={coachLoading || !coachNote.trim()}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-violet-600 text-white transition hover:bg-violet-700 disabled:opacity-40"
                  aria-label="Get suggestion"
                >
                  <Send className="size-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---- Idle status pill ---- */}
      {call === "idle" && (
        <button
          onClick={() => setExpanded((e) => !e)}
          className={cn(
            "group flex items-center gap-2 rounded-full border border-border/60 bg-card/90 px-3.5 py-2 text-xs font-medium shadow-lg backdrop-blur-md transition hover:shadow-xl",
          )}
        >
          <span className="relative flex size-2">
            <span
              className={cn(
                "absolute inline-flex h-full w-full rounded-full opacity-75",
                line === "online" ? "animate-ping bg-emerald-400" : "bg-amber-400",
              )}
            />
            <span
              className={cn(
                "relative inline-flex size-2 rounded-full",
                line === "online" ? "bg-emerald-500" : line === "login-failed" ? "bg-rose-500" : "bg-amber-500",
              )}
            />
          </span>
          <span className="text-foreground">
            {line === "online" ? "You're on the line" : line === "login-failed" ? "Softphone offline" : "Connecting…"}
          </span>
          {line === "online" && <Sparkles className="size-3.5 text-muted-foreground group-hover:text-primary" />}
        </button>
      )}

      {call === "idle" && expanded && (
        <div className="max-w-[260px] rounded-xl border border-border/60 bg-card/95 px-3.5 py-2.5 text-xs text-muted-foreground shadow-lg backdrop-blur-md animate-in fade-in slide-in-from-bottom-2 duration-200">
          {line === "online" ? (
            <>
              Inbound WhatsApp calls ring here first. If you don&apos;t pick up in{" "}
              {AI_FALLBACK_SECONDS}s, your AI assistant takes over automatically.
            </>
          ) : (
            "Reconnecting your softphone — this only takes a moment."
          )}
        </div>
      )}
    </div>
  );
}
