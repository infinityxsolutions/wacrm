// Parsing of the "lead pipeline" settings. Pure.
//
//   leadPipelineId / leadStageId — where a new lead from a Facebook lead ad,
//     a Messenger chat or a Facebook comment opens its deal (both or neither).
//   aiStageIds — stages the WhatsApp and Messenger AI may move an open deal into.

export interface LeadPipelineSettings {
  leadPipelineId: string | null
  leadStageId: string | null
  aiStageIds: string[]
}

export const MAX_AI_STAGES = 10

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function uuidOrNull(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null
  return typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : undefined
}

export type DestinationParse = { ok: true; value: LeadPipelineSettings } | { ok: false; error: string }

export function parseLeadPipelineSettings(body: unknown): DestinationParse {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'body' }
  const b = body as Record<string, unknown>
  const pipeline = uuidOrNull(b.leadPipelineId)
  const stage = uuidOrNull(b.leadStageId)
  if (pipeline === undefined || stage === undefined) return { ok: false, error: 'destination' }
  if ((pipeline === null) !== (stage === null)) return { ok: false, error: 'destination' }

  const raw = b.aiStageIds === undefined ? [] : b.aiStageIds
  if (!Array.isArray(raw) || raw.length > MAX_AI_STAGES) return { ok: false, error: 'aiStageIds' }
  const ids: string[] = []
  for (const v of raw) {
    const id = uuidOrNull(v)
    if (!id) return { ok: false, error: 'aiStageIds' }
    if (!ids.includes(id)) ids.push(id)
  }
  return { ok: true, value: { leadPipelineId: pipeline, leadStageId: stage, aiStageIds: ids } }
}
