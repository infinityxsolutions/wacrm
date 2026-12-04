'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, HelpCircle, Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { useTranslations } from 'next-intl';

interface KnowledgeQuestion {
  id: string;
  question: string;
  status: 'pending' | 'answered' | 'dismissed';
  created_at: string;
}

export function KnowledgeQuestionsCard({
  accountId,
  canEdit,
}: {
  accountId: string | null;
  canEdit: boolean;
}) {
  const [questions, setQuestions] = useState<KnowledgeQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const loadedAccountIdRef = useRef<string | null>(null);
  const t = useTranslations('Settings.knowledgeQuestions');

const fetchQuestions = useCallback(async () => {
  setLoading(true);
  try {
    const res = await fetch('/api/ai/knowledge-questions');
    const data = await res.json();
    if (res.ok) setQuestions(data.questions ?? []);
    else toast.error(data.error ?? t('loadFailed'));
  } catch {
    toast.error(t('loadFailed'));
  } finally {
    setLoading(false);
  }
}, [t]);

useEffect(() => {
  if (!accountId || loadedAccountIdRef.current === accountId) return;
  loadedAccountIdRef.current = accountId;
  void fetchQuestions();
}, [accountId, fetchQuestions]);

const pending = questions.filter((q) => q.status === 'pending');

const respond = async (id: string, action: 'answer' | 'dismiss') => {
  const answer = (drafts[id] ?? '').trim();
  if (action === 'answer' && !answer) {
    toast.error(t('answerRequired'));
    return;
  }
  setBusyId(id);
  try {
    const res = await fetch(`/api/ai/knowledge-questions/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, answer }),
    });
    const data = await res.json();
    if (res.ok) {
      toast.success(action === 'answer' ? t('answerSuccess') : t('dismissSuccess'));
      setQuestions((qs) => qs.filter((q) => q.id !== id));
      setDrafts((d) => {
        const next = { ...d };
        delete next[id];
        return next;
      });
    } else {
      toast.error(data.error ?? t('actionFailed'));
    }
  } catch {
    toast.error(t('actionFailed'));
  } finally {
    setBusyId(null);
  }
};

if (!loading && pending.length === 0) return null;

return (
  <Card>
  <CardHeader>
  <CardTitle className="flex items-center gap-2 text-base">
  <HelpCircle className="h-4 w-4" />
    {t('title')}
  </CardTitle>
  <CardDescription>{t('description')}</CardDescription>
  </CardHeader>
  <CardContent className="space-y-3">
    {loading ? (
    <Loader2 className="h-4 w-4 animate-spin" />
    ) : (
    pending.map((q) => (
      <div key={q.id} className="space-y-2 rounded-md border border-border p-3">
      <p className="text-sm font-medium text-foreground">{q.question}</p>
        {canEdit && (
        <div className="space-y-2">
        <Textarea
          value={drafts[q.id] ?? ''}
          onChange={(e) =>
            setDrafts((d) => ({ ...d, [q.id]: e.target.value }))
          }
          placeholder={t('answerPlaceholder')}
          rows={3}
          disabled={busyId === q.id}
          />
        <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => respond(q.id, 'dismiss')}
          disabled={busyId === q.id}
          >
        <X className="mr-1 h-4 w-4" />
          {t('dismiss')}
        </Button>
        <Button
          size="sm"
          onClick={() => respond(q.id, 'answer')}
          disabled={busyId === q.id}
          >
          {busyId === q.id ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
            <Check className="mr-1 h-4 w-4" />
            )}
          {t('saveAnswer')}
        </Button>
        </div>
        </div>
        )}
      </div>
      ))
    )}
  </CardContent>
  </Card>
  );
}
</Card>
