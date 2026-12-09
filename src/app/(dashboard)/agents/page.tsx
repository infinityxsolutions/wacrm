'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Bot, Sparkles, Settings2, BarChart3 } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { AiPlayground } from '@/components/agents/ai-playground';
import { AiUsageCard } from '@/components/agents/ai-usage';
import { AiConfig } from '@/components/settings/ai-config';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { AutomationTabs } from '@/components/layout/automation-tabs';

type Tab = 'playground' | 'setup' | 'usage';

// `useSearchParams` opts this page out of static prerendering unless it
// sits under a Suspense boundary (see settings/page.tsx for the same
// pattern) — needed so the sidebar's "Knowledge Base" link
// (/agents?tab=setup#knowledge-base) actually lands on Setup instead of
// always resetting to the configured/unconfigured default.
export default function AgentsPage() {
  return (
    <Suspense fallback={null}>
      <AgentsPageInner />
    </Suspense>
  );
}

function AgentsPageInner() {
  const t = useTranslations('Agents');
  const { accountRole } = useAuth();
  const canViewUsage = accountRole ? canEditSettings(accountRole) : false;
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const [tab, setTab] = useState<Tab>('playground');
  const [decided, setDecided] = useState(false);

  // An explicit `?tab=` (e.g. the sidebar's Knowledge Base shortcut)
  // wins outright. Otherwise land first-time users on Setup, returning
  // users on the Playground.
  useEffect(() => {
    if (requestedTab === 'playground' || requestedTab === 'setup' || requestedTab === 'usage') {
      setTab(requestedTab);
      setDecided(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/ai/config');
        const data = await res.json().catch(() => ({}));
        if (!cancelled) setTab(data?.configured ? 'playground' : 'setup');
      } catch {
        if (!cancelled) setTab('setup');
      } finally {
        if (!cancelled) setDecided(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [requestedTab]);

  // Once Setup is showing (whether from `?tab=setup` or the
  // not-configured-yet default), scroll straight to the knowledge base
  // card if that's what the link pointed at — the Setup tab is a tall
  // page and "Knowledge Base" from the sidebar should feel like a direct
  // destination, not a treasure hunt.
  useEffect(() => {
    if (!decided || tab !== 'setup') return;
    if (typeof window === 'undefined' || window.location.hash !== '#knowledge-base') return;
    const id = window.requestAnimationFrame(() => {
      document.getElementById('knowledge-base')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(id);
  }, [decided, tab]);

  return (
    <div>
      <AutomationTabs />
      <div className="flex items-center gap-2">
        <Bot className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          {t('title')}
        </h1>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {t('description')}
      </p>

      {decided && (
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          className="mt-6"
        >
          <TabsList>
            <TabsTrigger value="playground">
              <Sparkles className="mr-1.5 h-4 w-4" /> {t('tabPlayground')}
            </TabsTrigger>
            <TabsTrigger value="setup">
              <Settings2 className="mr-1.5 h-4 w-4" /> {t('tabSetup')}
            </TabsTrigger>
            {canViewUsage && (
              <TabsTrigger value="usage">
                <BarChart3 className="mr-1.5 h-4 w-4" /> {t('tabUsage')}
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="playground" className="mt-4">
            <AiPlayground onGoToSetup={() => setTab('setup')} />
          </TabsContent>

          <TabsContent value="setup" className="mt-4">
            <AiConfig />
          </TabsContent>

          {canViewUsage && (
            <TabsContent value="usage" className="mt-4">
              <AiUsageCard />
            </TabsContent>
          )}
        </Tabs>
      )}
    </div>
  );
}
