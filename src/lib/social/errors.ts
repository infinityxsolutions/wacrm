import { NextResponse } from 'next/server'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export type SocialErrorCode =
  | 'invalid'
  | 'photo_invalid'
  | 'logo_missing'
  | 'ai_not_ready'
  | 'not_suitable'
  | 'ai_failed'
  | 'save_failed'
  | 'not_found'
  | 'not_editable'
  | 'nothing_to_publish'
  | 'publish_failed'
  | 'not_connected'
  | 'schedule_invalid'
  | 'update_needed'

export class SocialError extends Error {
  constructor(
    readonly code: SocialErrorCode,
    readonly status: number = 400,
  ) {
    super(code)
    this.name = 'SocialError'
  }
}

/** Map a SocialError to a response with a stable `code`; null for anything else. */
export function socialErrorResponse(err: unknown): NextResponse | null {
  if (!(err instanceof SocialError)) return null
  return NextResponse.json({ error: t(`social.errors.${err.code}`), code: err.code }, { status: err.status })
}
