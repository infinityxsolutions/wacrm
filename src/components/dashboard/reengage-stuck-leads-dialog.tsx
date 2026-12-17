'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, MessageSquareWarning } from 'lucide-react';

import { createClient } from '@/lib/supabase/client';
import type { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';

/** Same {{1}}/{{name}} detection the send side uses, kept in sync by eye
 * rather than imported — this is a client component and the canonical
 * version (extractTemplateVariables) lives in a server-only module tree
 * alongside Meta-API secrets. Good enough for a UI hint; the API route
 * is the real gate on variable count. */
function templateVariableCount(bodyText: string): number {
  const keys = new Set<string>();
  for (const m of bodyText.matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)) keys.add(m[1]);
  return keys.size;
}

interface Preview {
  count: number;
  oldestInboundAt: string | null;
}

export function ReengageStuckLeadsDialog() {
  const t = useTranslations('Dashboard.overview.reengage');
  const format = useFormatter();

  const [open, setOpen] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [templateName, setTemplateName] = useState<string>('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingPreview(true);
    setPreview(null);
    setTemplateName('');

    async function load() {
      try {
        const [previewRes, templatesRes] = await Promise.all([
          fetch('/api/whatsapp/stuck-leads'),
          createClient()
            .from('message_templates')
            .select('*')
            .eq('status', 'APPROVED')
            .order('created_at', { ascending: false }),
        ]);
        const previewData = await previewRes.json();
        if (cancelled) return;
        if (!previewRes.ok) {
          toast.error(t('loadFailed'));
        } else {
          setPreview(previewData);
        }
        setTemplates(templatesRes.data ?? []);
      } catch {
        if (!cancelled) toast.error(t('loadFailed'));
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
    // Re-run only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const selected = templates.find((tmpl) => tmpl.name === templateName) ?? null;
  const varCount = selected ? templateVariableCount(selected.body_text) : 0;
  const tooManyVariables = varCount > 1;

  async function handleSend() {
    if (!templateName || !preview || preview.count === 0) return;
    setSending(true);
    try {
      const res = await fetch('/api/whatsapp/stuck-leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_name: templateName }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(t('sendFailed', { error: data.error ?? 'Unknown error' }));
        return;
      }
      toast.success(
        t('resultToast', {
          sent: data.sent,
          total: data.total,
          failedSuffix: data.failed > 0 ? t('resultFailedSuffix', { failed: data.failed }) : '',
        })
      );
      setOpen(false);
    } catch {
      toast.error(t('sendFailed', { error: 'Network error' }));
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            <MessageSquareWarning className="size-4" />
            {t('button')}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('dialogTitle')}</DialogTitle>
          <DialogDescription>{t('dialogDescription')}</DialogDescription>
        </DialogHeader>

        {loadingPreview ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : preview && preview.count === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">{t('noneStuck')}</p>
        ) : preview ? (
          <div className="space-y-4">
            <p className="text-sm text-foreground">
              {t('countLine', {
                count: preview.count,
                date: preview.oldestInboundAt
                  ? format.dateTime(new Date(preview.oldestInboundAt), { dateStyle: 'medium' })
                  : '',
              })}
            </p>

            <div className="space-y-2">
              <Label>{t('templateLabel')}</Label>
              {templates.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('noTemplates')}</p>
              ) : (
                <Select value={templateName} onValueChange={(v) => v && setTemplateName(v)}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder={t('templatePlaceholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {templates.map((tmpl) => (
                      <SelectItem key={tmpl.id} value={tmpl.name}>
                        {tmpl.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {selected && varCount === 1 ? (
                <p className="text-xs text-muted-foreground">{t('variableNote')}</p>
              ) : null}
              {tooManyVariables ? (
                <p className="text-xs text-status-critical">{t('tooManyVariables')}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t('cancel')}
          </Button>
          <Button
            onClick={handleSend}
            disabled={
              sending ||
              !templateName ||
              tooManyVariables ||
              !preview ||
              preview.count === 0
            }
          >
            {sending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              t('send', { count: preview?.count ?? 0 })
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
