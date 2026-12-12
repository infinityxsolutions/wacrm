import { NextResponse } from 'next/server'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export type QualificationErrorCode = 'invalid' | 'duplicate' | 'not_found' | 'too_many' | 'unknown_preset'

export class QualificationError extends Error {
  constructor(
    readonly code: QualificationErrorCode,
    readonly status: number = 400,
  ) {
    super(code)
    this.name = 'QualificationError'
  }
}

export function qualificationErrorResponse(err: unknown): NextResponse | null {
  if (!(err instanceof QualificationError)) return null
  return NextResponse.json({ error: t(`qualification.errors.${err.code}`), code: err.code }, { status: err.status })
}
