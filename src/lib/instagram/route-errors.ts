import { NextResponse } from 'next/server'
import { getT } from '@/lib/i18n/translate'
import { InstagramAuthError, InstagramNotConfiguredError } from './instagram.types'

const t = getT('Api')

export type InstagramErrorCode =
  | 'not_connected'
  | 'invalid_automation'
  | 'window_closed'
  | 'send_failed'
  | 'token_expired'
  | 'not_found'

export class InstagramRouteError extends Error {
  constructor(
    readonly code: InstagramErrorCode,
    readonly status: number = 400,
  ) {
    super(code)
    this.name = 'InstagramRouteError'
  }
}

/** Map an Instagram failure to a response with a stable `code`; null for anything else. */
export function instagramErrorResponse(err: unknown): NextResponse | null {
  if (err instanceof InstagramRouteError) {
    return NextResponse.json({ error: t(`instagram.errors.${err.code}`), code: err.code }, { status: err.status })
  }
  if (err instanceof InstagramNotConfiguredError) {
    return NextResponse.json({ error: t('instagram.errors.notConfigured'), code: 'instagram_not_configured' }, { status: 503 })
  }
  if (err instanceof InstagramAuthError) {
    console.error('[instagram] API error:', err.message)
    return NextResponse.json({ error: t('instagram.errors.apiFailed'), code: 'instagram_error' }, { status: 502 })
  }
  return null
}
