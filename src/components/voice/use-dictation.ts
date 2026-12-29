'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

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
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function extractTranscript(event: unknown): string {
  // SpeechRecognitionEvent.results is a SpeechRecognitionResultList —
  // array-like, not a real array, so index into it directly.
  const results = (event as { results?: ArrayLike<ArrayLike<{ transcript: string }>> }).results;
  if (!results) return '';
  let out = '';
  for (let i = 0; i < results.length; i++) {
    out += results[i][0]?.transcript ?? '';
  }
  return out;
}

/**
 * Speech to text in the browser, written into a text field. Dictation is added
 * after whatever the field already holds, never over it.
 */
export function useDictation({
  value,
  onChange,
  onError,
}: {
  value: string;
  onChange: (text: string) => void;
  onError: () => void;
}) {
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  /** Stops at once and ignores words still being recognised. */
  const cancel = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    recognition.onresult = recognition.onerror = recognition.onend = null;
    recognition.stop();
    recognitionRef.current = null;
    setListening(false);
  }, []);

  const toggle = useCallback(() => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition = getSpeechRecognition();
    if (!Recognition) return onError();
    const recognition = new Recognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = true;
    const base = value.trim();
    recognition.onresult = (event) => {
      const transcript = extractTranscript(event);
      onChange(base ? `${base} ${transcript}` : transcript);
    };
    recognition.onerror = () => {
      setListening(false);
      onError();
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }, [listening, value, onChange, onError]);

  useEffect(() => cancel, [cancel]);

  return { supported: getSpeechRecognition() !== null, listening, toggle, cancel };
}
