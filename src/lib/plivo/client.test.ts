import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pauseRecording, PlivoApiError, resumeRecording, sendDigits } from './client'

const calls: { url: string; init: RequestInit }[] = []
let nextStatus = 200

beforeEach(() => {
  calls.length = 0
  nextStatus = 200
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(nextStatus === 200 ? '{}' : JSON.stringify({ error: 'nope' }), { status: nextStatus })
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('Plivo live-call controls', () => {
  it('pauses the recording on the call leg', async () => {
    await pauseRecording('AID', 'TOKEN', 'uuid-1')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.plivo.com/v1/Account/AID/Call/uuid-1/Record/Pause/')
    expect(calls[0].init.method).toBe('POST')
    const auth = (calls[0].init.headers as Record<string, string>).Authorization
    expect(auth).toBe('Basic ' + Buffer.from('AID:TOKEN').toString('base64'))
  })

  it('resumes the recording on the call leg', async () => {
    await resumeRecording('AID', 'TOKEN', 'uuid-1')
    expect(calls[0].url).toBe('https://api.plivo.com/v1/Account/AID/Call/uuid-1/Record/Resume/')
    expect(calls[0].init.method).toBe('POST')
  })

  it('sends DTMF digits as JSON', async () => {
    await sendDigits('AID', 'TOKEN', 'uuid-1', '12#')
    expect(calls[0].url).toBe('https://api.plivo.com/v1/Account/AID/Call/uuid-1/DTMF/')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ digits: '12#' })
  })

  it('throws PlivoApiError with the status on a failed request', async () => {
    nextStatus = 404
    await expect(sendDigits('AID', 'TOKEN', 'uuid-1', '1')).rejects.toMatchObject({
      name: 'PlivoApiError',
      status: 404,
      message: 'nope',
    })
    await expect(pauseRecording('AID', 'TOKEN', 'uuid-1')).rejects.toBeInstanceOf(PlivoApiError)
  })
})
