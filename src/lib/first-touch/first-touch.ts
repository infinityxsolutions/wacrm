import { isAiPaused } from '@/lib/ai-controls/controls'
import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Instant first message to a new lead.
//
// A person who fills in a lead form has not messaged the business, so WhatsApp
// only allows an approved template as the first message. This sends it at once,
// creates the conversation so the inbox and the AI can take over when they reply,
// and starts the follow-up clock so someone who never answers still gets nudged.
//
// It is safe to call twice for the same lead: a claim row (one live row per
// contact) makes the second call do nothing. Conversation lookup and sending are
// injected, so this module never touches Meta directly and is easy to test.
// ============================================================

export const DEFAULT_FIRST_TOUCH_TEMPLATE = 'lead_welcome'

export interface FirstTouchSettings {
  enabled: boolean
  templateName: string
  language: string
}

export const DEFAULT_FIRST_TOUCH: FirstTouchSettings = {
  enabled: false,
  templateName: DEFAULT_FIRST_TOUCH_TEMPLATE,
  language: 'en',
}

interface SettingsRow {
  enabled: boolean
  template_name: string
  language: string
}

export const FIRST_TOUCH_COLUMNS = 'enabled, template_name, language'

export function toFirstTouchSettings(row: SettingsRow | null): FirstTouchSettings {
  if (!row) return DEFAULT_FIRST_TOUCH
  return { enabled: row.enabled === true, templateName: row.template_name, language: row.language }
}

export async function loadFirstTouchSettings(db: SupabaseClient, accountId: string): Promise<FirstTouchSettings> {
  const { data } = await db.from('first_touch_settings').select(FIRST_TOUCH_COLUMNS).eq('account_id', accountId).maybeSingle()
  return toFirstTouchSettings((data as SettingsRow | null) ?? null)
}

export type FirstTouchStatus =
  | 'sent'
  | 'off'
  | 'no_contact'
  | 'no_phone'
  | 'already_sent'
  | 'already_talking'
  | 'opted_out'
  | 'no_template'
  | 'failed'

export interface FirstTouchResult {
  status: FirstTouchStatus
  detail?: string
}

export interface FirstTouchDeps {
  db: SupabaseClient
  /** Finds or creates the WhatsApp conversation for a phone number. */
  resolve: (accountId: string, phone: string, name: string | null) => Promise<{ conversationId: string; contactId: string }>
  /** Sends the approved template into that conversation. Throws on failure. */
  send: (args: { accountId: string; conversationId: string; templateName: string; language: string; params: string[] }) => Promise<void>
  now?: () => Date
}

/** A service named in a lead form field ("service", "interested in", ...), tidied for a message. */
export function pickServiceFromFields(fieldData: readonly { name: string; values?: string[] }[]): string | null {
  const skip = /^(full_name|first_name|last_name|name|phone|phone_number|email|city|state|zip|post_code|street_address)$/i
  for (const f of fieldData) {
    if (skip.test(f.name)) continue
    if (!/service|interest|package|looking|requirement|enquir|inquir|need/i.test(f.name)) continue
    const value = f.values?.[0]?.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (value) return value.slice(0, 40)
  }
  return null
}

/**
 * The service an ad is for, when its owner wrote "service: Dental implants" in the ad, ad set or
 * campaign name (parts are split by "|"). Lets a lead form name the treatment without asking the
 * person about it, which Meta does not allow for health services.
 */
export function pickServiceFromAd(names: readonly (string | null | undefined)[]): string | null {
  for (const name of names) {
    const value = name?.match(/(?:^|[|\s])service\s*[:=]\s*([^|]+)/i)?.[1]?.replace(/\s+/g, ' ').trim()
    if (value) return value.slice(0, 40)
  }
  return null
}

/** The number in the "+<country code><number>" form the sender needs, or null when it has no country code. */
export function toDialable(phone: string): string | null {
  const compact = phone.trim().replace(/[\s().-]/g, '')
  if (/^\+\d{8,15}$/.test(compact)) return compact
  if (/^\d{11,15}$/.test(compact)) return `+${compact}`
  return null
}

