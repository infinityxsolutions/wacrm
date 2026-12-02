'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Analytics {
  days: number;
  engaged: number;
  newConversations: number;
  inboundMessages: number;
  commentsHandled: number;
  automatedReplies: number;
  aiReplies: number;
  leads: { total: number; new: number; contacted: number; booked: number; won: number; lost: number };
  funnel: { engaged: number; leads: number; booked: number; won: number };
  rates: { leadRate: number; winRate: number };
  topAutomations: { id: string; name: string; hits: number; leads: number }[];
}

const DAYS = [7, 30, 90] as const;

/** The lead funnel: people engaged, leads with a phone number, booked, won. */
export function AnalyticsPanel() {
  const t = useTranslations('InstagramUi.analytics');
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch(`/api/instagram/analytics?days=${days}`);
      const json = (await res.json().catch(() => null)) as Analytics | null;
      if (cancelled) return;
      if (res.ok && json) {
        setData(json);
        setError(false);
      } else setError(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [days]);

  if (error) return <p className="text-sm text-muted-foreground">{t('failed')}</p>;
  if (!data) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;

  const steps = [
    { key: 'engaged', value: data.funnel.engaged },
    { key: 'leads', value: data.funnel.leads },
    { key: 'booked', value: data.funnel.booked },
    { key: 'won', value: data.funnel.won },
  ] as const;
  const top = Math.max(1, ...steps.map((s) => s.value));

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {DAYS.map((d) => (
          <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} onClick={() => setDays(d)}>
            {t('lastDays', { n: d })}
          </Button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('funnel')}</CardTitle>
          <CardDescription>{t('funnelDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {steps.map((s) => (
            <div key={s.key} className="space-y-1">
              <div className="flex justify-between text-sm">
                <span>{t(`step.${s.key}`)}</span>
                <span className="font-medium">{s.value}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((s.value / top) * 100)}%` }} />
              </div>
            </div>
          ))}
          <p className="pt-1 text-xs text-muted-foreground">{t('rates', { lead: data.rates.leadRate, win: data.rates.winRate })}</p>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(
          [
            ['newConversations', data.newConversations],
            ['inboundMessages', data.inboundMessages],
            ['commentsHandled', data.commentsHandled],
            ['automatedReplies', data.automatedReplies],
            ['aiReplies', data.aiReplies],
          ] as const
        ).map(([k, v]) => (
          <Card key={k}>
            <CardContent className="pt-6">
              <p className="text-2xl font-semibold">{v}</p>
              <p className="text-xs text-muted-foreground">{t(`stat.${k}`)}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('top')}</CardTitle>
        </CardHeader>
        <CardContent>
          {data.topAutomations.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noAutomations')}</p>
          ) : (
            <ul className="divide-y text-sm">
              {data.topAutomations.map((a) => (
                <li key={a.id} className="flex justify-between py-2">
                  <span className="truncate">{a.name}</span>
                  <span className="text-muted-foreground">{t('autoStats', { hits: a.hits, leads: a.leads })}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
