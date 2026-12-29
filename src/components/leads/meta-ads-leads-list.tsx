'use client';

import { useEffect, useState } from 'react';
import { Loader2, Settings } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { FacebookLeadsConfig } from '@/components/settings/facebook-leads-config';

interface FieldDatum {
  name: string;
  /** Meta leaves this out for some fields, such as `inbox_url`. */
  values?: string[];
}

interface MetaLead {
  id: string;
  leadgen_id: string;
  form_id: string | null;
  ad_id: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  adset_name: string | null;
  ad_name: string | null;
  platform: string | null;
  field_data: FieldDatum[] | null;
  contact_id: string | null;
  created_at: string;
}

/** `are_you_located_in_jaipur?` -> `Are you located in jaipur?` — Meta's question keys are the
 * advertiser's own question text, slugified; this just undoes the slugging for display. */
function humanizeFieldName(name: string): string {
  const spaced = name.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function leadDisplayName(fields: FieldDatum[] | null): string {
  const byName = (key: string) => fields?.find((f) => f.name === key)?.values?.[0];
  return byName('full_name') ?? byName('first_name') ?? 'Facebook lead';
}

function leadPhone(fields: FieldDatum[] | null): string | null {
  return fields?.find((f) => f.name === 'phone_number')?.values?.[0] ?? null;
}

const CORE_FIELDS = new Set(['full_name', 'first_name', 'last_name', 'phone_number', 'email']);

export function MetaAdsLeadsList() {
  const [leads, setLeads] = useState<MetaLead[] | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/facebook-leads/recent').catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return void setState('failed');
      const data = (await res.json()) as { leads: MetaLead[] };
      setLeads(data.leads);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Leads from Meta Ads</h1>
          <p className="text-sm text-muted-foreground">
            Everyone who filled in an Instant Form on a Facebook or Instagram lead-gen ad, with
            every question they answered — not just the name and phone that became a contact.
          </p>
        </div>
        <Button variant="outline" size="icon" onClick={() => setSettingsOpen(true)} aria-label="Meta Ads lead settings">
          <Settings className="size-4" />
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent leads</CardTitle>
          <CardDescription>Newest first, up to the last 50 submissions.</CardDescription>
        </CardHeader>
        <CardContent>
          {state === 'loading' && (
            <div className="flex items-center gap-2 py-10 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading…
            </div>
          )}
          {state === 'failed' && (
            <p className="text-sm text-destructive">Couldn&apos;t load leads. Refresh to try again.</p>
          )}
          {state === 'ready' && leads && leads.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No leads yet. Once the Page connection and webhook below are set up, submissions show
              up here within a few seconds.
            </p>
          )}
          {state === 'ready' && leads && leads.length > 0 && (
            <Accordion className="w-full">
              {leads.map((lead) => {
                const customFields = (lead.field_data ?? []).filter(
                  (f) => !CORE_FIELDS.has(f.name) && f.values?.length,
                );
                return (
                  <AccordionItem key={lead.id} value={lead.id}>
                    <AccordionTrigger className="hover:no-underline">
                      <div className="flex w-full flex-wrap items-center justify-between gap-2 pr-2 text-left">
                        <div>
                          <div className="font-medium">{leadDisplayName(lead.field_data)}</div>
                          <div className="text-xs text-muted-foreground">
                            {[leadPhone(lead.field_data), new Date(lead.created_at).toLocaleString()]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {lead.ad_name && (
                            <span className="hidden text-xs text-muted-foreground sm:inline">{lead.ad_name}</span>
                          )}
                          {lead.contact_id ? (
                            <Badge variant="outline">Became a contact</Badge>
                          ) : (
                            <Badge variant="destructive">No contact created</Badge>
                          )}
                        </div>
                      </div>
                    </AccordionTrigger>
                    <AccordionContent>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1 text-xs text-muted-foreground">
                          <div>
                            <span className="font-medium text-foreground">Form:</span>{' '}
                            {lead.form_id ?? '—'}
                          </div>
                          <div>
                            <span className="font-medium text-foreground">Campaign:</span>{' '}
                            {lead.campaign_name ?? '—'}
                          </div>
                          <div>
                            <span className="font-medium text-foreground">Ad set:</span>{' '}
                            {lead.adset_name ?? '—'}
                          </div>
                          <div>
                            <span className="font-medium text-foreground">Ad:</span> {lead.ad_name ?? '—'}
                          </div>
                          <div>
                            <span className="font-medium text-foreground">Platform:</span>{' '}
                            {lead.platform ?? '—'}
                          </div>
                        </div>
                        <div className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm">
                          {customFields.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              No custom questions on this form — just name/phone/email.
                            </p>
                          ) : (
                            customFields.map((f) => (
                              <div key={f.name} className="flex flex-col">
                                <span className="text-xs text-muted-foreground">{humanizeFieldName(f.name)}</span>
                                <span className="font-medium">{f.values?.join(', ') || '—'}</span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                );
              })}
            </Accordion>
          )}
        </CardContent>
      </Card>

      <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
          {/* FacebookLeadsConfig renders its own title + description (SettingsPanelHead), so the
              sheet's own heading is kept screen-reader-only to avoid a duplicate "Leads from
              Meta Ads" line stacked on top of it. */}
          <SheetHeader className="sr-only">
            <SheetTitle>Meta Ads lead settings</SheetTitle>
            <SheetDescription>Page connection, Messenger and webhook setup.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6 pt-10">
            <FacebookLeadsConfig />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