function firstNameOf(name: string | null, phone: string): string {
  const n = (name ?? '').trim()
  // A contact created from a bare number is named after it; that is not a name to greet.
  if (!n || n === phone || /^[+\d\s()-]+$/.test(n)) return 'there'
  return n.split(/\s+/)[0]!.slice(0, 30)
}

export async function sendFirstTouch(
  deps: FirstTouchDeps,
  args: { accountId: string; contactId: string; source: string; service?: string | null },
): Promise<FirstTouchResult> {
  const { db } = deps
  const now = (deps.now ?? (() => new Date()))()
  const settings = await loadFirstTouchSettings(db, args.accountId)
  if (!settings.enabled) return { status: 'off' }
  if (await isAiPaused(db, args.accountId)) return { status: 'off' }

  const { data: contactRow } = await db
    .from('contacts')
    .select('name, phone')
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  const contact = contactRow as { name: string | null; phone: string | null } | null
  if (!contact) return { status: 'no_contact' }
  const phone = (contact.phone ?? '').trim()
  if (!phone) return { status: 'no_phone' }

  // Claim the lead. The partial unique index lets only one live row exist per contact.
  const claim = await db
    .from('first_touch_log')
    .insert({ account_id: args.accountId, contact_id: args.contactId, source: args.source.slice(0, 40), status: 'sending' })
    .select('id')
    .single()
  if (claim.error || !claim.data) {
    if (claim.error?.code === '23505') return { status: 'already_sent' }
    console.error('[first-touch] could not record the attempt:', claim.error?.message)
    return { status: 'failed', detail: 'could not record the attempt' }
  }
  const logId = (claim.data as { id: string }).id

  const finish = async (status: 'sent' | 'failed' | 'skipped', detail: string) => {
    await db.from('first_touch_log').update({ status, detail: detail.slice(0, 300) }).eq('id', logId)
  }

  try {
    const dialable = toDialable(phone)
    if (!dialable) {
      const detail = 'the phone number has no country code'
      await finish('failed', detail)
      return { status: 'no_phone', detail }
    }
    const { conversationId } = await deps.resolve(args.accountId, dialable, contact.name)

    // Someone who is already in a conversation does not need a cold opener.
    const { data: talking } = await db.from('messages').select('id').eq('conversation_id', conversationId).limit(1)
    if (((talking as unknown[] | null) ?? []).length > 0) {
      await finish('skipped', 'already in a conversation')
      return { status: 'already_talking' }
    }

    // Respect an opt-out recorded on this conversation.
    const { data: nurture } = await db
      .from('nurture_contacts')
      .select('id, opted_out')
      .eq('channel', 'whatsapp')
      .eq('conversation_id', conversationId)
      .maybeSingle()
    if ((nurture as { opted_out?: boolean } | null)?.opted_out === true) {
      await finish('skipped', 'opted out')
      return { status: 'opted_out' }
    }

    // A first message to a stranger must be an approved template.
    const { data: tmpl } = await db
      .from('message_templates')
      .select('id')
      .eq('account_id', args.accountId)
      .eq('name', settings.templateName)
      .eq('status', 'APPROVED')
      .limit(1)
      .maybeSingle()
    if (!tmpl) {
      const detail = `template "${settings.templateName}" is not approved yet`
      await finish('failed', detail)
      return { status: 'no_template', detail }
    }

    await deps.send({
      accountId: args.accountId,
      conversationId,
      templateName: settings.templateName,
      language: settings.language,
      params: [firstNameOf(contact.name, phone), (args.service ?? '').trim() || 'our services'],
    })

    // Start the follow-up clock. If they never reply, the nurture engine nudges them later.
    if (!nurture) {
      await db.from('nurture_contacts').insert({
        account_id: args.accountId,
        channel: 'whatsapp',
        conversation_id: conversationId,
        contact_id: args.contactId,
        stage: 'lead',
        last_inbound_at: now.toISOString(),
      })
    }
    await finish('sent', '')
    return { status: 'sent' }
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'send failed'
    console.error('[first-touch] failed:', args.contactId, detail)
    await finish('failed', detail)
    return { status: 'failed', detail }
  }
}
