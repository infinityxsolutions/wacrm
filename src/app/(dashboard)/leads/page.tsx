'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LEAD_CHANNELS, type Lead, type LeadGroup } from '@/lib/leads/list';

interface Payload {
  leads: Lead[];
  total: number;
  pageSize: number;
  groups: LeadGroup[];
  tags: { id: string; name: string }[];
}

const RANGES = [7, 30, 90, 365] as const;
const KNOWN_CHANNELS = new Set<string>(LEAD_CHANNELS);
const ANY = '__any__';
const SELECT_CLASS = 'h-9 max-w-full rounded-md border border-border bg-background px-2 text-sm text-foreground';

const chatHref = (l: Lead) =>
  l.kind === 'instagram'
    ? `/instagram?c=${l.conversation_id ?? l.id}`
    : l.kind === 'messenger'
      ? `/messenger?c=${l.conversation_id ?? l.id}`
      : l.conversation_id
        ? `/inbox?c=${l.conversation_id}`
        : null;

export default function LeadsPage() {
  return (
    <Suspense fallback={null}>
      <Leads />
    </Suspense>
  );
}

function Leads() {
  // The dashboard links here with ?channel= and ?days=.
  const params = useSearchParams();
  const linkedDays = Number(params.get('days'));
  const t = useTranslations('LeadsUi');
  const [days, setDays] = useState<number>((RANGES as readonly number[]).includes(linkedDays) ? linkedDays : 30);
  const [channel, setChannel] = useState(params.get('channel') ?? '');
  const [campaign, setCampaign] = useState(ANY);
  const [tag, setTag] = useState('');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const params = new URLSearchParams({ days: String(days), page: String(page) });
      if (channel) params.set('channel', channel);
      if (campaign !== ANY) params.set('campaign', campaign);
      if (tag) params.set('tag', tag);
      if (search) params.set('q', search);
      const res = await fetch(`/api/leads?${params}`).catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setState('failed');
      const payload = (await res.json()) as Payload;
      if (cancelled) return;
      setData(payload);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [days, channel, campaign, tag, search, page, reload]);

  const channelLabel = (c: string) => (KNOWN_CHANNELS.has(c) ? t(`channel.${c}`) : c);
  /** Every filter change goes back to the first page. */
  const change = (apply: () => void) => {
    apply();
    setPage(1);
  };

  if (state === 'failed') {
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
  if (!data) {
    return (
      <div className="flex items-center gap-2 p-6 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> {t('loading')}
      </div>
    );
  }

  const perChannel = new Map<string, number>();
  for (const g of data.groups) perChannel.set(g.channel, (perChannel.get(g.channel) ?? 0) + g.leads);
  const channels = [...perChannel.entries()].sort((a, b) => b[1] - a[1]);
  const everyLead = channels.reduce((sum, [, n]) => sum + n, 0);
  const inChannel = data.groups.filter((g) => !channel || g.channel === channel);
  const campaigns = [...new Set(inChannel.flatMap((g) => (g.campaign ? [g.campaign] : [])))].sort((a, b) => a.localeCompare(b));
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('period')}>
          {RANGES.map((d) => (
            <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} aria-pressed={days === d} onClick={() => change(() => setDays(d))}>
              {t('days', { days: d })}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('col.channel')}>
        {[['', everyLead] as [string, number], ...channels].map(([key, count]) => (
          <Button
            key={key || 'all'}
            size="sm"
            variant={channel === key ? 'default' : 'outline'}
            aria-pressed={channel === key}
            onClick={() =>
              change(() => {
                setChannel(key);
                setCampaign(ANY);
              })
            }
          >
            {key ? channelLabel(key) : t('allChannels')}
            <span className="ml-1 tabular-nums opacity-70">{count}</span>
          </Button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('campaignsTitle')}</CardTitle>
          <CardDescription>{t('campaignsHint')}</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {inChannel.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('col.campaign')}</TableHead>
                  <TableHead>{t('col.channel')}</TableHead>
                  <TableHead className="text-right">{t('col.leads')}</TableHead>
                  <TableHead className="text-right">{t('stage.qualified')}</TableHead>
                  <TableHead className="text-right">{t('stage.booked')}</TableHead>
                  <TableHead className="text-right">{t('stage.won')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inChannel.map((g) => (
                  <TableRow key={`${g.channel}:${g.campaign ?? ''}`}>
                    <TableCell>
                      <button
                        type="button"
                        className="text-left hover:underline"
                        onClick={() =>
                          change(() => {
                            setChannel(g.channel);
                            setCampaign(g.campaign ?? '');
                          })
                        }
                      >
                        {g.campaign ?? <span className="text-muted-foreground">{t('noCampaign')}</span>}
                      </button>
                    </TableCell>
                    <TableCell>{channelLabel(g.channel)}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.leads}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.qualified}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.booked}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.won}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="space-y-3">
          <CardTitle>{t('count', { count: data.total })}</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={t('search')}
              aria-label={t('search')}
              className="w-full sm:w-56"
            />
            <select
              className={SELECT_CLASS}
              value={campaign}
              aria-label={t('col.campaign')}
              onChange={(e) => change(() => setCampaign(e.target.value))}
            >
              <option value={ANY}>{t('allCampaigns')}</option>
              <option value="">{t('noCampaign')}</option>
              {campaigns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select className={SELECT_CLASS} value={tag} aria-label={t('col.tags')} onChange={(e) => change(() => setTag(e.target.value))}>
              <option value="">{t('allTags')}</option>
              {data.tags.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.leads.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('col.lead')}</TableHead>
                    <TableHead>{t('col.channel')}</TableHead>
                    <TableHead>{t('col.campaign')}</TableHead>
                    <TableHead>{t('col.tags')}</TableHead>
                    <TableHead>{t('col.stage')}</TableHead>
                    <TableHead>{t('col.received')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.leads.map((l) => {
                    const href = chatHref(l);
                    return (
                      <TableRow key={`${l.kind}:${l.id}`}>
                        <TableCell>
                          <div className="font-medium">{l.name || t('unnamed')}</div>
                          <div className="text-xs text-muted-foreground">{l.phone || t('noPhone')}</div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{channelLabel(l.channel)}</TableCell>
                        <TableCell className="min-w-48 whitespace-normal">
                          <div className={l.campaign ? undefined : 'text-muted-foreground'}>{l.campaign ?? t('noCampaign')}</div>
                          {l.offer || l.ad_name ? (
                            <div className="text-xs text-muted-foreground">{t('ad', { ad: (l.offer || l.ad_name)! })}</div>
                          ) : null}
                          {l.ad_id && !l.campaign ? <div className="text-xs text-muted-foreground">{t('adId', { id: l.ad_id })}</div> : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex min-w-32 flex-wrap gap-1">
                            {l.tags.map((x) => (
                              <Badge key={x.id} variant="outline" style={{ borderColor: x.color }}>
                                {x.name}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={l.stage === 'new' ? 'secondary' : 'default'}>{t(`stage.${l.stage}`)}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {new Date(l.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                        </TableCell>
                        <TableCell className="text-right">
                          {href ? (
                            <Link href={href} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                              {t('openChat')}
                            </Link>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {pages > 1 ? (
            <div className="flex items-center justify-end gap-3 text-sm">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t('previous')}
              </Button>
              <span className="tabular-nums">{t('page', { page, pages })}</span>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                {t('next')}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
