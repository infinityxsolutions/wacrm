// ============================================================
// Voice note transcription for owner replies.
//
// Uses any OpenAI-compatible speech-to-text endpoint
// (POST {base}/audio/transcriptions, multipart). Configured per deployment:
//   TRANSCRIPTION_API_KEY   required; without it voice notes are saved
//                           as "could not be transcribed"
//   TRANSCRIPTION_BASE_URL  default https://api.openai.com/v1
//                           (Groq's https://api.groq.com/openai/v1 also works)
//   TRANSCRIPTION_MODEL     default whisper-1
// Returns null on any failure; never throws.
// ============================================================

import { downloadMedia, getMediaUrl } from '@/lib/whatsapp/meta-api'

/** Meta's voice notes are a few MB at most; refuse anything bigger. */
const MAX_AUDIO_BYTES = 20 * 1024 * 1024

export interface TranscribeDeps {
  fetchImpl?: typeof fetch
  getMedia?: typeof getMediaUrl
  download?: typeof downloadMedia
  env?: Record<string, string | undefined>
}

export function transcriptionConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return !!env.TRANSCRIPTION_API_KEY?.trim()
}

export async function transcribeWhatsAppAudio(
  args: { mediaId: string; accessToken: string },
  deps: TranscribeDeps = {},
): Promise<string | null> {
  const env = deps.env ?? process.env
  const apiKey = env.TRANSCRIPTION_API_KEY?.trim()
  if (!apiKey) return null
  try {
    const media = await (deps.getMedia ?? getMediaUrl)({ mediaId: args.mediaId, accessToken: args.accessToken })
    if (media.fileSize != null && media.fileSize > MAX_AUDIO_BYTES) return null
    const { buffer, contentType } = await (deps.download ?? downloadMedia)({ downloadUrl: media.url, accessToken: args.accessToken })
    if (buffer.byteLength > MAX_AUDIO_BYTES) return null

    const base = (env.TRANSCRIPTION_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '')
    const model = env.TRANSCRIPTION_MODEL?.trim() || 'whisper-1'
    const type = (media.mimeType || contentType || 'audio/ogg').split(';')[0]
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(buffer)], { type }), `voice-note.${type.includes('mpeg') ? 'mp3' : 'ogg'}`)
    form.append('model', model)

    const res = await (deps.fetchImpl ?? fetch)(`${base}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    })
    if (!res.ok) {
      console.error('[owner-alerts] transcription failed:', res.status)
      return null
    }
    const data = (await res.json().catch(() => null)) as { text?: unknown } | null
    const text = typeof data?.text === 'string' ? data.text.trim() : ''
    return text || null
  } catch (err) {
    console.error('[owner-alerts] transcription failed:', err instanceof Error ? err.message : err)
    return null
  }
}
