"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  CheckCircle2,
  HelpCircle,
  Loader2,
  Mic,
  MicOff,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { AiKnowledgeQuestion } from "@/types";

// Minimal shape for the Web Speech API — not in lib.dom.d.ts, and only
// needed here, so it's typed locally rather than pulled in as a dependency.
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognition(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function extractTranscript(event: unknown): string {
  // SpeechRecognitionEvent.results is a SpeechRecognitionResultList —
  // array-like, not a real array, so index into it directly.
  const results = (event as { results?: ArrayLike<ArrayLike<{ transcript: string }>> })
    .results;
  if (!results) return "";
  let out = "";
  for (let i = 0; i < results.length; i++) {
    out += results[i][0]?.transcript ?? "";
  }
  return out;
}

function QuestionCard({
  question,
  onHandled,
}: {
  question: AiKnowledgeQuestion;
  onHandled: (id: string) => void;
}) {
  const t = useTranslations("KnowledgeGaps");
  const [answer, setAnswer] = useState("");
  const [submitting, setSubmitting] = useState<"answer" | "dismiss" | null>(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechSupported = getSpeechRecognition() !== null;

  const toggleMic = useCallback(() => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition = getSpeechRecognition();
    if (!Recognition) {
      toast.error(t("micUnsupported"));
      return;
    }
    const recognition = new Recognition();
    recognition.lang = typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";
    recognition.interimResults = true;
    recognition.continuous = true;
    // Start from whatever's already typed so dictation appends rather
    // than overwrites a partial manual edit.
    const base = answer.trim();
    recognition.onresult = (event: unknown) => {
      const transcript = extractTranscript(event);
      setAnswer(base ? `${base} ${transcript}` : transcript);
    };
    recognition.onerror = () => {
      setListening(false);
      toast.error(t("micError"));
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }, [listening, answer, t]);

  useEffect(() => {
    return () => recognitionRef.current?.stop();
  }, []);

  const submit = useCallback(
    async (action: "answer" | "dismiss") => {
      if (action === "answer" && !answer.trim()) {
        toast.error(t("answerRequired"));
        return;
      }
      setSubmitting(action);
      try {
        const res = await fetch(`/api/ai/knowledge-questions/${question.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            action === "answer" ? { action, answer: answer.trim() } : { action },
          ),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          toast.error(body?.error ?? t("saveFailed"));
          return;
        }
        toast.success(action === "answer" ? t("savedToast") : t("dismissedToast"));
        onHandled(question.id);
      } finally {
        setSubmitting(null);
      }
    },
    [answer, onHandled, question.id, t],
  );

  return (
    <li className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10">
          <HelpCircle className="h-4 w-4 text-primary" />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-sm font-medium text-foreground">{question.question}</p>
          <div className="relative">
            <Textarea
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder={t("answerPlaceholder")}
              rows={3}
              className="pr-11"
            />
            {speechSupported && (
              <button
                type="button"
                onClick={toggleMic}
                aria-pressed={listening}
                aria-label={listening ? t("micStop") : t("micStart")}
                title={listening ? t("micStop") : t("micStart")}
                className={cn(
                  "absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full transition-colors",
                  listening
                    ? "animate-pulse bg-destructive text-destructive-foreground"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => submit("answer")}
              disabled={submitting !== null}
            >
              {submitting === "answer" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              {t("saveAnswer")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => submit("dismiss")}
              disabled={submitting !== null}
            >
              {submitting === "dismiss" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <X className="h-4 w-4" />
              )}
              {t("dismiss")}
            </Button>
            {listening && (
              <span className="text-xs text-muted-foreground">{t("micListening")}</span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

export default function KnowledgeGapsPage() {
  const t = useTranslations("KnowledgeGaps");
  const [questions, setQuestions] = useState<AiKnowledgeQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/ai/knowledge-questions");
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      setError(body?.error ?? t("loadFailed"));
      return;
    }
    const all = (body?.questions ?? []) as AiKnowledgeQuestion[];
    setError(null);
    setQuestions(all.filter((q) => q.status === "pending"));
  }, [t]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const handleHandled = useCallback((id: string) => {
    setQuestions((prev) => prev?.filter((q) => q.id !== id) ?? prev);
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {questions === null ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : questions.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/40">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <CheckCircle2 className="h-6 w-6 text-primary" />
          </div>
          <p className="mt-3 text-sm font-medium text-foreground">{t("emptyTitle")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("emptyDesc")}</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {questions.map((q) => (
            <QuestionCard key={q.id} question={q} onHandled={handleHandled} />
          ))}
        </ul>
      )}
    </div>
  );
}
