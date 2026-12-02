'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, MessageCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

const STATUSES = ['new', 'contacted', 'booked', 'won', 'lost'] as const;
type Status = (typeof STATUSES)[number];

interface Lead {
  id: string;
  status: Status;
  name: string | null;
  username: string | null;
  phone: string;
  source: string;
  notes: string | null;
  captured_at: string;
}

async function api(url: string, init?: RequestInit): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Instagram leads (people who gave a phone number), with a status the team moves them through. */
export function LeadsPanel() {
  const t = useTranslations('InstagramUi.leads');
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [filter, setFilter] = useState<Status | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { ok, data } = await api(`/api/instagram/leads${filter ? `?status=${filter}` : ''}`);
      if (!cancelled && ok) setLeads((data as { leads: Lead[] }).leads ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [filter, reload]);

  const update = async (lead: Lead, patch: { status?: Status; notes?: string }) => {
    setSaving(lead.id);
    const { ok, data } = await api(`/api/instagram/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    setSaving(null);
    if (ok) setReload((n) => n + 1);
    else toast.error((data.error as string) ?? t('failed'));
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={filter === null ? 'default' : 'outline'} onClick={() => setFilter(null)}>
            {t('all')}
          </Button>
          {STATUSES.map((s) => (
            <Button key={s} size="sm" variant={filter === s ? 'default' : 'outline'} onClick={() => setFilter(s)}>
              {t(`status.${s}`)}
            </Button>
          ))}
        </div>
        {leads === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : leads.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="divide-y">
            {leads.map((l) => (
              <li key={l.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {l.username ? `@${l.username}` : (l.name ?? t('unknown'))} · +{l.phone}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t(`source.${l.source}`)} · {new Date(l.captured_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={l.status === 'won' ? 'secondary' : l.status === 'lost' ? 'destructive' : 'outline'}>{t(`status.${l.status}`)}</Badge>
                    <a
                      className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"
                      href={`https://wa.me/${l.phone}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <MessageCircle className="h-3.5 w-3.5" /> {t('whatsapp')}
                    </a>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {STATUSES.map((s) => (
                    <Button key={s} size="sm" variant={l.status === s ? 'default' : 'ghost'} disabled={saving === l.id || l.status === s} onClick={() => void update(l, { status: s })}>
                      {t(`status.${s}`)}
                    </Button>
                  ))}
                </div>
                <Input
                  key={`${l.id}-${l.notes ?? ''}`}
                  defaultValue={l.notes ?? ''}
                  maxLength={1000}
                  placeholder={t('notes')}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v !== (l.notes ?? '')) void update(l, { notes: v });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
