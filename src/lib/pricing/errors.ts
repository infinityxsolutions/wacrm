import { NextResponse } from 'next/server'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export type PricingErrorCode = 'invalid' | 'duplicate' | 'not_found'

export class PricingError extends Error {
  constructor(
    readonly code: PricingErrorCode,
    readonly status: number = 400,
  ) {
    super(code)
    this.name = 'PricingError'
  }
}

export function pricingErrorResponse(err: unknown): NextResponse | null {
  if (!(err instanceof PricingError)) return null
  return NextResponse.json({ error: t(`pricing.errors.${err.code}`), code: err.code }, { status: err.status })
}
