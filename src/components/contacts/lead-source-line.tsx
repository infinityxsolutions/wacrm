import { Megaphone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LEAD_CHANNELS } from '@/lib/leads/list';
import type { Contact } from '@/types';

/** Where a contact came from and, for an ad lead, the campaign or ad behind it. */
export function LeadSourceLine({ contact }: { contact: Contact }) {
  const t = useTranslations('LeadsUi');
  const fromAd = Boolean(contact.ad_id || contact.ad_headline);
  const channel = (contact.source || (fromAd ? 'whatsapp' : 'unknown')) === 'whatsapp' && fromAd ? 'whatsapp_ad' : contact.source || 'unknown';
  const label = (LEAD_CHANNELS as readonly string[]).includes(channel) ? t(`channel.${channel}`) : channel;
  const detail = contact.campaign_name || contact.ad_headline;
  return (
    <span className="flex items-center gap-1">
      <Megaphone className="size-3" />
      {detail ? `${label}: ${detail}` : label}
    </span>
  );
}
