const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AiSettingsInput {
  enabled: boolean
  max_replies: number
  ask_phone: boolean
  goal: string
  guardrails: string
  lead_pipeline_id: string | null
  lead_stage_id: string | null
  lead_tag_id: string | null
  /** Tags the AI may apply, and stages it may move a deal into (owner's allow-list). */
  allow_tag_ids: string[]
  allow_stage_ids: string[]
  /** 'auto' = the AI sends its replies; 'approve' = it drafts them for a person to send. */
  mode: 'auto' | 'approve'
    /** Whether silent cold leads / leads on this channel get AI follow-up nudges. */
    nurture_enabled: boolean
}

export const AI_SETTINGS_DEFAULTS: AiSettingsInput = {
  enabled: false,
  max_replies: 6,
  ask_phone: true,
  goal: '',
  guardrails: '',
  lead_pipeline_id: null,
  lead_stage_id: null,
  lead_tag_id: null,
  allow_tag_ids: [],
  allow_stage_ids: [],
  mode: 'auto',
    nurture_enabled: true,
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const MAX_ALLOWED = 10
/** A de-duplicated list of ids, or null when it is too long or holds anything that is not an id. */
function uuidList(v: unknown): string[] | null {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MAX_ALLOWED) return null
  if (!v.every((x) => typeof x === 'string' && UUID.test(x))) return null
  return [...new Set(v.map((x) => (x as string).toLowerCase()))]
}
const uuidOrNull = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null)

export type AiSettingsResult = { ok: true; value: AiSettingsInput } | { ok: false; error: string }

/** Validate the owner's AI settings: the goal, the rules, the reply cap and where leads go. */
export function parseAiSettings(raw: unknown): AiSettingsResult {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const max = Number(b.max_replies)
  if (!Number.isInteger(max) || max < 1 || max > 20) return { ok: false, error: 'max_replies' }
  const pipeline = uuidOrNull(b.lead_pipeline_id)
  const stage = uuidOrNull(b.lead_stage_id)
  if (!!pipeline !== !!stage) return { ok: false, error: 'pipeline_stage' }
  const tagIds = uuidList(b.allow_tag_ids)
  const stageIds = uuidList(b.allow_stage_ids)
  if (!tagIds) return { ok: false, error: 'allow_tag_ids' }
  if (!stageIds) return { ok: false, error: 'allow_stage_ids' }
  return {
    ok: true,
    value: {
      enabled: b.enabled === true,
      max_replies: max,
      ask_phone: b.ask_phone !== false,
      goal: text(b.goal, 500),
      guardrails: text(b.guardrails, 800),
      lead_pipeline_id: pipeline,
      lead_stage_id: stage,
      lead_tag_id: uuidOrNull(b.lead_tag_id),
      allow_tag_ids: tagIds,
      allow_stage_ids: stageIds,
      mode: b.mode === 'approve' ? 'approve' : 'auto',
                nurture_enabled: b.nurture_enabled !== false,
    },
  }
}
