import { NextResponse } from 'next/server'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export type AppointmentErrorCode = 'invalid' | 'not_found'

export class AppointmentError extends Error {
  constructor(
    readonly code: AppointmentErrorCode,
    readonly status: number = 400,
  ) {
    super(code)
    this.name = 'AppointmentError'
  }
}

export function appointmentErrorResponse(err: unknown): NextResponse | null {
  if (!(err instanceof AppointmentError)) return null
  return NextResponse.json({ error: t(`appointments.errors.${err.code}`), code: err.code }, { status: err.status })
}
