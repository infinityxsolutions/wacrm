'use client';

import { MetaAdsLeadsList } from '@/components/leads/meta-ads-leads-list';

// Promoted out of Settings into its own primary-nav destination — Meta
// Ads lead capture is a day-to-day growth channel, not an occasional
// account setting, so it gets a first-class spot next to Broadcasts /
// Instagram / Messenger rather than living a click deeper under
// Settings. This page now shows the actual leads received (every
// custom question a form asked, not just the name/phone that became a
// contact) — the Page connection / token / webhook config that used to
// be the whole page moved into a Settings sheet reached from the gear
// icon (`FacebookLeadsConfig` itself is unchanged and still backs the
// `?tab=facebook-leads` Settings route too, so existing deep links keep
// working).
export default function MetaAdsLeadsPage() {
  return <MetaAdsLeadsList />;
}
