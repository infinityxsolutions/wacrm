'use client';

import { FacebookLeadsConfig } from '@/components/settings/facebook-leads-config';
import { LeadsTabs } from '@/components/layout/leads-tabs';

// Promoted out of Settings into its own primary-nav destination — Meta
// Ads lead capture is a day-to-day growth channel, not an occasional
// account setting, so it gets a first-class spot next to Broadcasts /
// Instagram / Messenger rather than living a click deeper under
// Settings. The underlying config UI is unchanged (`FacebookLeadsConfig`
// already renders its own title + description via `SettingsPanelHead`,
// and still backs the `?tab=facebook-leads` Settings route too, so
// existing deep links keep working) — this page just gives it a direct
// home instead of wrapping it in a second, duplicate heading.
export default function MetaAdsLeadsPage() {
  return (
    <div className="space-y-6">
      <LeadsTabs />
      <FacebookLeadsConfig />
    </div>
  );
}
