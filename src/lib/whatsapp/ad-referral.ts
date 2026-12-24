// The ad a WhatsApp chat came from. Meta adds a `referral` object to the first
// message after someone taps a click-to-WhatsApp ad (or a boosted post). Pure.

export interface WhatsAppReferral {
  source_type?: string
  source_id?: string
  source_url?: string
  headline?: string
  body?: string
  ctwa_clid?: string
}

export interface AdSource {
  ad_id: string
  ad_headline: string | null
  ad_click_id: string | null
  ad_clicked_at: string
}

const clean = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  return s ? s.slice(0, max) : null
}

/** What to store on the contact, or null when the message did not come from an ad. */
export function adSourceFromReferral(referral: WhatsAppReferral | undefined, at: string): AdSource | null {
  if (!referral || referral.source_type !== 'ad') return null
  const id = clean(referral.source_id, 64)
  if (!id) return null
  return {
    ad_id: id,
    ad_headline: clean(referral.headline, 200),
    ad_click_id: clean(referral.ctwa_clid, 500),
    ad_clicked_at: at,
  }
}

/** One line for the AI's instructions, or '' for someone who did not come from an ad. */
export function describeAdLead(contact: { source?: string | null; ad_id?: string | null; ad_headline?: string | null } | null): string {
  if (!contact) return ''
  if (contact.ad_id) {
    const headline = clean(contact.ad_headline, 200)
    return `This customer came to this chat from one of the business's ads${headline ? `, titled ${JSON.stringify(headline)}` : ''}. Treat them as an ad lead: if the instructions above give prices or offers for people who came from an ad, those apply to them.`
  }
  if (contact.source === 'facebook_lead_ad') {
    return "This customer filled in one of the business's ad forms. Treat them as an ad lead: if the instructions above give prices or offers for people who came from an ad, those apply to them."
  }
  return ''
}
