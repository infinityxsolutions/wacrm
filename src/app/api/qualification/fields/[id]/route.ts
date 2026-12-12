import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { QualificationError, qualificationErrorResponse } from '@/lib/agent/qualification-errors'
import { parseFieldInput } from '@/lib/agent/qualification-input'
import { QUAL_FIELD_COLUMNS } from '@/lib/agent/qualification-store'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/**
 * PATCH /api/qualification/fields/[id] (admin) — edit a question, or move it with
 * { sort_order }. The key never changes: saved answers are stored under it.
 */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new QualificationError('not_found', 404)
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const body = await request.json().catch(() => null)

    const sort = (body as { sort_order?: unknown } | null)?.sort_order
    let update: Record<string, unknown>
    if (typeof body === 'object' && body !== null && Object.keys(body).length === 1 && sort !== undefined) {
      if (typeof sort !== 'number' || !Number.isInteger(sort) || sort < 0 || sort > 1000) throw new QualificationError('invalid')
      update = { sort_order: sort }
    } else {
      const parsed = parseFieldInput(body)
      if (!parsed.ok) throw new QualificationError('invalid')
      const v = parsed.value
      update = { label: v.label, question: v.question, kind: v.kind, choices: v.choices, required: v.required, active: v.active }
    }

    const { data, error } = await supabase
      .from('qualification_fields')
      .update(update)
      .eq('id', id)
      .eq('account_id', accountId)
      .select(QUAL_FIELD_COLUMNS)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new QualificationError('not_found', 404)
    return NextResponse.json({ field: data })
  } catch (err) {
    return qualificationErrorResponse(err) ?? toErrorResponse(err)
  }
}

/** DELETE /api/qualification/fields/[id] (admin). Answers already saved stay with the contact. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new QualificationError('not_found', 404)
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const { data, error } = await supabase
      .from('qualification_fields')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new QualificationError('not_found', 404)
    return NextResponse.json({ success: true })
  } catch (err) {
    return qualificationErrorResponse(err) ?? toErrorResponse(err)
  }
}
