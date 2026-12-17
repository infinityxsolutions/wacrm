'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCurrency } from '@/lib/currency';
import type { FunnelGroup, FunnelReport, LostLead } from '@/lib/analytics/funnel';
import { LeadsTabs } from '@/components/layout/leads-tabs';

interface Payload {
  report: FunnelReport;
  lostLeads: LostLead[];
  minAgeHours: number;
  currency: string;
  averageListPriceMinor: number | null;
  ceilingMinor: number | null;
}

const RANGES = [7, 30, 90] as const;
const KNOWN_SOURCES = new Set(['facebook_lead_ad', 'instagram', 'whatsapp', 'website', 'google_lead_form', 'unknown']);
const KNOWN_STATUSES = new Set(['new', 'qualifying', 'qualified', 'ready']);

export default function FunnelPage() {
  const t = useTranslations('FunnelUi');
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch(`/api/analytics/funnel?days=${days}`).catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setState('failed');
      setData((await res.json()) as Payload);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [days, reload]);

  const sourceLabel = (s: string) => (KNOWN_SOURCES.has(s) ? t(`source.${s}`) : s);
  const money = (n: number) => formatCurrency(n, data?.currency);

  if (state === 'loading' && !data) {
    return (
      <div className="flex items-center gap-2 p-6 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> {t('loading')}
      </div>
    );
  }
  if (state === 'failed' || !data) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-destructive">{t('loadFailed')}</p>
        <Button
          variant="outline"
          onClick={() => {
            setState('loading');
            setReload((n) => n + 1);
          }}
        >
          {t('retry')}
        </Button>
      </div>
    );
  }

  const { report, lostLeads } = data;
  const { totals, rates } = report;
  const steps = [
    { key: 'leads', value: totals.leads, pct: 100, step: null as number | null },
    { key: 'qualified', value: totals.qualified, pct: rates.qualified, step: rates.qualified },
    { key: 'booked', value: totals.booked, pct: rates.booked, step: rates.bookedOfQualified },
    { key: 'won', value: totals.won, pct: rates.won, step: rates.wonOfBooked },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <LeadsTabs />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <div className="flex gap-2" role="group" aria-label={t('range.label')}>
          {RANGES.map((d) => (
            <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} onClick={() => setDays(d)}>
              {t('range.days', { days: d })}
            </Button>
          ))}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('funnelTitle')}</CardTitle>
          <CardDescription>{t('funnelHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {totals.leads === 0 ? (
            <p className="text-sm text-muted-foreground">{t('emptyFunnel')}</p>
          ) : (
            steps.map((s) => (
              <div key={s.key} className="space-y-1">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-medium">{t(`step.${s.key}`)}</span>
                  <span className="tabular-nums">
                    <strong>{s.value}</strong>
                    {s.key === 'leads' ? null : (
                      <span className="ml-2 text-muted-foreground">
                        {t('ofLeads', { pct: s.pct })}
                        {' · '}
                        {t('ofPrevious', { pct: s.step ?? 0 })}
                      </span>
                    )}
                  </span>
                </div>
                <div className="h-3 overflow-hidden rounded bg-muted">
                  <div className="h-full rounded bg-primary" style={{ width: `${Math.max(s.pct, s.value > 0 ? 2 : 0)}%` }} />
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader>
            <CardDescription>{t('unconverted')}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{totals.unconverted}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">{t('unconvertedHint')}</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>{t('conversion')}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{rates.won}%</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">{t('conversionHint', { won: totals.won, leads: totals.leads })}</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>{t('wonValue')}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{money(totals.wonValue)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">{t('wonValueHint')}</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>{t('openValue')}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{money(totals.openValue)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">{t('openValueHint')}</CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('ceilingTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          {data.ceilingMinor !== null && data.averageListPriceMinor !== null ? (
            <p>
              {t('ceilingText', {
                amount: money(data.ceilingMinor / 100),
                count: totals.unconverted,
                price: money(data.averageListPriceMinor / 100),
              })}
            </p>
          ) : (
            <p className="text-muted-foreground">
              {totals.unconverted === 0 ? t('ceilingNone') : t('ceilingNoPrices')}{' '}
              {totals.unconverted > 0 ? (
                <Link href="/prices" className="underline">
                  {t('openPrices')}
                </Link>
              ) : null}
            </p>
          )}
        </CardContent>
      </Card>

      <BreakdownTable title={t('bySource')} rows={report.bySource} first={t('col.source')} cell={(g) => sourceLabel(g.source)} t={t} />
      <BreakdownTable
        title={t('byCampaign')}
        hint={t('byCampaignHint')}
        rows={report.byCampaign}
        first={t('col.campaign')}
        cell={(g) => (
          <span>
            {g.campaign ?? t('noCampaign')}
            <span className="ml-2 text-xs text-muted-foreground">{sourceLabel(g.source)}</span>
          </span>
        )}
        t={t}
      />

      <Card>
        <CardHeader>
          <CardTitle>{t('lostTitle')}</CardTitle>
          <CardDescription>{t('lostHint', { hours: data.minAgeHours })}</CardDescription>
        </CardHeader>
        <CardContent>
          {lostLeads.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('lostEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('lost.name')}</TableHead>
                    <TableHead>{t('lost.source')}</TableHead>
                    <TableHead>{t('lost.added')}</TableHead>
                    <TableHead className="text-right">{t('lost.score')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lostLeads.map((l) => (
                    <TableRow key={l.contactId}>
                      <TableCell>
                        <div className="font-medium">{l.name || t('unnamed')}</div>
                        <a className="text-xs text-muted-foreground underline" href={`tel:+${l.phone.replace(/\D/g, '')}`}>
                          {l.phone}
                        </a>
                        <div className="mt-1 flex flex-wrap gap-1">
                          <Badge variant="outline">{KNOWN_STATUSES.has(l.qualification) ? t(`qualification.${l.qualification}`) : l.qualification}</Badge>
                          {l.dealLost ? <Badge variant="destructive">{t('lost.dealLost')}</Badge> : null}
                          {l.optedOut ? <Badge variant="secondary">{t('lost.optedOut')}</Badge> : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div>{sourceLabel(l.source)}</div>
                        {l.campaign ? <div className="text-xs text-muted-foreground">{l.campaign}</div> : null}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{new Date(l.createdAt).toLocaleDateString()}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.score}</TableCell>
                      <TableCell className="text-right">
                        {l.conversationId ? (
                          <Link href={`/inbox?c=${l.conversationId}`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                            {t('lost.openChat')}
                          </Link>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function BreakdownTable({
  title,
  hint,
  rows,
  first,
  cell,
  t,
}: {
  title: string;
  hint?: string;
  rows: FunnelGroup[];
  first: string;
  cell: (g: FunnelGroup) => React.ReactNode;
  t: ReturnType<typeof useTranslations>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {hint ? <CardDescription>{hint}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('emptyFunnel')}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{first}</TableHead>
                  <TableHead className="text-right">{t('step.leads')}</TableHead>
                  <TableHead className="text-right">{t('step.qualified')}</TableHead>
                  <TableHead className="text-right">{t('step.booked')}</TableHead>
                  <TableHead className="text-right">{t('step.won')}</TableHead>
                  <TableHead className="text-right">{t('col.conversion')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((g) => (
                  <TableRow key={g.key}>
                    <TableCell>{cell(g)}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.leads}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.qualified}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.booked}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.won}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.rates.won}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
