import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { QualificationError, qualificationErrorResponse } from '@/lib/agent/qualification-errors'
import { parseFieldInput } from '@/lib/agent/qualification-input'
import { QUAL_FIELD_COLUMNS } from '@/lib/agent/qualification-store'

const MAX_FIELDS = 30

/** GET /api/qualification/fields (admin) — every question, active or not, in the owner's order. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { data, error } = await supabase
      .from('qualification_fields')
      .select(QUAL_FIELD_COLUMNS)
      .eq('account_id', accountId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(MAX_FIELDS + 5)
    if (error) throw error
    return NextResponse.json({ fields: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/qualification/fields (admin) — add a question at the end of the list. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseFieldInput(await request.json().catch(() => null))
    if (!parsed.ok) throw new QualificationError('invalid')
    const v = parsed.value

    const { data: existing, error: listErr } = await supabase
      .from('qualification_fields')
      .select('sort_order')
      .eq('account_id', accountId)
      .order('sort_order', { ascending: false })
      .limit(MAX_FIELDS + 1)
    if (listErr) throw listErr
    const rows = (existing ?? []) as { sort_order: number }[]
    if (rows.length >= MAX_FIELDS) throw new QualificationError('too_many', 409)
    const next = Math.min(1000, (rows[0]?.sort_order ?? -1) + 1)

    const { data, error } = await supabase
      .from('qualification_fields')
      .insert({
        account_id: accountId,
        key: v.key,
        label: v.label,
        question: v.question,
        kind: v.kind,
        choices: v.choices,
        required: v.required,
        active: v.active,
        sort_order: next,
      })
      .select(QUAL_FIELD_COLUMNS)
      .single()
    if (error?.code === '23505') throw new QualificationError('duplicate', 409)
    if (error) throw error
    return NextResponse.json({ field: data }, { status: 201 })
  } catch (err) {
    return qualificationErrorResponse(err) ?? toErrorResponse(err)
  }
}
