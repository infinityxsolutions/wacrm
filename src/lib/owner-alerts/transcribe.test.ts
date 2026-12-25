import { describe, expect, it, vi } from 'vitest'
import { transcribeWhatsAppAudio } from './transcribe'

const media = vi.fn(async () => ({ url: 'https://lookaside.example/m', mimeType: 'audio/ogg; codecs=opus', fileSize: 1000 }))
const download = vi.fn(async () => ({ buffer: Buffer.from('ogg'), contentType: 'audio/ogg' }))

describe('transcribeWhatsAppAudio', () => {
  it('does nothing without a transcription key', async () => {
    expect(await transcribeWhatsAppAudio({ mediaId: 'm1', accessToken: 't' }, { env: {}, getMedia: media, download })).toBeNull()
    expect(media).not.toHaveBeenCalled()
  })
  it('sends the audio to the configured endpoint and returns the text', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ text: ' Booked for Sunday ' }), { status: 200 }))
    const out = await transcribeWhatsAppAudio(
      { mediaId: 'm1', accessToken: 't' },
      { env: { TRANSCRIPTION_API_KEY: 'k', TRANSCRIPTION_BASE_URL: 'https://api.groq.com/openai/v1/' }, getMedia: media, download, fetchImpl: fetchImpl as unknown as typeof fetch },
    )
    expect(out).toBe('Booked for Sunday')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k')
  })
  it('returns null when the endpoint refuses', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchImpl = vi.fn(async () => new Response('no', { status: 401 }))
    expect(
      await transcribeWhatsAppAudio({ mediaId: 'm1', accessToken: 't' }, { env: { TRANSCRIPTION_API_KEY: 'k' }, getMedia: media, download, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toBeNull()
    spy.mockRestore()
  })
})
