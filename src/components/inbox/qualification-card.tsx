'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { Badge } from '@/components/ui/badge';

interface FieldRow { key: string; label: string; sort_order: number }
interface QualRow { answers: Record<string, string> | null; ready_to_book: boolean; score: number; status: 'new' | 'qualifying' | 'qualified' | 'ready' }

/** What the AI has found out about this lead. Renders nothing when the business set up no questions. */
export function QualificationCard({ contactId }: { contactId: string }) {
  const t = useTranslations('QualificationUi');
  const [data, setData] = useState<{ fields: FieldRow[]; qual: QualRow | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const [f, q] = await Promise.all([
        supabase.from('qualification_fields').select('key, label, sort_order').eq('active', true).order('sort_order').limit(30),
        supabase.from('lead_qualification').select('answers, ready_to_book, score, status').eq('contact_id', contactId).maybeSingle(),
      ]);
      if (cancelled) return;
      setData({ fields: (f.data ?? []) as FieldRow[], qual: (q.data ?? null) as QualRow | null });
    })();
    return () => {
      cancelled = true;
    };
  }, [contactId]);

  if (!data || data.fields.length === 0) return null;
  const answers = data.qual?.answers ?? {};
  const status = data.qual?.status ?? 'new';

  return (
    <div className="mt-4 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{t('card.title')}</span>
        <Badge variant={status === 'ready' ? 'default' : 'secondary'}>{t(`status.${status}`)} · {data.qual?.score ?? 0}</Badge>
      </div>
      <dl className="mt-2 space-y-1 text-sm">
        {data.fields.map((f) => (
          <div key={f.key} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{f.label}</dt>
            <dd className="text-right">{answers[f.key] || <span className="text-muted-foreground">{t('card.unknown')}</span>}</dd>
          </div>
        ))}
      </dl>
      {data.qual?.ready_to_book && <p className="mt-2 text-xs font-medium text-primary">{t('card.wantsToBook')}</p>}
    </div>
  );
}
