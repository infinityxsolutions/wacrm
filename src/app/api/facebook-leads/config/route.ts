import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import {
  canReadAds,
  GraphApiError,
  pageWebhookFields,
  resolvePageAccessToken,
  subscribePageWebhooks,
  verifyPageAccessToken,
} from '@/lib/facebook-leads/graph'
import { supabaseAdmin } from '@/lib/facebook-leads/config'
import { retryCampaigns } from '@/lib/leads/campaigns'

function toPublicShape(row: {
  page_id: string
  is_active: boolean
  messenger_enabled?: boolean
  messenger_ai_enabled?: boolean
  comments_ai_enabled?: boolean
}) {
  return {
    pageId: row.page_id,
    isActive: row.is_active,
    messengerEnabled: row.messenger_enabled ?? false,
    messengerAiEnabled: row.messenger_ai_enabled ?? false,
    commentsAiEnabled: row.comments_ai_enabled ?? false,
    webhookUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/facebook-leads/webhook`,
    messengerWebhookUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/facebook-messenger/webhook`,
  }
}

export async function GET() {
  try {
    const { accountId } = await requireRole('viewer')
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('facebook_leads_config')
      .select('page_id, is_active, messenger_enabled, messenger_ai_enabled, comments_ai_enabled')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) throw error
    if (!data) return NextResponse.json({ config: null })
    return NextResponse.json({ config: toPublicShape(data) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[facebook-leads/config GET]', err)
    return NextResponse.json({ error: 'Failed to load configuration' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await req.json()
    const pageId = typeof body.pageId === 'string' ? body.pageId.trim() : ''
    const pageAccessToken = typeof body.pageAccessToken === 'string' ? body.pageAccessToken.trim() : ''
    const messengerEnabled = Boolean(body.messengerEnabled)
    const messengerAiEnabled = Boolean(body.messengerAiEnabled)
    const commentsAiEnabled = Boolean(body.commentsAiEnabled)

    if (!pageId || !/^\d+$/.test(pageId)) {
      return NextResponse.json({ error: 'Enter a valid Facebook Page ID (numeric)' }, { status: 400 })
    }

    const db = supabaseAdmin()

    let tokenEncrypted: string
    let tokenPlain: string | null = pageAccessToken || null
    if (pageAccessToken) {
      try {
        await verifyPageAccessToken(pageId, pageAccessToken)
      } catch (err) {
        const message =
          err instanceof GraphApiError
            ? `Meta rejected this Page Access Token: ${err.message}`
            : 'Could not reach Meta to verify this token'
        return NextResponse.json({ error: message }, { status: 400 })
      }
      // Store the Page's own token even if a system-user token was pasted.
      const pageToken = (await resolvePageAccessToken(pageId, pageAccessToken)) ?? pageAccessToken
      tokenPlain = pageToken
      tokenEncrypted = encrypt(pageToken)
    } else {
      const { data: existing } = await db
        .from('facebook_leads_config')
        .select('page_access_token_encrypted')
        .eq('account_id', accountId)
        .maybeSingle()
      if (!existing) {
        return NextResponse.json({ error: 'Page Access Token is required' }, { status: 400 })
      }
      tokenEncrypted = existing.page_access_token_encrypted
      try {
        tokenPlain = decrypt(tokenEncrypted)
      } catch {
        tokenPlain = null
      }
      // An older save may hold a system-user token: upgrade it to the Page token.
      if (tokenPlain) {
        const pageToken = await resolvePageAccessToken(pageId, tokenPlain)
        if (pageToken && pageToken !== tokenPlain) {
          tokenPlain = pageToken
          tokenEncrypted = encrypt(pageToken)
        }
      }
    }

    const { error } = await db.from('facebook_leads_config').upsert(
      {
        account_id: accountId,
        page_id: pageId,
        page_access_token_encrypted: tokenEncrypted,
        messenger_enabled: messengerEnabled,
        messenger_ai_enabled: messengerAiEnabled,
        comments_ai_enabled: commentsAiEnabled,
      },
      { onConflict: 'account_id' },
    )
    if (error) throw error

    // Keep the pasted token too: the Page token stored above is not told which campaign a lead
    // came from. Saved on its own, so a failure here never loses the connection.
    let campaignAccess: boolean | undefined
    if (pageAccessToken) {
      campaignAccess = await canReadAds(pageAccessToken)
      const { error: adsError } = await db
        .from('facebook_leads_config')
        .update({ ads_token_encrypted: encrypt(pageAccessToken) })
        .eq('account_id', accountId)
      if (adsError) {
        campaignAccess = false
        console.error('[facebook-leads/config POST] saving the ads token failed:', adsError.message)
      } else {
        await retryCampaigns(db, accountId)
      }
    }

    // Subscribe the app to this Page's webhooks so leads, messages and
    // comments actually arrive. The settings are saved either way; the
    // result is shown to the user.
    const fields = pageWebhookFields({ messengerEnabled, commentsAiEnabled })
    const subscription = tokenPlain
      ? await subscribePageWebhooks(pageId, tokenPlain, fields)
      : { ok: false as const, fields, error: 'The saved token could not be read; paste the token again' }
    if (!subscription.ok) console.error('[facebook-leads/config POST] page subscription failed:', subscription.error)

    const { data } = await db
      .from('facebook_leads_config')
      .select('page_id, is_active, messenger_enabled, messenger_ai_enabled, comments_ai_enabled')
      .eq('account_id', accountId)
      .single()
    return NextResponse.json({ config: toPublicShape(data), subscription, campaignAccess })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[facebook-leads/config POST]', err)
    return NextResponse.json({ error: 'Failed to save configuration' }, { status: 500 })
  }
}
