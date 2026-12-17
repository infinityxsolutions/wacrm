import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'
import { verifyPageAccessToken, GraphApiError } from '@/lib/facebook-leads/graph'
import { supabaseAdmin } from '@/lib/facebook-leads/config'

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
      tokenEncrypted = encrypt(pageAccessToken)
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

    const { data } = await db
      .from('facebook_leads_config')
      .select('page_id, is_active, messenger_enabled, messenger_ai_enabled, comments_ai_enabled')
      .eq('account_id', accountId)
      .single()
    return NextResponse.json({ config: toPublicShape(data) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[facebook-leads/config POST]', err)
    return NextResponse.json({ error: 'Failed to save configuration' }, { status: 500 })
  }
}
