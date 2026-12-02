import type { SupabaseClient } from '@supabase/supabase-js'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import type { MenuStage, MenuTag } from './menu'

// ============================================================
// The CRM changes the AI may make. Each one takes an item that already came
// from the owner's menu, re-checks it against the business, and reports what
// happened as plain text for the action log. Nothing here throws.
// ============================================================

export interface CrmActionResult {
  ok: boolean
  /** One line for the owner's action log. */
  detail: string
}

/** Put a tag from the menu on a contact (once). */
export async function tagContact(
  db: SupabaseClient,
  args: { accountId: string; contactId: string | null; tag: MenuTag },
): Promise<CrmActionResult> {
  if (!args.contactId) return { ok: false, detail: `${args.tag.name}: no CRM contact yet (needs a phone number first)` }
  try {
    const added = await addContactTagIfAbsent(db, { accountId: args.accountId, contactId: args.contactId, tagId: args.tag.id })
    return { ok: true, detail: added ? args.tag.name : `${args.tag.name} (already tagged)` }
  } catch (err) {
    console.error('[agent] tagging failed:', err instanceof Error ? err.message : err)
    return { ok: false, detail: `${args.tag.name}: could not tag` }
  }
}

/**
 * Move an open deal to a stage from the menu. The stage must be in the deal's
 * own pipeline, and a deal that is already won or lost is never reopened.
 */
export async function moveDeal(
  db: SupabaseClient,
  args: { accountId: string; dealId: string | null; stage: MenuStage },
): Promise<CrmActionResult> {
  if (!args.dealId) return { ok: false, detail: `${args.stage.name}: no deal for this chat yet` }
  try {
    const { data: deal } = await db
      .from('deals')
      .select('id, pipeline_id, stage_id, status')
      .eq('id', args.dealId)
      .eq('account_id', args.accountId)
      .maybeSingle()
    const d = deal as { id: string; pipeline_id: string; stage_id: string; status: string } | null
    if (!d) return { ok: false, detail: `${args.stage.name}: deal not found` }
    if (d.status !== 'open') return { ok: false, detail: `${args.stage.name}: deal is already ${d.status}` }
    if (d.pipeline_id !== args.stage.pipelineId) return { ok: false, detail: `${args.stage.name}: not a stage of this deal's pipeline` }
    if (d.stage_id === args.stage.id) return { ok: true, detail: `${args.stage.name} (already there)` }

    const { error } = await db
      .from('deals')
      .update({ stage_id: args.stage.id })
      .eq('id', d.id)
      .eq('account_id', args.accountId)
    if (error) throw error
    return { ok: true, detail: args.stage.name }
  } catch (err) {
    console.error('[agent] moving a deal failed:', err instanceof Error ? err.message : err)
    return { ok: false, detail: `${args.stage.name}: could not move the deal` }
  }
}
