import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'
import { verifyPlivoAccount, PlivoApiError } from '@/lib/plivo/client'
import { supabaseAdmin } from '@/lib/plivo/config'

/** Never return the decrypted auth token to the browser — mirrors whatsapp/config's handling of access_token. */
function toPublicShape(row: {
  auth_id: string
  plivo_phone_number: string | null
  plivo_whatsapp_number: string | null
  ai_voice_enabled: boolean
  is_active: boolean
  webhook_configured: boolean
}) {
  return {
    authId: row.auth_id,
    plivoPhoneNumber: row.plivo_phone_number,
    plivoWhatsappNumber: row.plivo_whatsapp_number,
    aiVoiceEnabled: row.ai_voice_enabled,
    isActive: row.is_active,
    webhookConfigured: row.webhook_configured,
    // So the settings UI can show the exact URLs to paste into Plivo's
    // Application / WhatsApp number config without re-deriving the host
    // on the client.
    answerUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/plivo/webhook`,
    hangupUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/plivo/webhook?event=hangup`,
    whatsappAnswerUrl: `${process.env.NEXT_PUBLIC_SITE_URL}/api/plivo/whatsapp-webhook`,
  }
}

export async function GET() {
  try {
    const { accountId } = await requireRole('viewer')
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('plivo_config')
      .select('auth_id, plivo_phone_number, plivo_whatsapp_number, ai_voice_enabled, is_active, webhook_configured')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) throw error
    if (!data) return NextResponse.json({ config: null })
    return NextResponse.json({ config: toPublicShape(data) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[plivo/config GET]', err)
    return NextResponse.json({ error: 'Failed to load Plivo configuration' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await req.json()
    const authId = typeof body.authId === 'string' ? body.authId.trim() : ''
    const authToken = typeof body.authToken === 'string' ? body.authToken.trim() : ''
    const plivoPhoneNumber =
      typeof body.plivoPhoneNumber === 'string' && body.plivoPhoneNumber.trim()
        ? body.plivoPhoneNumber.trim()
        : null
    const plivoWhatsappNumber =
      typeof body.plivoWhatsappNumber === 'string' && body.plivoWhatsappNumber.trim()
        ? body.plivoWhatsappNumber.trim()
        : null
    const aiVoiceEnabled = Boolean(body.aiVoiceEnabled)

    if (!authId || !/^[A-Za-z0-9]+$/.test(authId)) {
      return NextResponse.json({ error: 'Enter a valid Plivo Auth ID' }, { status: 400 })
    }

    const db = supabaseAdmin()

    // Keep the existing (encrypted) token if the caller didn't supply a
    // new one — the settings form shows a masked placeholder, same UX
    // as WhatsAppConfig's access token field.
    let authTokenEncrypted: string
    if (authToken) {
      try {
        await verifyPlivoAccount(authId, authToken)
      } catch (err) {
        const message =
          err instanceof PlivoApiError
            ? `Plivo rejected these credentials: ${err.message}`
            : 'Could not reach Plivo to verify these credentials'
        return NextResponse.json({ error: message }, { status: 400 })
      }
      authTokenEncrypted = encrypt(authToken)
    } else {
      const { data: existing } = await db
        .from('plivo_config')
        .select('auth_token_encrypted')
        .eq('account_id', accountId)
        .maybeSingle()
      if (!existing) {
        return NextResponse.json({ error: 'Auth Token is required' }, { status: 400 })
      }
      authTokenEncrypted = existing.auth_token_encrypted
    }

    const { error } = await db.from('plivo_config').upsert(
      {
        account_id: accountId,
        auth_id: authId,
        auth_token_encrypted: authTokenEncrypted,
        plivo_phone_number: plivoPhoneNumber,
        plivo_whatsapp_number: plivoWhatsappNumber,
        ai_voice_enabled: aiVoiceEnabled,
        webhook_configured: true,
      },
      { onConflict: 'account_id' },
    )
    if (error) throw error

    const { data } = await db
      .from('plivo_config')
      .select('auth_id, plivo_phone_number, plivo_whatsapp_number, ai_voice_enabled, is_active, webhook_configured')
      .eq('account_id', accountId)
      .single()

    return NextResponse.json({ config: toPublicShape(data) })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[plivo/config POST]', err)
    return NextResponse.json({ error: 'Failed to save Plivo configuration' }, { status: 500 })
  }
}
