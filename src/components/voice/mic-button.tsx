'use client';

import { Mic, MicOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** Round mic toggle that sits in the top-right corner of a text area. */
export function MicButton({
  listening,
  onToggle,
  disabled,
}: {
  listening: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations('KnowledgeGaps');
  const label = listening ? t('micStop') : t('micStart');
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-pressed={listening}
      aria-label={label}
      title={label}
      className={cn(
        'absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:opacity-50',
        listening
          ? 'animate-pulse bg-destructive text-destructive-foreground'
          : 'bg-muted text-muted-foreground hover:text-foreground',
      )}
    >
      {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
    </button>
  );
}
