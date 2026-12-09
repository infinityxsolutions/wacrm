"use client";

/**
 * Renders a call's AI voice transcript (`calls.ai_transcript`, a
 * `ChatMessage[]`) as chat bubbles — customer on the right, the AI
 * voice assistant on the left behind a small circular avatar —
 * instead of the plain labeled-paragraph list contact-detail-view.tsx
 * originally used. Pulled out so both the contact "Calls" tab and the
 * new /calls page + ActiveCallOverlay can share one look.
 */
import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { ChatMessage } from "@/lib/ai/types";

export function CallTranscriptBubbles({ transcript }: { transcript: ChatMessage[] }) {
  const t = useTranslations("Calls");

  if (!transcript.length) {
    return <p className="py-2 text-center text-xs text-muted-foreground">{t("transcriptEmpty")}</p>;
  }

  return (
    <div className="space-y-2.5">
      {transcript.map((turn, i) => {
        const isCustomer = turn.role === "user";
        return (
          <div
            key={i}
            className={cn("flex items-end gap-2", isCustomer ? "flex-row-reverse" : "flex-row")}
          >
            {!isCustomer && (
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-teal-400 to-cyan-600">
                <Bot className="size-3.5 text-white" />
              </span>
            )}
            <div
              className={cn(
                "max-w-[80%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap",
                isCustomer
                  ? "rounded-br-sm bg-primary/15 text-foreground"
                  : "rounded-bl-sm bg-muted text-foreground",
              )}
            >
              {turn.content}
            </div>
          </div>
        );
      })}
    </div>
  );
}
