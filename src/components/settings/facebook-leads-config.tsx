'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Eye, EyeOff, Loader2, Megaphone, RefreshCw } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Switch } from '@/components/ui/switch';
import { SettingsPanelHead } from './settings-panel-head';

const MASKED_TOKEN = '••••••••••••••••';

interface ConfigShape {
  pageId: string;
  isActive: boolean;
  messengerEnabled: boolean;
  messengerAiEnabled: boolean;
  commentsAiEnabled: boolean;
  webhookUrl: string;
  messengerWebhookUrl: string;
  lastSyncedAt?: string | null;
  lastSyncError?: string | null;
  lastLeadAt?: string | null;
  failedLeads?: number;
}

const formatWhen = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never';

export function FacebookLeadsConfig() {
  const { canEditSettings } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<ConfigShape | null>(null);

  const [pageId, setPageId] = useState('');
  const [pageAccessToken, setPageAccessToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [messengerEnabled, setMessengerEnabled] = useState(false);
  const [messengerAiEnabled, setMessengerAiEnabled] = useState(false);
  const [commentsAiEnabled, setCommentsAiEnabled] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/facebook-leads/config');
        const data = await res.json();
        if (cancelled) return;
        if (data.config) {
          setConfig(data.config);
          setPageId(data.config.pageId);
          setMessengerEnabled(data.config.messengerEnabled);
          setMessengerAiEnabled(data.config.messengerAiEnabled);
          setCommentsAiEnabled(data.config.commentsAiEnabled ?? false);
        }
      } catch {
        // soft fail — form starts empty
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/facebook-leads/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pageId,
          pageAccessToken: pageAccessToken || undefined,
          messengerEnabled,
          messengerAiEnabled,
          commentsAiEnabled,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to save');
        return;
      }
      setConfig(data.config);
      setPageAccessToken('');
      const sub = data.subscription as { ok: boolean; fields: string[]; error?: string } | undefined;
      if (sub && !sub.ok) {
        toast.warning(
          `Settings saved, but Meta did not subscribe this Page to ${sub.fields.join(', ')}: ${sub.error}. Leads, messages and comments will not arrive until this works. Check that the token has pages_manage_metadata, then save again.`,
          { duration: 15000 },
        );
      } else if (sub) {
        toast.success(`Settings saved. Page subscribed to ${sub.fields.join(', ')}.`);
      } else {
        toast.success('Leads from Meta Ads settings saved');
      }
      if (data.campaignAccess === false) {
        toast.warning(
          'Leads will arrive, but without campaign names: this token has no ads_read permission. Create a system user token with ads_read, give that system user access to the ad account, and paste it here.',
          { duration: 15000 },
        );
      }
    } catch {
      toast.error('Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const reloadConfig = async () => {
    const res = await fetch('/api/facebook-leads/config').catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (data?.config) setConfig(data.config);
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/facebook-leads/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: 7 }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Could not pull leads');
        return;
      }
      if (data.error) {
        toast.warning(`Checked ${data.forms} form(s). ${data.error}`, { duration: 15000 });
      } else if (data.added > 0) {
        toast.success(`${data.added} missed lead(s) added from ${data.forms} form(s).`);
      } else {
        toast.success(`All ${data.seen} lead(s) from the last 7 days were already in the CRM.`);
      }
      await reloadConfig();
    } catch {
      toast.error('Could not pull leads');
    } finally {
      setSyncing(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="Leads from Meta Ads"
        description="Leads who fill in an Instant Form on your Facebook/Instagram lead-gen ads land here as contacts automatically, then your existing automations (New Contact Created) take it from there."
      />

      <Alert>
        <Megaphone className="h-4 w-4" />
        <AlertTitle>Page Access Token</AlertTitle>
        <AlertDescription>
          Paste a system user token (expiry Never) or the Page&apos;s own token: on Save, GrowthXAi fetches the Page token from Meta and stores that. It needs{' '}
          <code>pages_manage_metadata</code>, <code>pages_read_engagement</code> and{' '}
          <code>leads_retrieval</code>, plus <code>pages_messaging</code> for Messenger and{' '}
          <code>pages_manage_engagement</code> for comment replies. To see which campaign each lead came from,
          use a system user token that also has <code>ads_read</code> and access to the ad account. Saving subscribes the Page to the
          webhooks it needs automatically.
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>Facebook Page connection</CardTitle>
          <CardDescription>
            From Meta Business Suite → the connected Page → Settings, or developers.facebook.com →
            your app → Messenger/Page settings.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="fb-page-id">Facebook Page ID</Label>
            <Input
              id="fb-page-id"
              value={pageId}
              onChange={(e) => setPageId(e.target.value)}
              placeholder="1234567890123456"
              autoComplete="off"
              name="facebook-page-id"
              disabled={!canEditSettings}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="fb-page-token">Page Access Token</Label>
            <div className="relative">
              <Input
                id="fb-page-token"
                type={showToken ? 'text' : 'password'}
                // Not a login: stop Chrome filling a saved password in here,
                // which Meta then rejects as an unparseable token.
                autoComplete="new-password"
                name="facebook-page-access-token"
                data-1p-ignore
                data-lpignore="true"
                value={pageAccessToken}
                onChange={(e) => setPageAccessToken(e.target.value)}
                placeholder={config ? MASKED_TOKEN : 'Paste the long-lived Page Access Token'}
                disabled={!canEditSettings}
              />
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
                onClick={() => setShowToken((s) => !s)}
                tabIndex={-1}
              >
                {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {config && (
              <p className="text-xs text-muted-foreground">
                Leave blank to keep the token already saved.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">Facebook Messenger channel</p>
              <p className="text-xs text-muted-foreground">
                Needs the <code>pages_messaging</code> permission (separate App Review from Lead
                Ads&apos; <code>leads_retrieval</code>) on the same Page Access Token above.
              </p>
            </div>
            <Switch
              checked={messengerEnabled}
              onCheckedChange={setMessengerEnabled}
              disabled={!canEditSettings}
            />
          </div>
          {messengerEnabled && (
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">AI auto-reply on Messenger</p>
                <p className="text-xs text-muted-foreground">
                  Same AI Agent setup (provider, key, knowledge base) that answers WhatsApp.
                </p>
              </div>
              <Switch
                checked={messengerAiEnabled}
                onCheckedChange={setMessengerAiEnabled}
                disabled={!canEditSettings}
              />
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">AI replies to comments on your Page posts</p>
              <p className="text-xs text-muted-foreground">
                The AI answers new comments in public with one or two friendly sentences and invites the
                person to message you. It never writes a price, phone number or link in public, and hands
                complaints to you. Needs the <code>pages_manage_engagement</code> permission on the Page
                Access Token above and the <code>feed</code> webhook field. Stopped by the AI pause switch.
              </p>
            </div>
            <Switch
              checked={commentsAiEnabled}
              onCheckedChange={setCommentsAiEnabled}
              disabled={!canEditSettings}
            />
          </div>

          {canEditSettings && (
            <Button onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save
            </Button>
          )}
        </CardContent>
      </Card>

      {config && (
        <Card>
          <CardHeader>
            <CardTitle>Lead delivery</CardTitle>
            <CardDescription>
              Meta sends each new lead to GrowthXAi the moment the form is submitted. As a safety net,
              GrowthXAi also reads your lead forms every 30 minutes and adds any lead that did not
              arrive. A lead found more than a day late becomes a contact and alerts the owners, but
              gets no automatic message.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted-foreground">Last lead received</p>
                <p className="font-medium">{formatWhen(config.lastLeadAt)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Last check of your lead forms</p>
                <p className="font-medium">{formatWhen(config.lastSyncedAt)}</p>
              </div>
            </div>
            {config.lastSyncError && (
              <Alert variant="destructive">
                <AlertTitle>The last check failed</AlertTitle>
                <AlertDescription>
                  {config.lastSyncError}. Usually the Page token expired, lost <code>leads_retrieval</code>,
                  or the GrowthXAi app was removed in Meta Business Suite → Leads Access Manager. Paste a
                  new token above and save.
                </AlertDescription>
              </Alert>
            )}
            {(config.failedLeads ?? 0) > 0 && (
              <p className="text-xs text-muted-foreground">
                {config.failedLeads} lead(s) arrived but Meta would not give their details yet. They are
                completed automatically once the token works.
              </p>
            )}
            {canEditSettings && (
              <Button variant="outline" onClick={handleSync} disabled={syncing}>
                {syncing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
                Pull missed leads (last 7 days)
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {config && (
        <Card>
          <CardHeader>
            <CardTitle>Meta webhook setup</CardTitle>
            <CardDescription>
              In developers.facebook.com → your app → Webhooks, subscribe the <strong>Page</strong>{' '}
              product to <code>leadgen</code>, <code>messages</code>, <code>messaging_postbacks</code>{' '}
              and <code>feed</code> with this one callback URL. Meta allows a single Page callback URL
              per app, so leads, Messenger messages and comments for every connected Page all arrive
              here and are routed to the right account by Page ID.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Callback URL</Label>
              <Input readOnly value={config.webhookUrl} className="font-mono text-xs" />
            </div>
            <p className="text-xs text-muted-foreground">
              Verify Token: whatever is set as <code>FACEBOOK_LEADS_VERIFY_TOKEN</code> on the
              server (ask whoever deployed this for the value, or set your own and redeploy).
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
