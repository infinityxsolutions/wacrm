import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// The "menu" is the short list of CRM things the owner has allowed the AI to
// touch: tags it may apply and pipeline stages it may move a deal into. The
// model sees names only and answers with a name; code turns that name back
// into an id from this list. An id the model makes up can never match.
// ============================================================

export interface MenuTag {
  id: string
  name: string
}

export interface MenuStage {
  id: string
  name: string
  pipelineId: string
}

export interface AgentMenu {
  tags: MenuTag[]
  stages: MenuStage[]
}

export const EMPTY_MENU: AgentMenu = { tags: [], stages: [] }

export const MAX_MENU_ITEMS = 10

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** Find a menu item by the name the model gave (case and spacing do not matter). */
export function matchByName<T extends { name: string }>(items: T[], name: unknown): T | null {
  if (typeof name !== 'string') return null
  const wanted = norm(name)
  if (!wanted) return null
  return items.find((i) => norm(i.name) === wanted) ?? null
}

/**
 * Load the allowed tags and stages for one business. Runs as the service role,
 * so every row is filtered to this business: a tag id from another business
 * (or a stale one) is simply not found and drops out of the menu.
 */
export async function loadAgentMenu(
  db: SupabaseClient,
  accountId: string,
  tagIds: string[],
  stageIds: string[],
): Promise<AgentMenu> {
  const tags: MenuTag[] = []
  const stages: MenuStage[] = []

  if (tagIds.length > 0) {
    const { data } = await db
      .from('tags')
      .select('id, name')
      .eq('account_id', accountId)
      .in('id', tagIds.slice(0, MAX_MENU_ITEMS))
    for (const r of (data ?? []) as MenuTag[]) tags.push({ id: r.id, name: r.name })
  }

  if (stageIds.length > 0) {
    const { data: pipelines } = await db.from('pipelines').select('id').eq('account_id', accountId)
    const own = new Set(((pipelines ?? []) as { id: string }[]).map((p) => p.id))
    if (own.size > 0) {
      const { data } = await db
        .from('pipeline_stages')
        .select('id, name, pipeline_id')
        .in('id', stageIds.slice(0, MAX_MENU_ITEMS))
        .in('pipeline_id', [...own])
      for (const r of (data ?? []) as { id: string; name: string; pipeline_id: string }[]) {
        stages.push({ id: r.id, name: r.name, pipelineId: r.pipeline_id })
      }
    }
  }
  return { tags, stages }
}
